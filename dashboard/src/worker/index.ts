/**
 * Worker entry: serves the dashboard publicly, the Ask API to the owner, the Mac bridge
 * API to the Mac, and refreshes XM data on a cron.
 *
 *  - Anyone: the page, market data and reports (read-only), without the Ask panel,
 *    the owner's questions or the Mac's status.
 *  - Owner (Cloudflare Access token for OWNER_EMAIL): also /api/ask and /api/questions.
 *    /login is Access-guarded and sends the owner back to the page once signed in.
 *  - Mac (Access service token + bearer token whose SHA-256 is MAC_TOKEN_SHA256):
 *    POST /api/mac. It can read queued questions and write answers and reports,
 *    never queue a question, so it cannot make the Mac run a prompt.
 */

import { DAILY_COLUMNS } from "../shared/types.ts";
import type {
  Budget, DashboardResponse, MacStatus, MonthPlants, Question, QuestionsResponse, Report, ReportSummary,
} from "../shared/types.ts";
import { accessToken, roleFor, sameHex, sha256Hex, verifyAccess } from "./access.ts";
import type { AccessClaims, Role } from "./access.ts";
import { budgetError, MODE_UNITS, parseMode } from "./budget.ts";
import { getState, refreshOnce, setState } from "./refresh.ts";
import { bogotaDate } from "./time.ts";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Secret: the only email allowed to ask questions. */
  OWNER_EMAIL: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  DAILY_QUESTION_UNITS: string;
  /** Secret: SHA-256 (hex) of the Mac bridge's bearer token. */
  MAC_TOKEN_SHA256?: string;
  /** Local development only (.dev.vars): skip Access on localhost. */
  DEV_AUTH_BYPASS?: string;
}

const MAX_QUESTION = 1000;
const MAX_REPORT = 1_000_000;
const QUESTION_COLUMNS = "id, asked_at, question, mode, status, answered_at, answer, report_name, cost_usd, duration_s, error";

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function withHeaders(res: Response, extra: Record<string, string> = {}): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...extra })) out.headers.set(k, v);
  return out;
}

function json(body: unknown, status = 200): Response {
  return withHeaders(Response.json(body, { status }), { "Cache-Control": "no-store" });
}

const text = (body: string, status: number) => withHeaders(new Response(body, { status }), { "Cache-Control": "no-store" });

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function authenticate(req: Request, env: Env): Promise<AccessClaims | null> {
  const host = new URL(req.url).hostname;
  if (env.DEV_AUTH_BYPASS === "1" && (host === "localhost" || host === "127.0.0.1")) {
    return { aud: "dev", iss: "dev", exp: Infinity, email: env.OWNER_EMAIL, common_name: "dev" };
  }
  return verifyAccess(accessToken(req), env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD);
}

/** JSON body of a same-origin POST. Requiring JSON forces a CORS preflight for cross-site requests. */
async function body<T>(req: Request): Promise<T> {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const origin = req.headers.get("Origin");
  if (origin && origin !== new URL(req.url).origin) throw new HttpError(403, "cross-origin request refused");
  if (!(req.headers.get("Content-Type") ?? "").startsWith("application/json")) throw new HttpError(415, "JSON only");
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}

// ---- owner API ------------------------------------------------------------------

async function macStatus(env: Env): Promise<MacStatus> {
  return { paired: !!env.MAC_TOKEN_SHA256, last_seen: await getState(env.DB, "mac_last_seen") };
}

async function budget(env: Env): Promise<Budget> {
  const used = await env.DB.prepare("SELECT coalesce(sum(units), 0) AS u FROM questions WHERE ask_day = ?1")
    .bind(bogotaDate(new Date())).first<number>("u");
  return { limit: Number(env.DAILY_QUESTION_UNITS) || 0, used: used ?? 0, cost: MODE_UNITS };
}

async function questions(env: Env): Promise<QuestionsResponse> {
  const { results } = await env.DB.prepare(`SELECT ${QUESTION_COLUMNS} FROM questions ORDER BY asked_at DESC LIMIT 30`)
    .all<Question>();
  return { questions: results, mac: await macStatus(env), budget: await budget(env) };
}

