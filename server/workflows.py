"""Workflows: graphs of agent steps designed in the dashboard and run headless.

A workflow is a JSON file in workflows/:

    {
      "name": "weekly-brief",
      "title": "Weekly market brief",
      "model": "sonnet",                     # orchestrator model: haiku | sonnet | opus
      "steps": [
        {"id": "load", "agent": "data-engineer", "instruction": "...",
         "depends_on": [], "position": {"x": 0, "y": 0}},
        ...
      ]
    }

Running one compiles it into an orchestrator prompt and starts `claude -p` with a
fixed --session-id, so the dashboard can open that session's live graph at once.
It runs on the user's Claude login (Pro plan), never an API key.
"""

import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORKFLOWS_DIR = ROOT / "workflows"
AGENTS_DIR = ROOT / ".claude" / "agents"
RUNS_DIR = ROOT / "data" / "runs"
TOKEN_FILE = ROOT / "data" / ".claude_token"  # from `claude setup-token`

NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
MODELS = ("haiku", "sonnet", "opus")
MAX_STEPS = 12
MAX_INSTRUCTION = 2000


class WorkflowError(ValueError):
    pass


def list_agents():
    """Subagents from .claude/agents/*.md frontmatter."""
    agents = []
    for path in sorted(AGENTS_DIR.glob("*.md")):
        text = path.read_text()
        meta = {}
        if text.startswith("---"):
            header = text.split("---", 2)[1]
            for line in header.strip().splitlines():
                key, _, value = line.partition(":")
                meta[key.strip()] = value.strip()
        if meta.get("name"):
            agents.append({
                "name": meta["name"],
                "description": meta.get("description", ""),
                "model": meta.get("model", "inherit"),
                "tools": [t.strip() for t in meta.get("tools", "").split(",") if t.strip()],
            })
    return agents


def _path(name):
    if not NAME_RE.match(name or ""):
        raise WorkflowError("workflow name must be lowercase letters, digits and dashes")
    return WORKFLOWS_DIR / f"{name}.json"


def list_workflows():
    out = []
    for path in sorted(WORKFLOWS_DIR.glob("*.json")):
        try:
            wf = json.loads(path.read_text())
        except json.JSONDecodeError:
            continue
        out.append({"name": path.stem, "title": wf.get("title", path.stem),
                    "steps": len(wf.get("steps", [])), "model": wf.get("model")})
    return out


def load_workflow(name):
    path = _path(name)
    if not path.is_file():
        raise WorkflowError(f"no workflow named {name}")
    return json.loads(path.read_text())


def validate(wf):
    """Check a workflow and return its steps in dependency order."""
    if not isinstance(wf, dict):
        raise WorkflowError("workflow must be a JSON object")
    if wf.get("model") not in MODELS:
        raise WorkflowError(f"model must be one of {', '.join(MODELS)}")
    steps = wf.get("steps")
    if not isinstance(steps, list) or not steps:
        raise WorkflowError("a workflow needs at least one step")
    if len(steps) > MAX_STEPS:
        raise WorkflowError(f"at most {MAX_STEPS} steps")
    agents = {a["name"] for a in list_agents()}
    ids = set()
    for s in steps:
        if not NAME_RE.match(str(s.get("id", ""))):
            raise WorkflowError(f"bad step id: {s.get('id')!r}")
        if s["id"] in ids:
            raise WorkflowError(f"duplicate step id: {s['id']}")
        ids.add(s["id"])
        if s.get("agent") not in agents:
            raise WorkflowError(f"step {s['id']}: unknown agent {s.get('agent')!r}")
        instr = s.get("instruction")
        if not isinstance(instr, str) or not instr.strip():
            raise WorkflowError(f"step {s['id']}: instruction is empty")
        if len(instr) > MAX_INSTRUCTION:
            raise WorkflowError(f"step {s['id']}: instruction over {MAX_INSTRUCTION} chars")
    for s in steps:
        for dep in s.get("depends_on", []):
            if dep not in ids or dep == s["id"]:
                raise WorkflowError(f"step {s['id']}: bad dependency {dep!r}")

    # Topological order (Kahn); leftovers mean a cycle.
    order, done = [], set()
    pending = list(steps)
    while pending:
        ready = [s for s in pending if set(s.get("depends_on", [])) <= done]
        if not ready:
            raise WorkflowError("steps have a dependency cycle")
        for s in ready:
            order.append(s)
            done.add(s["id"])
            pending.remove(s)
    return order


