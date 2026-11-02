// Calls to the Worker API. When the Cloudflare Access session expires, Access answers
// API calls with a redirect to its login page, which fetch can't follow; reloading the
// page sends the browser through the login instead.

import type { DashboardResponse, Mode, MonthPlants, Question, QuestionsResponse, Report } from "../shared/types";

const RELOAD_KEY = "access-reload-at";

function signInAgain(): never {
  let last = 0;
  try {
    last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // storage unavailable: still reload
  }
  if (Date.now() - last > 30_000) location.reload(); // avoid a reload loop
  throw new Error("Your sign-in expired. Reload the page to sign in again.");
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, redirect: "manual", credentials: "same-origin" });
  if (res.type === "opaqueredirect" || res.status === 401) signInAgain();
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data;
}

export const getDashboard = () => call<DashboardResponse>("/api/dashboard");
export const getQuestions = () => call<QuestionsResponse>("/api/questions");
export const getMonth = (month: string, through: string | null) =>
  call<MonthPlants>("/api/month/" + encodeURIComponent(month) + (through ? "?through=" + encodeURIComponent(through) : ""));
export const getReport = (name: string) => call<Report>("/api/reports/" + encodeURIComponent(name));
export const ask = (question: string, mode: Mode) =>
  call<Question>("/api/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, mode }),
  });
