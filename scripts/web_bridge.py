"""Bridge between the Cloudflare dashboard (dashboard/) and the agent team on this Mac.

launchd runs `poll` every minute (scripts/launchd.sh install bridge). Each poll
sends a heartbeat, picks up the oldest queued question, runs the agent team with
`claude -p` (your Claude login, no API key), and posts the answer and report back.

    .venv/bin/python scripts/web_bridge.py pair --url https://<worker>.workers.dev
    .venv/bin/python scripts/web_bridge.py set-access-token   # Cloudflare Access service token
    .venv/bin/python scripts/web_bridge.py set-claude-token   # once: lets launchd jobs run Claude
    .venv/bin/python scripts/web_bridge.py poll
    .venv/bin/python scripts/web_bridge.py push-reports
    .venv/bin/python scripts/web_bridge.py status

Every call carries the Access service token (CF-Access-Client-Id/Secret headers), which
gets it past Cloudflare Access, and a bearer token whose SHA-256 is the Worker secret
MAC_TOKEN_SHA256 (set by `pair`). Both live in data/web_bridge.json (owner-only, git-ignored).
"""

import argparse
import fcntl
import getpass
import hashlib
import json
import os
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = Path(os.environ.get("WEB_BRIDGE_CONFIG", ROOT / "data" / "web_bridge.json"))  # override for local tests
LOCK = ROOT / "data" / ".web_bridge.lock"
TOKEN_FILE = ROOT / "data" / ".claude_token"  # from `claude setup-token`
LOG = ROOT / "data" / "logs" / "web_bridge.log"
DASHBOARD = ROOT / "dashboard"
REPORTS = ROOT / "reports"
MODELS = {"quick": "haiku", "thorough": "sonnet"}
RUN_TIMEOUT = 20 * 60

PROMPT = """A question arrived from the web dashboard. Answer it with the team flow in
CLAUDE.md (data-engineer only if data is missing, then analyst, reporter, fact-checker),
writing the report to reports/.

Your final reply is shown in the dashboard: at most 120 words of Markdown that answer
the question directly with the key numbers. Do not mention file paths.

Question: {question}"""


def log(msg):
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with open(LOG, "a") as f:
        f.write(f"{datetime.now():%Y-%m-%d %H:%M:%S} {msg}\n")


def load_config():
    if not CONFIG.exists():
        sys.exit("not paired: run `web_bridge.py pair --url <dashboard url>` first")
    return json.loads(CONFIG.read_text())


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Cloudflare Access answers an unauthenticated call with a redirect to its login
    page; surface that as an error instead of following it."""

    def redirect_request(self, *args, **kwargs):
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def api(cfg, action, retries=4, **fields):
    """POST an action to the Worker's /api/mac, retrying transient errors with backoff."""
    body = json.dumps({"action": action, **fields}).encode()
    headers = {"Content-Type": "application/json", "Authorization": f"Bearer {cfg['token']}",
               "User-Agent": "colombia-energy-bridge/1"}
    if cfg.get("access_client_id"):
        headers["CF-Access-Client-Id"] = cfg["access_client_id"]
        headers["CF-Access-Client-Secret"] = cfg["access_client_secret"]
    for attempt in range(retries):
        req = urllib.request.Request(cfg["api_url"], data=body, method="POST", headers=headers)
        try:
            with _opener.open(req, timeout=60) as resp:
                data = json.loads(resp.read())
            break
        except urllib.error.HTTPError as exc:
            if exc.code in (301, 302, 303, 307, 308):
                raise RuntimeError("Cloudflare Access refused the call: run set-access-token "
                                   "and check the app's Service Auth policy") from None
            try:
                data = json.loads(exc.read())
            except (ValueError, OSError):
                data = {"error": f"HTTP {exc.code}"}
            if exc.code < 500 or attempt == retries - 1:
                raise RuntimeError(f"{action}: {data.get('error')}") from None
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
            if attempt == retries - 1:
                raise
        time.sleep(2 ** (attempt + 1))
    if not data.get("ok"):
        raise RuntimeError(f"{action}: {data.get('error')}")
    return data


def save_config(cfg):
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    CONFIG.write_text(json.dumps(cfg, indent=2))
    os.chmod(CONFIG, 0o600)


def cmd_pair(args):
    """Point the bridge at the Worker and store a new bearer token's hash as its secret."""
    cfg = json.loads(CONFIG.read_text()) if CONFIG.exists() else {}
    token = secrets.token_urlsafe(32)
    digest = hashlib.sha256(token.encode()).hexdigest()
    subprocess.run(["npx", "wrangler", "secret", "put", "MAC_TOKEN_SHA256"], cwd=DASHBOARD,
                   input=digest, text=True, check=True)
    cfg.update(api_url=args.url.rstrip("/") + "/api/mac", token=token)
    save_config(cfg)
    print("paired: the Worker accepts this Mac's token" +
          ("" if cfg.get("access_client_id") else "; now run set-access-token"))


