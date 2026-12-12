/** Dates in the business's time zone for dashboard tables. */
export function fmtDate(iso: string, withTime = false, timeZone = "Africa/Gaborone"): string {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone,
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(withTime && { hour: "2-digit", minute: "2-digit" }),
  });
}
