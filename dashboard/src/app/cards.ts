// The frosted stats card that opens when a facility is clicked. Metrics specific to one
// plant type (reservoir, inflows, its plants) live only in that type's card.

import type { MonthPlants, TypePlants } from "../shared/types";
import { area, bars, draw, line, sweep, accent, amber } from "./charts";
import { badge, el, valueWithUnit } from "./dom";
import { fmt, shortDate } from "./format";
import { icon } from "./icons";
import { monthLabel, pctChange, prevMonth, SOURCES } from "./metrics";
import type { MonthStats, Source, SourceStats } from "./metrics";
import type { NodeKey } from "./world/world";

export interface CardContext {
  stats: MonthStats;
  plants: MonthPlants | null;
  /** True while the month's plant breakdown is being fetched. */
  plantsLoading: boolean;
  onClose(): void;
  onPick(key: NodeKey): void;
}

const short = (m: string) => new Date(m + "-15T12:00:00").toLocaleDateString("en-US", { month: "short" });

function ring(pct: number, color: string) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 44 44");
  svg.setAttribute("class", "ring");
  const mk = (stroke: string, dash: string) => {
    const c = document.createElementNS(ns, "circle");
    c.setAttribute("cx", "22");
    c.setAttribute("cy", "22");
    c.setAttribute("r", "18");
    c.setAttribute("fill", "none");
    c.style.stroke = stroke; // a style, so CSS variables work
    c.setAttribute("stroke-width", "4");
    c.setAttribute("stroke-linecap", "round");
    c.setAttribute("stroke-dasharray", dash);
    c.setAttribute("transform", "rotate(-90 22 22)");
    return c;
  };
  const len = 2 * Math.PI * 18;
  svg.append(mk("var(--tint-2)", `${len} ${len}`), mk(color, `${(Math.max(0, Math.min(100, pct)) / 100) * len} ${len}`));
  const wrap = el("div", "ring-wrap");
  wrap.append(svg, el("b", "", fmt(pct, pct < 10 ? 1 : 0) + "%"));
  return wrap;
}

interface Tile {
  label: string;
  value: string;
  unit?: string;
  note?: string;
  tone?: "up" | "down" | "";
}

function tiles(list: Tile[]) {
  const grid = el("div", "ctiles");
  for (const t of list) {
    const d = el("div", "ctile");
    d.append(el("span", "lbl", t.label), valueWithUnit(t.value, t.unit ?? ""));
    if (t.note) d.append(el("span", "note " + (t.tone ?? ""), t.note));
    grid.append(d);
  }
  return grid;
}

function change(now: number | null, base: number | null, month: string): Pick<Tile, "note" | "tone"> {
  const c = pctChange(now, base);
  if (c === null) return { note: "no data for " + short(prevMonth(month)) };
  return { note: `${c >= 0 ? "▲" : "▼"} ${fmt(Math.abs(c), 1)}% vs ${short(prevMonth(month))}`, tone: c >= 0 ? "up" : "down" };
}

function head(iconName: string, color: string, title: string, sub: string, onClose: () => void) {
  const h = el("div", "chead");
  const close = el("button", "iconbtn");
  close.setAttribute("aria-label", "Close");
  close.append(icon("close", 16));
  close.addEventListener("click", onClose);
  const text = el("div", "ctitle");
  text.append(el("h3", "", title), el("span", "", sub));
  h.append(badge(iconName, color, 18), text, close);
  return h;
}

function hero(value: string, unit: string, caption: string, pct: number | null, color: string) {
  const h = el("div", "chero");
  const left = el("div");
  left.append(valueWithUnit(value, unit, "big"), el("span", "cap", caption));
  h.append(left);
  if (pct !== null) h.append(ring(pct, color));
  return h;
}

function section(title: string) {
  const s = el("div", "csec");
  s.append(el("h4", "", title));
  return s;
}

function chartBox() {
  const box = el("div", "cchart");
  const canvas = el("canvas");
  canvas.setAttribute("role", "img");
  box.append(canvas);
  return { box, canvas };
}

