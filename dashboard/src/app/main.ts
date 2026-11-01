// Dashboard page: market tiles, charts and table, plus the Ask panel.

import DOMPurify from "dompurify";
import { marked } from "marked";
import type { Budget, DailyRow, DashboardResponse, MacStatus, Mode, Question, QuestionStatus } from "../shared/types";
import * as api from "./api";
import { renderCharts } from "./charts";
import { ago, fmt, latestComplete, shortDate, windowed } from "./format";
import "./styles.css";

function $<T extends HTMLElement = HTMLElement>(sel: string): T {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error("missing element " + sel);
  return el;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** Markdown from the agents, sanitized. */
function setMarkdown(node: HTMLElement, markdown: string) {
  node.innerHTML = DOMPurify.sanitize(marked.parse(markdown, { async: false }));
}

const state: { data: DashboardResponse | null; days: number; poll: number | undefined; budget: Budget | null } = {
  data: null, days: 90, poll: undefined, budget: null,
};

// ---- market data ------------------------------------------------------------------

function renderTiles(rows: DailyRow[]) {
  const i = latestComplete(rows);
  const r = rows[i];
  const prev = rows.slice(Math.max(0, i - 7), i);
  const avg = (k: "price_avg" | "demand_gwh") => (prev.length ? prev.reduce((a, x) => a + (x[k] ?? 0), 0) / prev.length : null);
  const delta = (now: number | null | undefined, base: number | null, unit: string) =>
    now === null || now === undefined || base === null ? "" : `${now >= base ? "▲" : "▼"} ${fmt(Math.abs(now - base), 1)}${unit} vs prior 7-day avg`;
  const genTotal = r ? (["hydro_gwh", "thermal_gwh", "solar_gwh", "wind_gwh", "cogen_gwh", "other_gwh"] as const)
    .reduce((a, k) => a + (r[k] ?? 0), 0) : 0;
  const hydroShare = r && genTotal ? ((r.hydro_gwh ?? 0) / genTotal) * 100 : null;
  const resDay = [...rows].reverse().find((x) => x.reservoir_pct !== null);
  const day = r ? shortDate(r.date) : "";
  const tiles: [string, string, string, string][] = [
    ["Spot price · " + day, fmt(r?.price_avg, 0), "COP/kWh", delta(r?.price_avg, avg("price_avg"), "")],
    ["Demand · " + day, fmt(r?.demand_gwh, 1), "GWh", delta(r?.demand_gwh, avg("demand_gwh"), " GWh")],
    ["Reservoirs · " + (resDay ? shortDate(resDay.date) : ""), fmt(resDay?.reservoir_pct, 1), "%", "of useful capacity"],
    ["Hydro share · " + day, fmt(hydroShare, 1), "%", "of generation that day"],
  ];
  $("#tiles").replaceChildren(...tiles.map(([label, value, unit, note]) => {
    const card = el("div", "card tile");
    const v = el("div", "value", value);
    v.append(el("span", "unit", unit));
    card.append(el("div", "label", label), v, el("div", "note", note));
    return card;
  }));
}

function renderTable(rows: DailyRow[]) {
  const last = latestComplete(rows);
  const cols: [keyof DailyRow, string, number][] = [
    ["date", "Date", 0], ["price_avg", "Price COP/kWh", 0], ["demand_gwh", "Demand GWh", 1],
    ["hydro_gwh", "Hydro GWh", 1], ["thermal_gwh", "Thermal GWh", 1], ["solar_gwh", "Solar GWh", 1],
    ["reservoir_pct", "Reservoir %", 1], ["inflows_gwh", "Inflows GWh", 1], ["co2_g_kwh", "gCO₂e/kWh", 0],
  ];
  const table = el("table");
  const head = el("tr");
  head.append(...cols.map(([, label]) => el("th", "", label)));
  table.append(el("thead"), el("tbody"));
  table.tHead!.append(head);
  rows.forEach((r, i) => {
    const prelim = i > last;
    const tr = el("tr", prelim ? "prelim" : "");
    tr.append(...cols.map(([k, , d]) =>
      el("td", "", k === "date" ? r.date + (prelim ? " (preliminary)" : "") : fmt(r[k] as number | null, d))));
    table.tBodies[0]!.prepend(tr);
  });
  $("#table").replaceChildren(table);
}

function render() {
  if (!state.data) return;
  const rows = windowed(state.data.daily, state.days);
  const empty = $("#empty");
  empty.hidden = rows.length > 0;
  empty.textContent = "No market data yet: the first XM backfill runs in the background, newest days first. Check back in a few minutes.";
  renderTiles(rows);
  renderCharts(rows);
  renderTable(rows);
}

// ---- Ask panel ---------------------------------------------------------------------

function selectedMode(): Mode {
  return ($("#mode").querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.dataset.mode as Mode) ?? "quick";
}

function renderMac(mac: MacStatus) {
  const online = !!mac.last_seen && Date.now() - new Date(mac.last_seen).getTime() < 3 * 60 * 1000;
  const label = !mac.paired ? "Mac not paired" : online ? "✓ Mac online" : "Mac offline · seen " + ago(mac.last_seen);
  const dot = el("span", "dot" + (online ? " on" : ""));
  $("#mac").replaceChildren(dot, el("span", "", label));
  $("#ask-hint").textContent = !mac.paired ? "Pair your Mac to get answers (see README)."
    : online ? "Your Mac picks up questions within about a minute. A quick answer takes 1–3 minutes."
    : "Your Mac is off or asleep: questions wait in the queue and run when it is back.";
}

function renderBudget(budget: Budget) {
  state.budget = budget;
  const left = Math.max(0, budget.limit - budget.used);
  const cost = budget.cost[selectedMode()];
  $("#budget").textContent = `${left} of ${budget.limit} question units left today · Quick ${budget.cost.quick}, Thorough ${budget.cost.thorough}`;
  $<HTMLButtonElement>("#ask").disabled = cost > left;
}

const STATUS: Record<QuestionStatus, [string, string]> = {
  queued: ["⏳", "Queued"], running: ["⚙️", "Working…"], done: ["✓", "Answered"], failed: ["✕", "Failed"],
};

function renderQuestions(qs: Question[]) {
  if (!qs.length) {
    $("#qlist").replaceChildren(el("li", "hint", "No questions yet."));
    return;
  }
  $("#qlist").replaceChildren(...qs.map((q) => {
    const li = el("li", "q");
    const [icon, label] = STATUS[q.status] ?? ["•", q.status];
    const meta = el("div", "meta");
    meta.append(
      el("span", "status " + q.status, `${icon} ${label}`),
      el("span", "", [q.mode === "thorough" ? "Thorough" : "Quick", ago(q.asked_at),
        q.duration_s ? fmt(q.duration_s) + "s" : "", q.cost_usd ? "≈$" + fmt(q.cost_usd, 2) + " API-equiv." : ""]
        .filter(Boolean).join(" · ")),
    );
    li.append(el("div", "text", q.question), meta);
    if (q.answer) {
      const answer = el("div", "answer md");
      setMarkdown(answer, q.answer);
      li.append(answer);
    }
    if (q.error) li.append(el("div", "err", q.error));
    if (q.report_name) {
      const link = el("button", "link", "Open full report →");
      link.addEventListener("click", () => openReport(q.report_name!));
      li.append(link);
    }
    return li;
  }));
}

async function openReport(name: string) {
  const dlg = $<HTMLDialogElement>("#report");
  const body = $("#report-body");
  $("#report-title").textContent = name;
  body.replaceChildren(el("p", "hint", "Loading…"));
  dlg.showModal();
  try {
    setMarkdown(body, (await api.getReport(name)).markdown);
  } catch (e) {
    body.replaceChildren(el("p", "err", e instanceof Error ? e.message : String(e)));
  }
}

async function submitQuestion() {
  const text = $<HTMLTextAreaElement>("#q").value.trim();
  $("#ask-err").textContent = "";
  if (!text) return;
  const button = $<HTMLButtonElement>("#ask");
  button.disabled = true;
  try {
    await api.ask(text, selectedMode());
    $<HTMLTextAreaElement>("#q").value = "";
  } catch (e) {
    $("#ask-err").textContent = e instanceof Error ? e.message : String(e);
  } finally {
    button.disabled = false;
    await refreshQuestions().catch(() => {});
  }
}

async function refreshQuestions() {
  window.clearTimeout(state.poll);
  try {
    const r = await api.getQuestions();
    renderMac(r.mac);
    renderBudget(r.budget);
    renderQuestions(r.questions);
    const busy = r.questions.some((q) => q.status === "queued" || q.status === "running");
    state.poll = window.setTimeout(() => void refreshQuestions(), busy ? 15000 : 60000);
  } catch (e) {
    state.poll = window.setTimeout(() => void refreshQuestions(), 60000);
    throw e;
  }
}

// ---- wiring ------------------------------------------------------------------------

function pressOnly(group: HTMLElement, target: Element) {
  group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === target)));
}

