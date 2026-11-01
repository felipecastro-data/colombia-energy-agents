// Today's date in Bogotá (UTC-5 all year), as yyyy-mm-dd.
export function bogotaToday(now = new Date()): string {
  return new Date(now.getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10);
}
