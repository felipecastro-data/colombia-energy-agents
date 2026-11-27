// Market-wide panels around the 3D world: KPI row, highlight strip, side panels and the
// bottom row of charts. Figures that belong to one plant type stay in that type's card.

import type { MonthPlants } from "../shared/types";
import { area, bars, draw, line, accent, amber } from "./charts";
import { $, badge, el, valueWithUnit } from "./dom";
import { fmt, shortDate } from "./format";
import { pctChange, prevMonth, SOURCES } from "./metrics";
import type { MonthStats } from "./metrics";
import type { NodeKey } from "./world/world";

const short = (m: string) => new Date(m + "-15T12:00:00").toLocaleDateString("en-US", { month: "short" });

interface Kpi {
  icon: string;
  label: string;
  value: string;
  unit: string;
  key: NodeKey;
}

function kpis(s: MonthStats): Kpi[] {
  return [
    { icon: "bolt", label: "Total generation", value: fmt(s.gen, 0), unit: "GWh", key: "hub" },
    { icon: "plug", label: "Real demand", value: fmt(s.demand, 0), unit: "GWh", key: "city" },
    { icon: "coins", label: "Avg spot price", value: fmt(s.priceAvg, 0), unit: "COP/kWh", key: "hub" },
    { icon: "leaf", label: "Renewable share", value: fmt(s.renewableShare, 1), unit: "%", key: "hub" },
    { icon: "cloud", label: "Grid CO₂ factor", value: fmt(s.co2Factor, 0), unit: "g/kWh", key: "hub" },
  ];
}

function renderKpis(s: MonthStats, onPick: (k: NodeKey) => void) {
  const list = kpis(s);
  $("#kpis").replaceChildren(...list.map((k) => {
    const b = el("button", "kpi");
    const text = el("span", "kt");
    text.append(el("span", "lbl", k.label), valueWithUnit(k.value, k.unit));
    b.append(badge(k.icon, "", 15), text);
    b.addEventListener("click", () => onPick(k.key));
    return b;
  }));
  // Phone tiles (image 5 style): the first four, with a sparkline-free trend note.
  const notes = [
    `${fmt(s.gen / Math.max(1, s.rows.length), 1)} GWh/day`,
    `${s.balance >= 0 ? "+" : ""}${fmt(s.balance, 0)} GWh vs generation`,
    trend(pctChange(s.priceAvg, s.prevPriceAvg), s.month),
    `CO₂ ${fmt(s.co2Factor, 0)} g/kWh`,
  ];
  $("#mkpis").replaceChildren(...list.slice(0, 4).map((k, i) => {
    const b = el("button", "mtile");
    b.append(el("span", "lbl", k.label), valueWithUnit(k.value, k.unit), el("span", "note", notes[i] ?? ""));
    b.addEventListener("click", () => onPick(k.key));
    return b;
  }));
}

function trend(c: number | null, month: string) {
  return c === null ? "" : `${c >= 0 ? "▲" : "▼"} ${fmt(Math.abs(c), 1)}% vs ${short(prevMonth(month))}`;
}

function renderStrip(s: MonthStats) {
  const genPeak = s.genDaily.reduce<{ i: number; v: number }>((best, v, i) => (v !== null && v > best.v ? { i, v } : best), { i: -1, v: -1 });
  const priceDays = s.rows.filter((r) => r.price_avg !== null);
  const cheap = priceDays.reduce<(typeof priceDays)[number] | null>((a, r) => (!a || r.price_avg! < a.price_avg! ? r : a), null);
  const dear = priceDays.reduce<(typeof priceDays)[number] | null>((a, r) => (!a || r.price_avg! > a.price_avg! ? r : a), null);
  const cards: [string, string, string, string][] = [
    ["Peak demand day", s.peakDemand ? shortDate(s.peakDemand.date) : "–", fmt(s.peakDemand?.value, 1), "GWh"],
    ["Top generation day", genPeak.i >= 0 ? shortDate(s.dates[genPeak.i]!) : "–", fmt(genPeak.v >= 0 ? genPeak.v : null, 1), "GWh"],
    ["Cheapest day", cheap ? shortDate(cheap.date) : "–", fmt(cheap?.price_avg, 0), "COP/kWh"],
    ["Most expensive day", dear ? shortDate(dear.date) : "–", fmt(dear?.price_avg, 0), "COP/kWh"],
  ];
  $("#strip").replaceChildren(...cards.map(([title, date, value, unit]) => {
    const c = el("div", "scard");
    const h = el("div", "sh");
    h.append(el("span", "", title), el("span", "date", date));
    c.append(h, valueWithUnit(value, unit));
    return c;
  }));
}

