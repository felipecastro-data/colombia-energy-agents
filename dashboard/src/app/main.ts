// Dashboard page: the 3D grid world for the selected month, its frosted cards, the
// market-wide panels and the Ask chat. On phones a bottom tab bar switches sections.

import type { DashboardResponse, MonthPlants } from "../shared/types";
import * as api from "./api";
import { renderBudget, renderMac, renderQuestions, renderReports, startPolling, wireAsk } from "./ask";
import { renderCard } from "./cards";
import { $, el } from "./dom";
import { ago, fmt, shortDate } from "./format";
import { icon } from "./icons";
import { availableMonths, completeRows, defaultMonth, monthLabel, monthStats, SOURCES } from "./metrics";
import type { MonthStats } from "./metrics";
import { renderPanels } from "./panels";
import { bogotaToday } from "./time";
import type { NodeKey, World, WorldLabel } from "./world/world";
import "./styles.css";

const state: {
  data: DashboardResponse | null;
  month: string | null;
  stats: MonthStats | null;
  plants: Map<string, MonthPlants>;
  loadingMonth: string | null;
  selected: NodeKey | null;
  world: World | null;
} = { data: null, month: null, stats: null, plants: new Map(), loadingMonth: null, selected: null, world: null };

// ---- world -----------------------------------------------------------------------------

function worldLabels(s: MonthStats): WorldLabel[] {
  const gwh = (v: number) => `${fmt(v, v < 100 ? 1 : 0)} GWh`;
  const labels: WorldLabel[] = [
    { key: "hub", title: "Total energy", abbr: "Total", color: "var(--teal)", short: gwh(s.gen),
      rows: [["Generated", gwh(s.gen)], ["Renewables", `${fmt(s.renewableShare, 0)}%`]] },
    { key: "grid", title: "Substation", abbr: "Grid", color: "var(--teal)", short: `${fmt(s.priceAvg, 0)} COP`,
      rows: [["Spot price", `${fmt(s.priceAvg, 0)} COP/kWh`], ["Gen − demand", `${s.balance >= 0 ? "+" : ""}${fmt(s.balance, 0)} GWh`]] },
    { key: "city", title: "Demand", abbr: "Demand", color: "var(--amber)", short: gwh(s.demand),
      rows: [["Real demand", gwh(s.demand)], ["Peak day", s.peakDemand ? `${fmt(s.peakDemand.value, 1)} GWh` : "–"]] },
  ];
  for (const info of SOURCES) {
    const src = s.sources[info.key];
    const share = `${fmt(src.share, src.share < 1 ? 2 : 1)}%`;
    labels.push({
      key: info.key, title: info.label, abbr: info.key === "cogen" ? "Cogen" : info.label, color: info.color,
      short: `${fmt(src.share, src.share < 10 ? 1 : 0)}%`,
      rows: info.key === "hydro"
        ? [["Generated", gwh(src.gwh)], ["Reservoir", `${fmt(s.reservoir.end, 1)}%`]]
        : [["Generated", gwh(src.gwh)], ["Share", share]],
    });
  }
  return labels;
}

function updateWorld() {
  const s = state.stats;
  if (!state.world || !s) return;
  const shares: Partial<Record<NodeKey, number>> = { hub: 1, grid: 0.8, city: 0.8 };
  for (const info of SOURCES) shares[info.key] = s.sources[info.key].share / 100;
  state.world.setData(shares, s.reservoir.end, worldLabels(s));
}

async function startWorld() {
  const host = $("#world");
  try {
    const { World } = await import("./world/world");
    const world = new World(host);
    world.onSelect = (key) => (key ? openCard(key) : closeCard());
    state.world = world;
    world.setTheme(document.documentElement.dataset.theme === "light");
    updateWorld();
    if (state.selected) world.select(state.selected);
  } catch (e) {
    console.error(e);
    const msg = $("#world-msg");
    msg.hidden = false;
    msg.textContent = "The 3D view needs WebGL, which this browser could not start. The figures below still work.";
  }
}

// ---- cards -----------------------------------------------------------------------------

function openCard(key: NodeKey) {
  if (!state.stats) return;
  state.selected = key;
  state.world?.select(key);
  const card = $("#card");
  renderCard(card, key, {
    stats: state.stats,
    plants: state.month ? (state.plants.get(state.month) ?? null) : null,
    plantsLoading: state.loadingMonth === state.month,
    onClose: closeCard,
    onPick: openCard,
  });
  card.hidden = false;
  card.scrollTop = 0;
  document.body.classList.add("card-open");
}