function plantList(t: TypePlants | undefined, color: string, ctx: CardContext, days: number) {
  const s = section("Generation per plant");
  if (ctx.plantsLoading) {
    s.append(el("p", "hint", "Loading plants…"));
    return s;
  }
  if (!t || !ctx.plants || ctx.plants.days === 0) {
    s.append(el("p", "hint", "Plant data for this month is still being loaded from XM (about one day every 10 minutes). Check back later."));
    return s;
  }
  if (ctx.plants.days < days) {
    s.append(el("p", "hint", `Plant figures cover ${ctx.plants.days} of ${days} days so far; XM data is still loading.`));
  }
  const ul = el("ul", "plants");
  const max = t.top[0]?.gwh ?? 1;
  t.top.forEach((p, i) => {
    const li = el("li");
    const bar = el("i");
    bar.style.width = `${Math.max(2, (p.gwh / max) * 100)}%`;
    bar.style.background = color;
    const name = el("span", "pname", p.name);
    name.title = p.code;
    li.append(el("span", "rank", String(i + 1)), name, valueWithUnit(fmt(p.gwh, p.gwh < 10 ? 2 : 1), "GWh", "pval"),
      el("span", "pshare", fmt((p.gwh / t.gwh) * 100, 0) + "%"), el("span", "pbar", ""));
    li.querySelector(".pbar")!.append(bar);
    ul.append(li);
  });
  s.append(ul);
  const rest = t.plants - t.top.length;
  if (rest > 0) {
    const restGwh = t.gwh - t.top.reduce((a, p) => a + p.gwh, 0);
    s.append(el("p", "hint", `+ ${fmt(rest)} more plants · ${fmt(restGwh, 1)} GWh`));
  }
  return s;
}

function footnote(stats: MonthStats) {
  const parts = [`XM data for ${monthLabel(stats.month)}, ${stats.rows.length} days through ${stats.through ? shortDate(stats.through) : "–"}.`];
  if (stats.preliminary.length) {
    parts.push(`${stats.preliminary.length} newer day${stats.preliminary.length > 1 ? "s" : ""} left out: still preliminary.`);
  }
  return el("p", "cfoot", parts.join(" "));
}

const ICONS: Record<Source, string> = { hydro: "hydro", thermal: "thermal", solar: "solar", wind: "wind", cogen: "cogen" };

function sourceCard(host: HTMLElement, key: Source, ctx: CardContext) {
  const { stats } = ctx;
  const s: SourceStats = stats.sources[key];
  const { info } = s;
  const days = stats.rows.length;
  const type = ctx.plants?.types[info.type];
  host.append(
    head(ICONS[key], info.color, `${info.label} power`, `${monthLabel(stats.month)} · month to date`, ctx.onClose),
    hero(fmt(s.gwh, s.gwh < 100 ? 1 : 0), "GWh", "generated this month", s.share, info.color),
  );
  const list: Tile[] = [
    { label: "Average per day", value: fmt(s.avgDay, s.avgDay < 10 ? 2 : 1), unit: "GWh", ...change(s.avgDay, s.prevAvgDay, stats.month) },
    { label: "Peak day", value: s.peak ? fmt(s.peak.value, s.peak.value < 10 ? 2 : 1) : "–", unit: "GWh", note: s.peak ? shortDate(s.peak.date) : "" },
  ];
  if (key === "hydro") {
    const r = stats.reservoir;
    const dpp = r.start !== null && r.end !== null ? r.end - r.start : null;
    list.push(
      { label: "Reservoir level", value: fmt(r.end, 1), unit: "%",
        note: dpp === null ? "" : `${dpp >= 0 ? "▲" : "▼"} ${fmt(Math.abs(dpp), 1)} pts since ${shortDate(stats.dates[0] ?? "")}`, tone: dpp === null ? "" : dpp >= 0 ? "up" : "down" },
      { label: "Hydro inflows", value: fmt(stats.inflows.gwh, 0), unit: "GWh",
        note: stats.inflows.pctOfMean === null ? "" : `${fmt(stats.inflows.pctOfMean, 0)}% of historical mean`,
        tone: stats.inflows.pctOfMean === null ? "" : stats.inflows.pctOfMean >= 100 ? "up" : "down" },
    );
  }
  list.push({ label: "Plants generating", value: type ? fmt(type.plants) : "–", note: type ? "with output this month" : "" });
  list.push({ label: "Largest plant", value: type?.top[0]?.name ?? "–", note: type?.top[0] ? `${fmt((type.top[0].gwh / type.gwh) * 100, 0)}% of ${info.label.toLowerCase()} output` : "" });
  host.append(tiles(list));

  const sec = section(key === "hydro" ? "Daily generation and reservoir level" : "Daily generation");
  const { box, canvas } = chartBox();
  sec.append(box);
  host.append(sec, plantList(type, info.color, ctx, days), footnote(stats));
  const datasets = [bars(info.label, s.daily, info.color)];
  if (key === "hydro") {
    datasets.push(line("Reservoir", stats.rows.map((r) => r.reservoir_pct), accent(), { yAxisID: "y2" }) as never);
  }
  requestAnimationFrame(() => draw(canvas, stats.dates, datasets, { unit: "GWh", zero: true, digits: 1, ...(key === "hydro" ? { y2: { unit: "%", digits: 1 } } : {}) }));
}

