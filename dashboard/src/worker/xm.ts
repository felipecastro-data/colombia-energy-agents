/**
 * XM public API (Colombian wholesale energy market): fetch and aggregate to one row per
 * day. `aggregateDaily` is pure so it can be tested in Node and checked against the
 * Mac's DuckDB (scripts/xm-check.ts).
 */

import { DAILY_COLUMNS } from "../shared/types.ts";
import type { DailyRow, NumericColumn } from "../shared/types.ts";

export const XM_API = "https://servapibi.xm.com.co";

type Endpoint = "hourly" | "daily";

/** [metricId, entity, endpoint] */
export const XM_METRICS: ReadonlyArray<readonly [string, string, Endpoint]> = [
  ["PrecBolsNaci", "Sistema", "hourly"],      // spot price, COP/kWh
  ["DemaReal", "Sistema", "hourly"],          // real demand, kWh
  ["Gene", "Recurso", "hourly"],              // generation per plant, kWh
  ["PorcVoluUtilDiar", "Sistema", "daily"],   // reservoir level, fraction
  ["AporEner", "Sistema", "daily"],           // hydro inflows, kWh
  ["AporEnerMediHist", "Sistema", "daily"],   // historical-mean inflows, kWh
  ["factorEmisionCO2e", "Sistema", "hourly"], // grid emission factor, gCO2e/kWh
];

type Values = Record<string, unknown>;
export interface XmItem {
  Date: string;
  HourlyEntities?: { Values: Values }[];
  DailyEntities?: { Values?: Values; Value?: unknown }[];
}
export type XmItems = Record<string, XmItem[]>;
/** Plant code -> type (HIDRAULICA, TERMICA, SOLAR, EOLICA, COGENERADOR, ...). */
export type PlantTypes = Record<string, string>;
export interface Plant { type: string; name: string }
/** Plant code -> type and name. */
export type Plants = Record<string, Plant>;

const PLANT_TYPE_COLUMN: Record<string, NumericColumn> = {
  HIDRAULICA: "hydro_gwh",
  TERMICA: "thermal_gwh",
  SOLAR: "solar_gwh",
  EOLICA: "wind_gwh",
  COGENERADOR: "cogen_gwh",
};
const GEN_COLUMNS: NumericColumn[] = [...Object.values(PLANT_TYPE_COLUMN), "other_gwh"];

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Hourly values (Hour01..Hour24) of one HourlyEntities entry. */
function hourValues(values: Values): number[] {
  const out: number[] = [];
  for (let h = 1; h <= 24; h++) {
    const n = toNumber(values["Hour" + String(h).padStart(2, "0")]);
    if (n !== null) out.push(n);
  }
  return out;
}

const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const round = (x: number, digits: number) => Number(x.toFixed(digits));

/** Aggregate raw XM responses (metricId -> Items) into daily rows sorted by date. */
export function aggregateDaily(items: XmItems, plantTypes: PlantTypes): DailyRow[] {
  const days = new Map<string, Partial<DailyRow>>();
  const day = (d: string) => {
    let row = days.get(d);
    if (!row) days.set(d, (row = { date: d }));
    return row;
  };

  for (const item of items.PrecBolsNaci ?? []) {
    for (const ent of item.HourlyEntities ?? []) {
      const v = hourValues(ent.Values);
      if (!v.length) continue;
      const row = day(item.Date);
      row.price_avg = round(sum(v) / v.length, 2);
      row.price_min = round(Math.min(...v), 2);
      row.price_max = round(Math.max(...v), 2);
    }
  }
  for (const item of items.DemaReal ?? []) {
    for (const ent of item.HourlyEntities ?? []) {
      const v = hourValues(ent.Values);
      if (v.length) day(item.Date).demand_gwh = round(sum(v) / 1e6, 3);
    }
  }
  // XM can split one day's plants over several Items, so sum per date before rounding.
  const gen = new Map<string, Partial<Record<NumericColumn, number>>>();
  for (const item of items.Gene ?? []) {
    const gwh = gen.get(item.Date) ?? {};
    gen.set(item.Date, gwh);
    for (const ent of item.HourlyEntities ?? []) {
      const col = PLANT_TYPE_COLUMN[(plantTypes[String(ent.Values.code)] ?? "").toUpperCase()] ?? "other_gwh";
      gwh[col] = (gwh[col] ?? 0) + sum(hourValues(ent.Values)) / 1e6;
    }
  }
  for (const [date, gwh] of gen) {
    const row = day(date);
    for (const col of GEN_COLUMNS) row[col] = round(gwh[col] ?? 0, 3);
  }
  const daily = (metric: string, col: NumericColumn, scale: number, digits: number) => {
    for (const item of items[metric] ?? []) {
      for (const ent of item.DailyEntities ?? []) {
        const n = toNumber(ent.Values ? ent.Values.Value : ent.Value);
        if (n !== null) day(item.Date)[col] = round(n * scale, digits);
      }
    }
  };
  daily("PorcVoluUtilDiar", "reservoir_pct", 100, 2);
  daily("AporEner", "inflows_gwh", 1e-6, 3);
  daily("AporEnerMediHist", "inflows_mean_gwh", 1e-6, 3);
  for (const item of items.factorEmisionCO2e ?? []) {
    for (const ent of item.HourlyEntities ?? []) {
      const v = hourValues(ent.Values);
      if (v.length) day(item.Date).co2_g_kwh = round(sum(v) / v.length, 1);
    }
  }

  return [...days.keys()].sort().map((d) => emptyRow(d, days.get(d)));
}

