// Dates in the user's time zone. The next-run calculation joins this file
// in phase 4.

/** The calendar date ("YYYY-MM-DD") at `at` in an IANA time zone. */
export function localDate(timeZone: string, at: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}