function renderMix(s: MonthStats, onPick: (k: NodeKey) => void) {
  const ranked = SOURCES.map((info) => s.sources[info.key]).sort((a, b) => b.gwh - a.gwh);
  const max = ranked[0]?.gwh || 1;
  $("#mixlist").replaceChildren(...ranked.map((src, i) => {
    const li = el("li");
    const b = el("button", "rank-row");
    const n = el("span", "hex", String(i + 1));
    n.style.setProperty("--c", src.info.color);
    const top = el("span", "rr-top");
    top.append(n, el("span", "rr-name", src.info.label), valueWithUnit(fmt(src.gwh, src.gwh < 100 ? 1 : 0), "GWh", "rr-val"));
    const bar = el("span", "striped");
    const fill = el("i");
    fill.style.width = `${Math.max(1.5, (src.gwh / max) * 100)}%`;
    fill.style.setProperty("--c", src.info.color);
    bar.append(fill);
    const share = el("span", "rr-share", fmt(src.share, src.share < 1 ? 2 : 1) + "%");
    b.append(top, bar, share);
    b.addEventListener("click", () => onPick(src.info.key));
    li.append(b);
    return li;
  }));
}

function renderPrice(s: MonthStats) {
  const c = pctChange(s.priceAvg, s.prevPriceAvg);
  const items: [string, string, string, string][] = [
    ["coins", "Average", fmt(s.priceAvg, 0), "of daily averages"],
    ["peak", "vs " + short(prevMonth(s.month)), c === null ? "–" : `${c >= 0 ? "+" : "−"}${fmt(Math.abs(c), 1)}%`, `${fmt(s.prevPriceAvg, 0)} last month`],
    ["down", "Lowest hour", fmt(s.priceLow?.value, 0), s.priceLow ? shortDate(s.priceLow.date) : ""],
    ["up", "Highest hour", fmt(s.priceHigh?.value, 0), s.priceHigh ? shortDate(s.priceHigh.date) : ""],
  ];
  $("#pricestats").replaceChildren(...items.map(([ic, label, value, note]) => {
    const d = el("div", "istat");
    const t = el("div");
    t.append(el("span", "lbl", label), el("span", "val", value), el("span", "note", note));
    d.append(badge(ic, "", 15), t);
    return d;
  }));
}

function renderGrid(s: MonthStats, plants: MonthPlants | null) {
  const fossil = s.gen ? ((s.sources.thermal.gwh + s.sources.cogen.gwh) / s.gen) * 100 : null;
  const generating = plants ? Object.values(plants.types).reduce((a, t) => a + t.plants, 0) : null;
  const rows: [string, string, number | null][] = [
    ["Renewable share", fmt(s.renewableShare, 1) + "%", s.renewableShare],
    ["Fossil share", fmt(fossil, 1) + "%", fossil],
    ["Grid CO₂ factor", fmt(s.co2Factor, 0) + " g/kWh", s.co2Factor === null ? null : Math.min(100, (s.co2Factor / 400) * 100)],
    ["Estimated CO₂", s.co2Tonnes === null ? "–" : fmt(s.co2Tonnes / 1000, 0) + " kt", null],
    ["Generation − demand", (s.balance >= 0 ? "+" : "") + fmt(s.balance, 0) + " GWh", null],
    ["Plants generating", generating === null ? "–" : fmt(generating), null],
  ];
  $("#gridrows").replaceChildren(...rows.map(([label, value, pct]) => {
    const tr = el("tr");
    const bar = el("td", "bar");
    if (pct !== null) {
      const track = el("span", "track");
      const fill = el("i");
      fill.style.width = `${Math.max(1, pct)}%`;
      track.append(fill);
      bar.append(track);
    }
    tr.append(el("td", "", label), bar, el("td", "num", value));
    return tr;
  }));
}

function renderCharts(s: MonthStats) {
  const dates = s.dates;
  draw($<HTMLCanvasElement>("#c-demand"), dates, [
    area("Generation", s.genDaily, accent()),
    area("Demand", s.rows.map((r) => r.demand_gwh), amber(), { borderDash: [5, 4], fill: false }),
  ], { unit: "GWh", digits: 1 });
  draw($<HTMLCanvasElement>("#c-mix"), dates, SOURCES.map((info) => line(info.label, s.sources[info.key].daily, info.color)), { unit: "GWh", digits: 1, zero: true });
  draw($<HTMLCanvasElement>("#c-price"), dates, [bars("Spot price", s.rows.map((r) => r.price_avg), accent())], {
    unit: "COP/kWh", digits: 0, zero: true,
    afterBody: (i) => {
      const r = s.rows[i];
      return r && r.price_min !== null ? ` Hourly range: ${fmt(r.price_min)}–${fmt(r.price_max)}` : "";
    },
  });
  draw($<HTMLCanvasElement>("#c-co2"), dates, [area("Grid CO₂ factor", s.rows.map((r) => r.co2_g_kwh), "#8fb7c9")], { unit: "g/kWh", digits: 0 });
  $("#mix-legend").replaceChildren(...SOURCES.map((info) => {
    const sp = el("span");
    const dot = el("i");
    dot.style.background = info.color;
    sp.append(dot, document.createTextNode(info.label));
    return sp;
  }));
}

export function renderPanels(s: MonthStats, plants: MonthPlants | null, onPick: (k: NodeKey) => void) {
  renderKpis(s, onPick);
  renderStrip(s);
  renderMix(s, onPick);
  renderPrice(s);
  renderGrid(s, plants);
  renderCharts(s);
}