def cmd_set_access_token(_args):
    """Save the Cloudflare Access service token (Zero Trust > Access > Service Auth)."""
    cfg = load_config()
    client_id = input("Client ID: ").strip()
    client_secret = getpass.getpass("Client Secret (hidden): ").strip()
    if not client_id.endswith(".access") or not client_secret:
        sys.exit("expected a Client ID ending in .access and a non-empty secret")
    cfg.update(access_client_id=client_id, access_client_secret=client_secret)
    save_config(cfg)
    print(f"saved; Mac API reachable, {len(api(cfg, 'poll')['queued'])} question(s) queued")


def latest_report(since):
    fresh = [p for p in REPORTS.glob("*.md") if p.stat().st_mtime >= since]
    return max(fresh, key=lambda p: p.stat().st_mtime) if fresh else None


def claude_bin():
    found = shutil.which("claude") or str(Path.home() / ".local" / "bin" / "claude")
    if not Path(found).exists():
        raise RuntimeError("claude CLI not found")
    return found


def claude_env():
    """Environment for headless claude: the long-lived token from `claude setup-token`
    (saved by `web_bridge.py set-claude-token`), without settings inherited from any
    Claude session this script may have been started from."""
    env = {k: v for k, v in os.environ.items()
           if not (k.startswith("CLAUDE") or k == "ANTHROPIC_BASE_URL")}
    if TOKEN_FILE.exists():
        env["CLAUDE_CODE_OAUTH_TOKEN"] = TOKEN_FILE.read_text().strip()
    return env


def cmd_set_claude_token(_args):
    print("Run `claude setup-token` in Terminal, approve in the browser, then paste the token here.")
    token = getpass.getpass("Token (hidden): ").strip()
    if not token:
        sys.exit("no token entered")
    TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
    TOKEN_FILE.write_text(token + "\n")
    os.chmod(TOKEN_FILE, 0o600)
    proc = subprocess.run([claude_bin(), "-p", "Reply with just: ok", "--model", "haiku",
                           "--output-format", "json"], env=claude_env(), capture_output=True,
                          text=True, timeout=120, stdin=subprocess.DEVNULL)
    result = json.loads(proc.stdout) if proc.stdout.strip().startswith("{") else {}
    if proc.returncode or result.get("is_error"):
        TOKEN_FILE.unlink()
        sys.exit(f"token did not work: {result.get('result') or proc.stderr.strip()[-200:]}")
    print("saved: background jobs can now run Claude on your plan")


def answer(cfg, q):
    model = MODELS.get(q.get("mode"), "haiku")
    session_id = str(uuid.uuid4())
    log(f"question {q['id']} ({model}): {q['question'][:80]}")
    api(cfg, "start", id=q["id"])
    started = time.time()
    try:
        proc = subprocess.run(
            [claude_bin(), "-p", PROMPT.format(question=q["question"]),
             "--model", model, "--permission-mode", "acceptEdits",
             "--session-id", session_id, "--output-format", "json"],
            cwd=ROOT, capture_output=True, text=True, timeout=RUN_TIMEOUT,
            stdin=subprocess.DEVNULL, env=claude_env(),
        )
        result = json.loads(proc.stdout) if proc.stdout.strip().startswith("{") else {}
        if proc.returncode != 0 or result.get("is_error"):
            raise RuntimeError(result.get("result") or proc.stderr.strip()[-500:] or "claude failed")
        report = latest_report(started)
        api(cfg, "answer", id=q["id"], status="done", answer=result.get("result", ""),
            report_name=report.stem if report else "",
            report_markdown=report.read_text() if report else "",
            cost_usd=round(result.get("total_cost_usd") or 0, 4),
            duration_s=round(time.time() - started), session_id=session_id)
        log(f"question {q['id']} answered in {time.time() - started:.0f}s")
    except Exception as exc:  # report every failure back to the dashboard
        log(f"question {q['id']} failed: {exc}")
        api(cfg, "answer", id=q["id"], status="failed", error=str(exc)[:500],
            duration_s=round(time.time() - started), session_id=session_id)


def cmd_poll(_args):
    cfg = load_config()
    try:
        queued = api(cfg, "poll")["queued"]  # also the heartbeat
    except Exception as exc:
        log(f"poll failed: {exc}")
        raise
    if not queued:
        return
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    with open(LOCK, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return  # a previous poll is still answering; the next one continues the queue
        answer(cfg, queued[0])


def cmd_push_reports(_args):
    cfg = load_config()
    for path in sorted(REPORTS.glob("*.md")):
        api(cfg, "push_report", name=path.stem, markdown=path.read_text())
        print(f"pushed {path.stem}")


def cmd_status(_args):
    cfg = load_config()
    print(f"api: {cfg['api_url'][:60]}…")
    print(f"queued: {len(api(cfg, 'poll')['queued'])}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    pair = sub.add_parser("pair")
    pair.add_argument("--url", required=True, help="the dashboard's base URL")
    pair.set_defaults(fn=cmd_pair)
    sub.add_parser("set-access-token").set_defaults(fn=cmd_set_access_token)
    sub.add_parser("poll").set_defaults(fn=cmd_poll)
    sub.add_parser("push-reports").set_defaults(fn=cmd_push_reports)
    sub.add_parser("status").set_defaults(fn=cmd_status)
    sub.add_parser("set-claude-token").set_defaults(fn=cmd_set_claude_token)
    args = p.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