def save_workflow(name, wf):
    validate(wf)
    WORKFLOWS_DIR.mkdir(exist_ok=True)
    wf = {**wf, "name": name}
    _path(name).write_text(json.dumps(wf, indent=2) + "\n")
    return wf


def compile_prompt(wf, order):
    lines = [
        f'Run the workflow "{wf.get("title") or wf["name"]}" exactly as specified below.',
        "",
        "Rules:",
        "- Do not do the steps' work yourself: delegate each step to its subagent with the Agent tool.",
        "- Run subagents in the foreground and wait for each result (do not run them in the background).",
        "- Start a step only after all of its dependencies have finished, and include the relevant",
        "  results of those dependencies in the prompt you give it (an analyst's ```sql block",
        "  always verbatim: the reporter pastes it into the report).",
        "- Steps whose dependencies are all finished may run at the same time.",
        "- If a step fails, stop and report which step failed and why.",
        "",
        "Steps:",
    ]
    for i, s in enumerate(order, 1):
        after = ", ".join(s.get("depends_on", [])) or "nothing"
        lines.append(f"{i}. [{s['id']}] agent: {s['agent']} (after: {after})")
        lines.extend(f"   {line}" for line in s["instruction"].strip().splitlines())
    lines += ["", "When every step is done, reply with a summary of at most 5 lines."]
    return "\n".join(lines)


def claude_env():
    """Use the long-lived `claude setup-token` token when one is saved (see
    scripts/web_bridge.py set-claude-token), else the CLI's own login."""
    env = {k: v for k, v in os.environ.items()
           if not (k.startswith("CLAUDE") or k == "ANTHROPIC_BASE_URL")}
    if TOKEN_FILE.exists():
        env["CLAUDE_CODE_OAUTH_TOKEN"] = TOKEN_FILE.read_text().strip()
    return env


def claude_executable():
    found = shutil.which("claude") or str(Path.home() / ".local" / "bin" / "claude")
    if not Path(found).exists():
        raise WorkflowError("claude CLI not found on PATH")
    return found


class Runner:
    """Runs one workflow at a time as a headless `claude -p` process."""

    def __init__(self, store):
        self.store = store
        self.lock = threading.Lock()
        self.procs = {}  # run id -> Popen

    def start(self, name):
        wf = load_workflow(name)
        order = validate(wf)
        with self.lock:
            if any(p.poll() is None for p in self.procs.values()):
                raise WorkflowError("a workflow is already running; stop it or wait")
            run_id = uuid.uuid4().hex[:12]
            session_id = str(uuid.uuid4())
            RUNS_DIR.mkdir(parents=True, exist_ok=True)
            log_path = RUNS_DIR / f"{run_id}.log"
            log = open(log_path, "w")
            proc = subprocess.Popen(
                [claude_executable(), "-p", compile_prompt(wf, order),
                 "--model", wf["model"],
                 "--permission-mode", "acceptEdits",
                 "--session-id", session_id],
                cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                env=claude_env(),
            )
            log.close()  # the child keeps its own handle
            self.procs[run_id] = proc
            run = {"id": run_id, "workflow": name, "title": wf.get("title") or name,
                   "session_id": session_id, "status": "running",
                   "started_at": time.time(), "ended_at": None, "exit_code": None}
            self.store.save_run(run)
        threading.Thread(target=self._wait, args=(run, proc), daemon=True).start()
        return run

    def _wait(self, run, proc):
        code = proc.wait()
        current = self.store.get_run(run["id"]) or run  # stop() may have changed it
        status = "stopped" if current["status"] == "stopped" else ("done" if code == 0 else "failed")
        self.store.save_run({**current, "status": status, "ended_at": time.time(), "exit_code": code})

    def stop(self, run_id):
        proc = self.procs.get(run_id)
        if not proc or proc.poll() is not None:
            raise WorkflowError("that run is not running")
        self.store.save_run({**self.store.get_run(run_id), "status": "stopped"})
        proc.terminate()

    def log_tail(self, run_id, max_chars=4000):
        if not re.match(r"^[0-9a-f]{12}$", run_id):
            raise WorkflowError("bad run id")
        path = RUNS_DIR / f"{run_id}.log"
        return path.read_text()[-max_chars:] if path.is_file() else ""