$("#range").addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>("button");
  if (!b || !state.data) return;
  state.days = Number(b.dataset.days);
  pressOnly($("#range"), b);
  render();
});
$("#mode").addEventListener("click", (e) => {
  const b = (e.target as Element).closest("button");
  if (!b) return;
  pressOnly($("#mode"), b);
  if (state.budget) renderBudget(state.budget);
});
$("#ask").addEventListener("click", () => void submitQuestion());
$("#q").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submitQuestion();
});
$("#report-close").addEventListener("click", () => $<HTMLDialogElement>("#report").close());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.data) void refreshQuestions().catch(() => {});
});

async function load() {
  const data = await api.getDashboard();
  state.data = data;
  const days = data.daily.filter((r) => r.price_avg !== null).length;
  $("#updated").textContent = `XM public data · refreshed ${ago(data.last_refresh)} · ${days} days stored`;
  $("#loading").hidden = true;
  $("#app").hidden = false;
  renderMac(data.mac);
  renderBudget(data.budget);
  renderQuestions(data.questions);
  render();
  state.poll = window.setTimeout(() => void refreshQuestions().catch(() => {}), 60000);
}

load().catch((e: unknown) => {
  $("#loading").textContent = e instanceof Error ? e.message : String(e);
  $("#loading").classList.add("err");
});
