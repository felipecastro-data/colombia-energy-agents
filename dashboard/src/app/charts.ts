// Chart.js charts for the global panels and the facility cards, styled like the rest of
// the dashboard: glowing accent series, faint grids, compact ticks. Colors come from the
// CSS theme variables when a chart is drawn, so redrawing picks up a theme change.

import Chart from "chart.js/auto";
import type { ChartConfiguration, ChartDataset, ChartOptions, Plugin, ScriptableContext, TooltipItem } from "chart.js";
import { fmt, shortDate, tickDigits } from "./format";

const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
/** The theme's accent and amber, as 6-digit hex (gradients append an alpha byte). */
export const accent = () => css("--teal");
export const amber = () => css("--amber");
const charts = new Map<HTMLCanvasElement, Chart>();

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
    ctx.strokeStyle = css("--chart-cross");
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.restore();
  },
};

// Soft glow under every line and bar.
const glow: Plugin = {
  id: "glow",
  beforeDatasetsDraw(chart) {
    chart.ctx.save();
    chart.ctx.shadowColor = accent() + "73";
    chart.ctx.shadowBlur = 10;
  },
  afterDatasetsDraw(chart) {
    chart.ctx.restore();
  },
};

type Kind = "line" | "bar";
export type Data = (number | null)[];

interface Opts {
  unit: string;
  digits?: number;
  zero?: boolean;
  stacked?: boolean;
  y2?: { unit: string; digits?: number };
  afterBody?: (index: number) => string;
}

function options<T extends Kind>(dates: string[], o: Opts): ChartOptions<T> {
  const tick = { color: css("--muted"), font: { size: 10 } };
  const unitOf = (axis: string | undefined) => (axis === "y2" ? o.y2!.unit : o.unit);
  const options: ChartOptions<"line"> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 500 },
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: css("--tooltip"), borderColor: accent() + "59", borderWidth: 1,
        titleColor: css("--text"), bodyColor: css("--text-2"), padding: 9, boxPadding: 4, usePointStyle: true,
        callbacks: {
          title: (items) => (items[0] ? shortDate(dates[items[0].dataIndex] ?? "") : ""),
          label: (c: TooltipItem<"line">) => {
            const axis = (c.dataset as { yAxisID?: string }).yAxisID;
            const digits = axis === "y2" ? (o.y2?.digits ?? 1) : (o.digits ?? 1);
            return ` ${c.dataset.label}: ${fmt(c.parsed.y, digits)} ${unitOf(axis)}`;
          },
          afterBody: (items) => (o.afterBody && items[0] ? o.afterBody(items[0].dataIndex) : ""),
        },
      },
    },
    scales: {
      x: {
        stacked: !!o.stacked, grid: { display: false }, border: { color: css("--chart-axis") },
        ticks: { ...tick, maxRotation: 0, autoSkipPadding: 14, callback: (_v, i) => String(Number((dates[i] ?? "").slice(8))) },
      },
      y: {
        stacked: !!o.stacked, beginAtZero: !!o.zero, grid: { color: css("--chart-grid") }, border: { display: false },
        ticks: { ...tick, maxTicksLimit: 5, callback: (v, _i, ticks) => fmt(Number(v), tickDigits(ticks.map((t) => t.value))) },
      },
      ...(o.y2
        ? { y2: { position: "right" as const, grid: { display: false }, border: { display: false },
              ticks: { ...tick, maxTicksLimit: 5, callback: (v: string | number) => fmt(Number(v), o.y2!.digits ?? 0) } } }
        : {}),
    },
  };
  return options as unknown as ChartOptions<T>;
}

/** Vertical gradient fill from `color` to transparent. */
function fade(color: string, alpha = 0.35) {
  return (ctx: ScriptableContext<"line">) => {
    const { chart } = ctx;
    const area = chart.chartArea;
    if (!area) return color + "00";
    const g = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
    g.addColorStop(0, color + Math.round(alpha * 255).toString(16).padStart(2, "0"));
    g.addColorStop(1, color + "00");
    return g;
  };
}

export function line(label: string, data: Data, color: string, extra: Partial<ChartDataset<"line", Data>> = {}): ChartDataset<"line", Data> {
  return {
    type: "line", label, data, borderColor: color, backgroundColor: color, borderWidth: 2,
    pointRadius: 0, pointHoverRadius: 4, pointHoverBorderWidth: 2, pointHoverBorderColor: "#111",
    tension: 0.35, spanGaps: true, ...extra,
  };
}

export function area(label: string, data: Data, color: string, extra: Partial<ChartDataset<"line", Data>> = {}) {
  return line(label, data, color, { fill: "origin", backgroundColor: fade(color) as unknown as string, ...extra });
}

export function bars(label: string, data: Data, color: string, extra: Partial<ChartDataset<"bar", Data>> = {}): ChartDataset<"bar", Data> {
  return {
    type: "bar", label, data, borderRadius: 3, barPercentage: 0.55, categoryPercentage: 0.9,
    backgroundColor: ((ctx: ScriptableContext<"bar">) => {
      const area = ctx.chart.chartArea;
      if (!area) return color;
      const g = ctx.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
      g.addColorStop(0, color);
      g.addColorStop(1, color + "22");
      return g;
    }) as unknown as string,
    ...extra,
  };
}

export function draw(canvas: HTMLCanvasElement, dates: string[], datasets: ChartDataset<Kind, Data>[], o: Opts) {
  charts.get(canvas)?.destroy();
  const config = {
    type: "line",
    data: { labels: dates, datasets },
    options: options<"line">(dates, o),
    plugins: [crosshair, glow],
  } as unknown as ChartConfiguration<"line", Data, string>;
  charts.set(canvas, new Chart(canvas, config) as unknown as Chart);
}

/** Destroy charts whose canvases left the page (closed cards). */
export function sweep() {
  for (const [canvas, chart] of charts) {
    if (!canvas.isConnected) {
      chart.destroy();
      charts.delete(canvas);
    }
  }
}