async function dashboard(env: Env, role: Role): Promise<DashboardResponse> {
  const { results } = await env.DB.prepare(`SELECT ${DAILY_COLUMNS.join(", ")} FROM daily ORDER BY date`).all();
  const reports = await env.DB.prepare("SELECT name, updated_at FROM reports ORDER BY updated_at DESC LIMIT 50")
    .all<ReportSummary>();
  // The public never sees the owner's questions, budget or when the Mac is on.
  const q: QuestionsResponse = role === "owner" ? await questions(env)
    : { questions: [], mac: { paired: false, last_seen: null }, budget: { limit: 0, used: 0, cost: MODE_UNITS } };
  return {
    role,
    ...q,
    daily: results as DashboardResponse["daily"],
    last_refresh: await getState(env.DB, "last_refresh"),
    reports: reports.results,
  };
}

const TOP_PLANTS = 10;

/**
 * Generation per plant type over a month (yyyy-mm), with each type's largest plants.
 * `through` (yyyy-mm-dd) stops at the page's last complete day, so preliminary days
 * don't count here while the month's totals leave them out.
 */
async function monthPlants(env: Env, month: string, through: string | null): Promise<MonthPlants> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, "bad month");
  if (through !== null && !/^\d{4}-\d{2}-\d{2}$/.test(through)) throw new HttpError(400, "bad through date");
  const first = month + "-01";
  const last = through !== null && through < month + "-31" ? through : month + "-31";
  // Summed in SQLite, so the Worker never parses a month of per-plant JSON itself.
  const [rows, days] = await env.DB.batch([
    env.DB.prepare(
      `WITH g AS (
         SELECT j.key AS code, sum(j.value) AS kwh FROM plant_gen p, json_each(p.gen) j
         WHERE p.date BETWEEN ?1 AND ?2 GROUP BY j.key HAVING sum(j.value) > 0),
       t AS (
         SELECT g.code, coalesce(pl.name, g.code) AS name, coalesce(upper(pl.type), 'OTHER') AS type, g.kwh
         FROM g LEFT JOIN plants pl ON pl.code = g.code),
       r AS (
         SELECT *, row_number() OVER (PARTITION BY type ORDER BY kwh DESC) AS rn,
           count(*) OVER (PARTITION BY type) AS plants, sum(kwh) OVER (PARTITION BY type) AS type_kwh
         FROM t)
       SELECT type, code, name, kwh, plants, type_kwh FROM r WHERE rn <= ?3 ORDER BY type, kwh DESC`,
    ).bind(first, last, TOP_PLANTS),
    env.DB.prepare("SELECT count(*) AS n FROM plant_gen WHERE date BETWEEN ?1 AND ?2").bind(first, last),
  ]);
  const out: MonthPlants = { month, days: Number((days?.results[0] as { n?: number } | undefined)?.n ?? 0), types: {} };
  type Row = { type: string; code: string; name: string; kwh: number; plants: number; type_kwh: number };
  for (const r of (rows?.results ?? []) as Row[]) {
    const t = (out.types[r.type] ??= { plants: r.plants, gwh: r.type_kwh / 1e6, top: [] });
    t.top.push({ code: r.code, name: r.name, gwh: r.kwh / 1e6 });
  }
  return out;
}

async function ask(req: Request, env: Env): Promise<Question> {
  const b = await body<{ question?: unknown; mode?: unknown }>(req);
  const question = String(b.question ?? "").trim();
  const mode = parseMode(b.mode);
  if (!question) throw new HttpError(400, "Type a question first.");
  if (question.length > MAX_QUESTION) throw new HttpError(400, `Keep questions under ${MAX_QUESTION} characters.`);
  const { used, limit } = await budget(env);
  const over = budgetError(used, limit, mode);
  if (over) throw new HttpError(429, over);
  const now = new Date();
  const q: Question = {
    id: crypto.randomUUID().slice(0, 8), asked_at: now.toISOString(), question, mode, status: "queued",
    answered_at: null, answer: null, report_name: null, cost_usd: null, duration_s: null, error: null,
  };
  await env.DB.prepare(
    "INSERT INTO questions (id, asked_at, ask_day, question, mode, units, status) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'queued')",
  ).bind(q.id, q.asked_at, bogotaDate(now), question, mode, MODE_UNITS[mode]).run();
  return q;
}

async function report(env: Env, name: string): Promise<Report> {
  const r = await env.DB.prepare("SELECT name, updated_at, markdown FROM reports WHERE name = ?1").bind(name).first<Report>();
  if (!r) throw new HttpError(404, "Report not found.");
  return r;
}

