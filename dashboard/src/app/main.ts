// Dashboard page: the 3D grid world for the selected month, its frosted cards, the
// market-wide panels and the Ask chat. On phones a bottom tab bar switches sections.

import type { DashboardResponse, MonthPlants } from "../shared/types";
import * as api from "./api";
import { renderBudget, renderMac, renderQuestions, renderReports, startPolling, wireAsk } from "./ask";
import { renderCard } from "./cards";
import { $, el } from "./dom";
import { ago, fmt, shortDate } from "./format";
import { icon } from "./icons";
import { availableMonths, completeRows, dayStats, defaultMonth, monthLabel, monthStats, pace, priceLevel, SOURCES } from "./metrics";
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
  /** Day shown in the world (index into the month's days), or null for the whole month. */
  day: number | null;
} = { data: null, month: null, stats: null, plants: new Map(), loadingMonth: null, selected: null, world: null, day: null };

// ---- world -----------------------------------------------------------------------------

function worldLabels(s: MonthStats, day: boolean): WorldLabel[] {
  const gwh = (v: number) => `${fmt(v, v < 100 ? 1 : 0)} GWh`;
  const labels: WorldLabel[] = [
    { key: "hub", title: "Total energy", abbr: "Total", color: "var(--teal)", short: gwh(s.gen),
      rows: [["Generated", gwh(s.gen)], ["Renewables", `${fmt(s.renewableShare, 0)}%`]] },
    { key: "grid", title: "Substation", abbr: "Grid", color: "var(--teal)", short: `${fmt(s.priceAvg, 0)} COP`,
      rows: [["Spot price", `${fmt(s.priceAvg, 0)} COP/kWh`], ["Gen − demand", `${s.balance >= 0 ? "+" : ""}${fmt(s.balance, 0)} GWh`]] },
    { key: "city", title: "Demand", abbr: "Demand", color: "var(--amber)", short: gwh(s.demand),
      rows: [["Real demand", gwh(s.demand)], day ? ["Spot price", `${fmt(s.priceAvg, 0)} COP/kWh`] : ["Peak day", s.peakDemand ? `${fmt(s.peakDemand.value, 1)} GWh` : "–"]] },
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
  const month = state.stats;
  if (!month) return;
  const { day } = state;
  const s = day === null ? month : dayStats(month, day);
  const price = priceLevel(state.data?.daily ?? [], s.priceAvg);
  renderTimeline(month, s, price);
  if (!state.world) return;
  const shares: Partial<Record<NodeKey, number>> = { hub: 1, grid: 0.8, city: 0.8 };
  for (const info of SOURCES) shares[info.key] = s.sources[info.key].share / 100;
  const paces: Partial<Record<NodeKey, number>> = {};
  if (day !== null) {
    for (const info of SOURCES) paces[info.key] = pace(month.sources[info.key].daily, day);
    paces.city = paces.grid = pace(month.rows.map((r) => r.demand_gwh), day);
  }
  state.world.setData(shares, s.reservoir.end, price, worldLabels(s, day !== null), paces);
}

// ---- timeline: one day at a time -----------------------------------------------------------

const DAY_MS = 900;
let playing: ReturnType<typeof setInterval> | undefined;

function renderTimeline(month: MonthStats, shown: MonthStats, price: number | null) {
  const { day } = state;
  $("#timeline").hidden = month.rows.length < 2;
  const range = $<HTMLInputElement>("#tl-range");
  const last = Math.max(0, month.rows.length - 1);
  range.max = String(last);
  range.value = String(day ?? last);
  range.style.setProperty("--fill", `${last ? (Number(range.value) / last) * 100 : 100}%`);
  range.setAttribute("aria-valuetext", day === null ? "Whole month" : shortDate(month.dates[day]!));
  $("#tl-date").textContent = day === null ? "Whole month" : shortDate(month.dates[day]!);
  const swatch = el("i");
  swatch.style.setProperty("--p", String(price ?? 0));
  const cost = el("span", "tl-price");
  cost.title = "Colors the glow around the city: green is cheap, red is expensive";
  cost.append(swatch, `${fmt(shown.priceAvg, 0)} COP/kWh`);
  $("#tl-facts").replaceChildren(cost, el("span", "tl-res", `Reservoir ${fmt(shown.reservoir.end, 1)}%`));
  $("#tl-month").hidden = day === null;
  const label = playing ? "Pause" : "Play the month day by day";
  const play = $("#tl-play");
  if (play.getAttribute("aria-label") !== label) {
    play.replaceChildren(icon(playing ? "pause" : "play", 15));
    play.setAttribute("aria-label", label);
    play.title = label;
  }
}

function showDay(day: number | null) {
  state.day = day;
  updateWorld();
}

function pause() {
  clearInterval(playing);
  playing = undefined;
}

function wireTimeline() {
  const last = () => (state.stats?.rows.length ?? 1) - 1;
  $("#tl-play").addEventListener("click", () => {
    if (playing) {
      pause();
      updateWorld();
      return;
    }
    playing = setInterval(() => {
      const next = (state.day ?? 0) + 1;
      if (next >= last()) pause();
      showDay(Math.min(next, last()));
    }, DAY_MS);
    showDay(state.day === null || state.day >= last() ? 0 : state.day);
  });
  $("#tl-range").addEventListener("input", (e) => {
    pause();
    showDay(Number((e.target as HTMLInputElement).value));
  });
  $("#tl-month").addEventListener("click", () => {
    pause();
    showDay(null);
  });
}

async function startWorld() {
  const host = $("#world");
  try {
    const { World } = await import("./world/world");
    const light = () => document.documentElement.dataset.theme === "light";
    const world = await World.create(host, light());
    world.onSelect = (key) => (key ? openCard(key) : closeCard());
    state.world = world;
    world.setTheme(light()); // it may have been switched while loading
    updateWorld();
    if (state.selected) world.select(state.selected);
    $("#world-msg").hidden = true;
  } catch (e) {
    console.error(e);
    $("#world-msg").textContent = "The 3D view could not start: it needs WebGL and a working connection. The figures around it still work.";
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
  pause();
  state.day = null;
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

function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  const light = theme === "light";
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content = light ? "#e8edf5" : "#15171a";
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
  // public/theme.js already picked the theme (saved choice, else the system setting).
  setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
  $("#theme").addEventListener("click", () => {
    const next: Theme = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // not remembered, still switched
    }
    setTheme(next);
  });
  wireTimeline();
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