/** A full row for `date`, with null for every column not in `partial`. */
export function emptyRow(date: string, partial: Partial<DailyRow> = {}): DailyRow {
  const row = { date } as DailyRow;
  for (const c of DAILY_COLUMNS) if (c !== "date") row[c] = partial[c] ?? null;
  return row;
}

/** kWh generated per plant on `date`, from the Gene items (rounded to whole kWh). */
export function plantGeneration(items: XmItems, date: string): Record<string, number> {
  const kwh: Record<string, number> = {};
  for (const item of items.Gene ?? []) {
    if (item.Date !== date) continue;
    for (const ent of item.HourlyEntities ?? []) {
      const code = String(ent.Values.code ?? "");
      if (code) kwh[code] = (kwh[code] ?? 0) + sum(hourValues(ent.Values));
    }
  }
  for (const code of Object.keys(kwh)) kwh[code] = Math.round(kwh[code] ?? 0);
  return kwh;
}

/**
 * Plants from XM's ListadoRecursos response. Types are upper-cased: XM lists some
 * solar plants as "Solar".
 */
export function parsePlants(data: { Items?: { ListEntities?: { Values: Values }[] }[] }): Plants {
  const plants: Plants = {};
  for (const item of data.Items ?? []) {
    const v = item.ListEntities?.[0]?.Values;
    if (v && v.Code) {
      plants[String(v.Code)] = { type: String(v.Type ?? "").toUpperCase(), name: String(v.Name ?? v.Code).trim() };
    }
  }
  return plants;
}

// ---- fetching -------------------------------------------------------------------

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Waits before each retry. XM's DNS records live 10 s, and Cloudflare's lookups of them
 * fail now and then for ~15 s at a time (HTTP 530, "error code: 1016"), so back off past
 * that. Waiting costs no CPU time, and a cron run may take minutes.
 */
export const RETRY_WAITS_MS = [5_000, 20_000, 45_000, 90_000];

export async function xmPost<T>(
  path: string,
  body: unknown,
  fetchFn: Fetch = fetch,
  waitsMs: readonly number[] = RETRY_WAITS_MS,
): Promise<T> {
  let last = "";
  for (let attempt = 0; attempt <= waitsMs.length; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, waitsMs[attempt - 1]));
    const res = await fetchFn(`${XM_API}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return (await res.json()) as T;
    // Keep a little of the body: Cloudflare's 5xx pages name the cause (e.g. "error code: 1016").
    last = `HTTP ${res.status}: ${(await res.text()).replace(/\s+/g, " ").slice(0, 120)}`;
  }
  throw new Error(`XM ${path} failed (${last}) for ${JSON.stringify(body)}`);
}

/** Every metric for one day, as raw Items, one request at a time to go easy on XM. */
export async function fetchDay(date: string, fetchFn: Fetch = fetch): Promise<XmItems> {
  const items: XmItems = {};
  for (const [metric, entity, endpoint] of XM_METRICS) {
    const data = await xmPost<{ Items?: XmItem[] }>(
      endpoint,
      { MetricId: metric, StartDate: date, EndDate: date, Entity: entity },
      fetchFn,
    );
    items[metric] = data.Items ?? [];
  }
  return items;
}

export async function fetchPlants(fetchFn: Fetch = fetch): Promise<Plants> {
  return parsePlants(await xmPost("lists", { MetricId: "ListadoRecursos" }, fetchFn));
}