async function ownerApi(req: Request, env: Env, path: string, role: Role): Promise<Response> {
  if (path === "/api/dashboard") return json(await dashboard(env, role));
  if (role !== "owner" && (path === "/api/questions" || path === "/api/ask")) {
    throw new HttpError(403, "Only the owner can ask questions.");
  }
  if (path === "/api/questions") return json(await questions(env));
  if (path === "/api/ask") return json(await ask(req, env));
  if (path.startsWith("/api/month/")) {
    const through = new URL(req.url).searchParams.get("through");
    return json(await monthPlants(env, path.slice("/api/month/".length), through));
  }
  if (path.startsWith("/api/reports/")) return json(await report(env, decodeURIComponent(path.slice("/api/reports/".length))));
  throw new HttpError(404, "not found");
}

// ---- Mac bridge API (scripts/web_bridge.py) --------------------------------------

interface MacBody {
  action?: string;
  id?: string;
  status?: string;
  answer?: string;
  error?: string;
  report_name?: string;
  report_markdown?: string;
  name?: string;
  markdown?: string;
  cost_usd?: number;
  duration_s?: number;
  session_id?: string;
}

function upsertReport(env: Env, name: string, markdown: string) {
  if (!name || name.length > 200) throw new HttpError(400, "bad report name");
  if (markdown.length > MAX_REPORT) markdown = markdown.slice(0, MAX_REPORT) + "\n\n…[truncated]";
  return env.DB.prepare(
    "INSERT INTO reports (name, updated_at, markdown) VALUES (?1, ?2, ?3) " +
      "ON CONFLICT (name) DO UPDATE SET updated_at = ?2, markdown = ?3",
  ).bind(name, new Date().toISOString(), markdown);
}

async function macApi(req: Request, env: Env): Promise<Response> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!env.MAC_TOKEN_SHA256 || token.length < 32 || !sameHex(await sha256Hex(token), env.MAC_TOKEN_SHA256)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }
  const b = await body<MacBody>(req);
  const now = new Date().toISOString();
  switch (b.action) {
    case "poll": {
      await setState(env.DB, "mac_last_seen", now);
      const { results } = await env.DB.prepare(
        "SELECT id, question, mode FROM questions WHERE status = 'queued' ORDER BY asked_at",
      ).all();
      return json({ ok: true, queued: results });
    }
    case "start":
      await env.DB.prepare("UPDATE questions SET status = 'running', started_at = ?2 WHERE id = ?1")
        .bind(String(b.id), now).run();
      return json({ ok: true });
    case "answer": {
      const statements = [
        env.DB.prepare(
          `UPDATE questions SET status = ?2, answered_at = ?3, answer = ?4, report_name = ?5, cost_usd = ?6,
             duration_s = ?7, session_id = ?8, error = ?9 WHERE id = ?1`,
        ).bind(
          String(b.id), b.status === "done" ? "done" : "failed", now, b.answer ?? "", b.report_name ?? "",
          b.cost_usd ?? null, b.duration_s ?? null, b.session_id ?? "", (b.error ?? "").slice(0, 2000),
        ),
      ];
      if (b.report_name && b.report_markdown) statements.push(upsertReport(env, b.report_name, b.report_markdown));
      await env.DB.batch(statements);
      return json({ ok: true });
    }
    case "push_report":
      await upsertReport(env, String(b.name ?? ""), String(b.markdown ?? "")).run();
      return json({ ok: true });
    default:
      return json({ ok: false, error: "unknown action" }, 400);
  }
}

// ---- entry ----------------------------------------------------------------------

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const claims = await authenticate(req, env);
    const path = new URL(req.url).pathname;
    try {
      if (path === "/api/mac") return claims ? await macApi(req, env) : text("Not signed in.", 401);
      const role = roleFor(claims?.email, env.OWNER_EMAIL ?? "");
      if (path === "/login") {
        return role === "owner" ? withHeaders(Response.redirect(new URL("/", req.url).toString(), 302))
          : text("Only the owner can sign in here.", 403);
      }
      if (path.startsWith("/api/")) return await ownerApi(req, env, path, role);
      return withHeaders(await env.ASSETS.fetch(req));
    } catch (err) {
      if (err instanceof HttpError) return json({ ok: false, error: err.message }, err.status);
      console.error(err);
      return json({ ok: false, error: "server error" }, 500);
    }
  },

  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    // Awaited, not waitUntil: a failed refresh then shows as a failed cron run.
    console.log("refresh", JSON.stringify(await refreshOnce(env.DB)));
  },
} satisfies ExportedHandler<Env>;
