// The Ask panel: questions go to the queue, the Mac's agent team answers them.

import type { Budget, MacStatus, Mode, Question, QuestionStatus, ReportSummary } from "../shared/types";
import * as api from "./api";
import { $, el, setMarkdown } from "./dom";
import { ago, fmt } from "./format";

const state: { poll: number | undefined; budget: Budget | null } = { poll: undefined, budget: null };

function selectedMode(): Mode {
  return ($("#mode").querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.dataset.mode as Mode) ?? "quick";
}

export function renderMac(mac: MacStatus) {
  const online = !!mac.last_seen && Date.now() - new Date(mac.last_seen).getTime() < 3 * 60 * 1000;
  const label = !mac.paired ? "Mac not paired" : online ? "Mac online" : "Mac offline · " + ago(mac.last_seen);
  const dot = el("span", "dot" + (online ? " on" : ""));
  $("#mac").replaceChildren(dot, el("span", "", label));
  $("#ask-hint").textContent = !mac.paired ? "Pair your Mac to get answers (see README)."
    : online ? "Your Mac picks up questions within about a minute. A quick answer takes 1–3 minutes."
    : "Your Mac is off or asleep: questions wait in the queue and run when it is back.";
}

export function renderBudget(budget: Budget) {
  state.budget = budget;
  const left = Math.max(0, budget.limit - budget.used);
  const cost = budget.cost[selectedMode()];
  $("#budget").textContent = `${left} of ${budget.limit} question units left today · Quick ${budget.cost.quick}, Thorough ${budget.cost.thorough}`;
  $<HTMLButtonElement>("#ask").disabled = cost > left;
}

const STATUS: Record<QuestionStatus, [string, string]> = {
  queued: ["⏳", "Queued"], running: ["⚙️", "Working…"], done: ["✓", "Answered"], failed: ["✕", "Failed"],
};

export function renderQuestions(qs: Question[]) {
  if (!qs.length) {
    $("#qlist").replaceChildren(el("li", "hint", "No questions yet. Ask about prices, demand, hydrology or any plant type."));
    return;
  }
  $("#qlist").replaceChildren(...qs.map((q) => {
    const li = el("li", "q");
    const [mark, label] = STATUS[q.status] ?? ["•", q.status];
    const meta = el("div", "meta");
    meta.append(
      el("span", "status " + q.status, `${mark} ${label}`),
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
      link.addEventListener("click", () => void openReport(q.report_name!));
      li.append(link);
    }
    return li;
  }));
}

export function renderReports(reports: ReportSummary[]) {
  const list = $("#rlist");
  if (!reports.length) {
    list.replaceChildren(el("li", "hint", "No reports yet. Answers to your questions add reports here."));
    return;
  }
  list.replaceChildren(...reports.map((r) => {
    const li = el("li");
    const b = el("button", "report-row");
    b.append(el("span", "name", r.name), el("span", "when", ago(r.updated_at)));
    b.addEventListener("click", () => void openReport(r.name));
    li.append(b);
    return li;
  }));
}

export async function openReport(name: string) {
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

export async function refreshQuestions() {
  window.clearTimeout(state.poll);
  try {
    const r = await api.getQuestions();
    renderMac(r.mac);
    renderBudget(r.budget);
    renderQuestions(r.questions);
    const busy = r.questions.some((q) => q.status === "queued" || q.status === "running");
    state.poll = window.setTimeout(() => void refreshQuestions().catch(() => {}), busy ? 15000 : 60000);
  } catch (e) {
    state.poll = window.setTimeout(() => void refreshQuestions().catch(() => {}), 60000);
    throw e;
  }
}

export function startPolling() {
  state.poll = window.setTimeout(() => void refreshQuestions().catch(() => {}), 60000);
}

/** Wires the Ask panel; a viewer (`canAsk` false) only gets the report dialog. */
export function wireAsk(canAsk: boolean) {
  $("#report-close").addEventListener("click", () => $<HTMLDialogElement>("#report").close());
  if (!canAsk) return;
  $("#mode").addEventListener("click", (e) => {
    const b = (e.target as Element).closest("button");
    if (!b) return;
    $("#mode").querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    if (state.budget) renderBudget(state.budget);
  });
  $("#ask").addEventListener("click", () => void submitQuestion());
  $("#q").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submitQuestion();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshQuestions().catch(() => {});
  });
}
