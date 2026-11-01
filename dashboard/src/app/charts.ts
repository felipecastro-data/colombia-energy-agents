// The four market charts (Chart.js), ported from the Apps Script dashboard.

import Chart from "chart.js/auto";
import type { ChartConfiguration, ChartDataset, ChartOptions, Plugin, TooltipItem } from "chart.js";
import type { DailyRow, NumericColumn } from "../shared/types";
import { fmt, shortDate, tickDigits } from "./format";

const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const charts = new Map<string, Chart>();

// Vertical crosshair at the hovered day.
const crosshair: Plugin = {
  id: "crosshair",
  afterDatasetsDraw(chart) {
    const active = chart.tooltip?.getActiveElements();
    if (!active?.length) return;
    const x = active[0]!.element.x;
    const { top, bottom } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.strokeStyle = css("--text-2");
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.restore();
  },
};

type Kind = "line" | "bar";
type Data = (number | null)[];

interface Opts<T extends Kind> {
  digits?: number;
  stacked?: boolean;
  zero?: boolean;
  afterBody?: (items: TooltipItem<T>[]) => string;
}

function baseOptions<T extends Kind>(unit: string, opts: Opts<T> = {}): ChartOptions<T> {
  const options: ChartOptions<"line"> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: css("--surface-2"), borderColor: css("--border"), borderWidth: 1,
        titleColor: css("--text"), bodyColor: css("--text"), padding: 8, boxPadding: 4,
        filter: (item) => item.dataset.label !== "_band",
        callbacks: {
          label: (c) => ` ${c.dataset.label}: ${fmt(c.parsed.y, opts.digits ?? 1)} ${unit}`,
        },
      },
    },
    scales: {
      x: { stacked: !!opts.stacked, grid: { display: false }, border: { color: css("--border") },
           ticks: { color: css("--muted"), maxRotation: 0, autoSkipPadding: 16 } },
      y: { stacked: !!opts.stacked, beginAtZero: !!opts.zero, grid: { color: css("--border") }, border: { display: false },
           ticks: { color: css("--muted"), callback: (v, _i, ticks) => fmt(Number(v), tickDigits(ticks.map((t) => t.value))) } },
    },
  };
  if (opts.afterBody) {
    options.plugins!.tooltip!.callbacks!.afterBody = opts.afterBody as unknown as (items: TooltipItem<"line">[]) => string;
  }
  // The options above are valid for both line and bar charts.
  return options as unknown as ChartOptions<T>;
}

function line(label: string, data: Data, color: string, extra: Partial<ChartDataset<"line", Data>> = {}): ChartDataset<"line", Data> {
  return {
    type: "line", label, data, borderColor: color, backgroundColor: color, borderWidth: 2,
    pointRadius: 0, pointHoverRadius: 4, pointHoverBorderWidth: 2, pointHoverBorderColor: css("--surface"),
    tension: 0.25, spanGaps: true, ...extra,
  };
}

function bar(label: string, data: Data, color: string): ChartDataset<"bar", Data> {
  return {
    type: "bar", label, data, backgroundColor: color, borderColor: css("--surface"),
    borderWidth: { top: 2 }, borderSkipped: "start", borderRadius: 2, barPercentage: 1, categoryPercentage: 0.8,
  };
}

function draw<T extends Kind>(id: string, config: ChartConfiguration<T, Data, string>) {
  charts.get(id)?.destroy();
  const canvas = document.getElementById("c-" + id) as HTMLCanvasElement;
  charts.set(id, new Chart(canvas, { ...config, plugins: [crosshair as Plugin<T>] }) as unknown as Chart);
}

export function renderCharts(rows: DailyRow[]) {
  const labels = rows.map((r) => shortDate(r.date));
  const col = (k: NumericColumn) => rows.map((r) => r[k]);
  const s1 = css("--series-1");

  draw("price", {
    type: "line",
    data: {
      labels,
      datasets: [
        line("_band", col("price_max"), "transparent", { pointHoverRadius: 0, fill: "+1", backgroundColor: s1 + "33" }),
        line("_band", col("price_min"), "transparent", { pointHoverRadius: 0 }),
        line("Average", col("price_avg"), s1),
      ],
    },
    options: baseOptions<"line">("COP/kWh", {
      digits: 0,
      afterBody: (items) => {
        const r = rows[items[0]?.dataIndex ?? -1];
        return !r || r.price_min === null ? "" : ` Range: ${fmt(r.price_min)}–${fmt(r.price_max)} COP/kWh`;
      },
    }),
  });

  const other = rows.map((r) => (r.wind_gwh ?? 0) + (r.cogen_gwh ?? 0) + (r.other_gwh ?? 0));
  draw("mix", {
    type: "bar",
    data: {
      labels,
      datasets: [
        bar("Hydro", col("hydro_gwh"), css("--series-1")),
        bar("Thermal", col("thermal_gwh"), css("--series-2")),
        bar("Solar", col("solar_gwh"), css("--series-3")),
        bar("Other", other, css("--series-4")),
      ],
    },
    options: baseOptions("GWh", { stacked: true, zero: true }),
  });

  draw("reservoir", {
    type: "line",
    data: { labels, datasets: [line("Reservoir level", col("reservoir_pct"), s1)] },
    options: baseOptions("%"),
  });

  draw("inflows", {
    type: "line",
    data: {
      labels,
      datasets: [
        line("Inflows", col("inflows_gwh"), s1),
        line("Historical mean", col("inflows_mean_gwh"), css("--reference"), { borderDash: [6, 4], pointHoverRadius: 0 }),
      ],
    },
    options: baseOptions("GWh", { zero: true }),
  });
}