function hubCard(host: HTMLElement, key: NodeKey, ctx: CardContext) {
  const { stats } = ctx;
  const title = key === "city" ? "Demand" : key === "grid" ? "National grid" : "Total energy";
  host.append(
    head(key === "city" ? "city" : key === "grid" ? "grid" : "bolt", accent(), title, `${monthLabel(stats.month)} · month to date`, ctx.onClose),
    key === "city"
      ? hero(fmt(stats.demand, 0), "GWh", "real demand this month", null, accent())
      : hero(fmt(stats.gen, 0), "GWh", "total energy produced", stats.renewableShare, accent()),
    tiles([
      key === "city"
        ? { label: "Total generation", value: fmt(stats.gen, 0), unit: "GWh", note: `${fmt(stats.gen / Math.max(1, stats.rows.length), 1)} GWh per day` }
        : { label: "Real demand", value: fmt(stats.demand, 0), unit: "GWh", note: `${fmt(stats.demand / Math.max(1, stats.rows.length), 1)} GWh per day` },
      { label: "Generation − demand", value: (stats.balance >= 0 ? "+" : "") + fmt(stats.balance, 0), unit: "GWh", note: "exports, losses and own use" },
      { label: "Spot price (avg)", value: fmt(stats.priceAvg, 0), unit: "COP/kWh", ...change(stats.priceAvg, stats.prevPriceAvg, stats.month) },
      { label: "Price range (hourly)", value: `${fmt(stats.priceLow?.value, 0)}–${fmt(stats.priceHigh?.value, 0)}`, unit: "COP/kWh",
        note: stats.priceHigh ? `high on ${shortDate(stats.priceHigh.date)}` : "" },
      { label: "Peak demand day", value: fmt(stats.peakDemand?.value, 1), unit: "GWh", note: stats.peakDemand ? shortDate(stats.peakDemand.date) : "" },
      { label: "Renewable share", value: fmt(stats.renewableShare, 1), unit: "%", note: "hydro, solar and wind" },
    ]),
  );
  const mix = section("Where the energy came from");
  const ul = el("ul", "mixlist");
  for (const info of SOURCES) {
    const s = stats.sources[info.key];
    const li = el("li");
    const b = el("button");
    const bar = el("i");
    bar.style.width = `${Math.max(1, s.share)}%`;
    bar.style.background = info.color;
    const track = el("span", "pbar");
    track.append(bar);
    b.append(badge(ICONS[info.key], info.color, 13), el("span", "pname", info.label), track,
      el("span", "pshare", fmt(s.share, s.share < 1 ? 2 : 1) + "%"));
    b.addEventListener("click", () => ctx.onPick(info.key));
    li.append(b);
    ul.append(li);
  }
  mix.append(ul);
  const sec = section("Daily generation vs demand");
  const { box, canvas } = chartBox();
  sec.append(box);
  host.append(mix, sec, footnote(stats));
  requestAnimationFrame(() => draw(canvas, stats.dates, [
    area("Generation", stats.genDaily, accent()),
    line("Demand", stats.rows.map((r) => r.demand_gwh), amber(), { borderDash: [5, 4] }),
  ], { unit: "GWh", digits: 1 }));
}

export function renderCard(host: HTMLElement, key: NodeKey, ctx: CardContext) {
  host.replaceChildren();
  if (key === "hub" || key === "grid" || key === "city") hubCard(host, key, ctx);
  else sourceCard(host, key, ctx);
  sweep();
}
