// Dates as yyyy-mm-dd strings in Bogotá time (UTC-5 all year, no daylight saving).

const BOGOTA_OFFSET_MS = -5 * 3600 * 1000;

export function bogotaDate(now: Date): string {
  return new Date(now.getTime() + BOGOTA_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(date + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
}
