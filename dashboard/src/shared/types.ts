// Shapes shared by the Worker API and the page.

export const DAILY_COLUMNS = [
  "date", "price_avg", "price_min", "price_max", "demand_gwh",
  "hydro_gwh", "thermal_gwh", "solar_gwh", "wind_gwh", "cogen_gwh", "other_gwh",
  "reservoir_pct", "inflows_gwh", "inflows_mean_gwh", "co2_g_kwh",
] as const;

export type DailyColumn = (typeof DAILY_COLUMNS)[number];
export type NumericColumn = Exclude<DailyColumn, "date">;
export type DailyRow = { date: string } & { [K in NumericColumn]: number | null };

export type Mode = "quick" | "thorough";
export type QuestionStatus = "queued" | "running" | "done" | "failed";

export interface Question {
  id: string;
  asked_at: string;
  question: string;
  mode: Mode;
  status: QuestionStatus;
  answered_at: string | null;
  answer: string | null;
  report_name: string | null;
  cost_usd: number | null;
  duration_s: number | null;
  error: string | null;
}

export interface MacStatus {
  paired: boolean;
  last_seen: string | null;
}

export interface Budget {
  limit: number;
  used: number;
  /** Units each mode costs. */
  cost: Record<Mode, number>;
}

export interface QuestionsResponse {
  questions: Question[];
  mac: MacStatus;
  budget: Budget;
}

export interface DashboardResponse extends QuestionsResponse {
  daily: DailyRow[];
  last_refresh: string | null;
}

export interface Report {
  name: string;
  updated_at: string;
  markdown: string;
}