function closeCard() {
  state.selected = null;
  state.world?.select(null);
  $("#card").hidden = true;
  document.body.classList.remove("card-open");
}

// ---- month ---------------------------------------------------------------------------------

/** Per-plant totals over the same complete days as the month's stats (`through`). */
async function loadPlants(month: string, through: string | null) {
  if (state.plants.has(month)) return;
  state.loadingMonth = month;
  try {
    state.plants.set(month, await api.getMonth(month, through));
  } catch (e) {
    console.error(e);
  } finally {
    if (state.loadingMonth === month) state.loadingMonth = null;
  }
  if (state.month === month) render();
}

function render() {
  if (!state.data || !state.month) return;
  const stats = monthStats(state.data.daily, state.month);
  state.stats = stats;
  renderPanels(stats, state.plants.get(state.month) ?? null, openCard);
  updateWorld();
  if (state.selected) openCard(state.selected);
  const through = stats.through ? shortDate(stats.through) : "–";
  $("#updated").textContent = `${monthLabel(state.month)} · month to date through ${through} · XM refreshed ${ago(state.data.last_refresh)}`;
}

function setMonth(month: string) {
  state.month = month;
  render();
  void loadPlants(month, state.stats?.through ?? null);
}

function fillMonths(months: string[], selected: string) {
  const select = $<HTMLSelectElement>("#month");
  select.replaceChildren(...months.map((m) => {
    const o = el("option", "", monthLabel(m));
    o.value = m;
    o.selected = m === selected;
    return o;
  }));
}

// ---- theme ---------------------------------------------------------------------------------

type Theme = "light" | "dark";
const THEME_KEY = "theme";

/** The viewer's last choice, else the system setting. */
function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // storage unavailable: fall back to the system setting
  }
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  const light = theme === "light";
  const button = $("#theme");
  const label = light ? "Switch to night theme" : "Switch to day theme";
  button.replaceChildren(icon(light ? "moon" : "solar", 16));
  button.setAttribute("aria-label", label);
  button.title = label;
  state.world?.setTheme(light);
  render(); // charts read their colors when drawn
}

// ---- chrome --------------------------------------------------------------------------------

function wireChrome() {
  setTheme(initialTheme());
  $("#theme").addEventListener("click", () => {
    const next: Theme = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // not remembered, still switched
    }
    setTheme(next);
  });
  $("#month").addEventListener("change", (e) => setMonth((e.target as HTMLSelectElement).value));
  $("#zin").append(icon("plus", 16));
  $("#zout").append(icon("minus", 16));
  $("#zreset").append(icon("target", 16));
  $("#zin").addEventListener("click", () => state.world?.zoom(1.25));
  $("#zout").addEventListener("click", () => state.world?.zoom(0.8));
  $("#zreset").addEventListener("click", () => state.world?.reset());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$<HTMLDialogElement>("#report").open) closeCard();
  });
  const bar = $("#tabbar");
  bar.querySelectorAll<HTMLElement>("[data-icon]").forEach((s) => s.append(icon(s.dataset.icon!, 20)));
  bar.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button[data-tab]");
    if (!b) return;
    document.body.dataset.tab = b.dataset.tab!;
    bar.querySelectorAll("button").forEach((x) => x.toggleAttribute("aria-current", x === b));
    if (b.dataset.tab !== "world") closeCard();
    window.scrollTo({ top: 0 });
  });
  const tick = () => {
    $("#clock").textContent = new Date().toLocaleString("en-US", {
      timeZone: "America/Bogota", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    }) + " COT";
  };
  tick();
  setInterval(tick, 30_000);
}

async function load() {
  wireChrome();
  const data = await api.getDashboard();
  state.data = data;
  const canAsk = data.role === "owner";
  document.body.classList.toggle("viewer", !canAsk);
  wireAsk(canAsk);
  $("#loading").hidden = true;
  $("#app").hidden = false;
  renderReports(data.reports);
  if (canAsk) {
    renderMac(data.mac);
    renderBudget(data.budget);
    renderQuestions(data.questions);
    startPolling();
  }

  const { rows } = completeRows(data.daily);
  const month = defaultMonth(rows, bogotaToday());
  if (month) {
    fillMonths(availableMonths(rows), month);
    setMonth(month);
  } else {
    $("#updated").textContent = "No market data yet: the first XM backfill runs in the background. Check back in a few minutes.";
  }
  void startWorld();
}

load().catch((e: unknown) => {
  $("#loading").textContent = e instanceof Error ? e.message : String(e);
  $("#loading").classList.add("err");
});
