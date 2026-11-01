// Daily question budget: protects plan usage even if someone gets past sign-in.

import type { Mode } from "../shared/types.ts";

export const MODE_UNITS: Record<Mode, number> = { quick: 1, thorough: 3 };

export function parseMode(mode: unknown): Mode {
  return mode === "thorough" ? "thorough" : "quick";
}

/** Null if the question fits today's budget, else the message to show. */
export function budgetError(used: number, limit: number, mode: Mode): string | null {
  const cost = MODE_UNITS[mode];
  if (used + cost <= limit) return null;
  const left = Math.max(0, limit - used);
  return left === 0
    ? `Today's question budget (${limit} units) is used up. It resets at midnight Bogotá time.`
    : `A ${mode} question costs ${cost} units and only ${left} ${left === 1 ? "is" : "are"} left today.`;
}
