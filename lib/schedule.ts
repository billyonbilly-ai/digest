// Dates and times in the user's time zone, from IANA zone names.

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

/** Offset of the zone from UTC at an instant, in milliseconds. */
function offsetMs(timeZone: string, at: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(at / 1000) * 1000;
}

/**
 * The instant when the wall clock in `timeZone` shows `date` at `time`.
 * In a daylight-saving gap (the time doesn't exist) it returns the moment
 * just after the gap; when the time happens twice, the first one.
 */
export function zonedTimeToUtc(date: string, time: string, timeZone: string): Date {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const [h, mi] = time.split(":").map(Number) as [number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  // Try the offsets in force around that wall time; keep those that land on it.
  const candidates = [offsetMs(timeZone, wall - 86_400_000), offsetMs(timeZone, wall), offsetMs(timeZone, wall + 86_400_000)]
    .map((off) => wall - off)
    .filter((t, i, all) => all.indexOf(t) === i)
    .sort((a, b) => a - b);
  const exact = candidates.find((t) => t + offsetMs(timeZone, t) === wall);
  if (exact !== undefined) return new Date(exact);
  // In a gap (spring forward): the later candidate is the moment just after
  // it, e.g. 02:30 on the night clocks jump from 02:00 to 03:00 gives 03:30.
  return new Date(Math.max(...candidates));
}

/** Adds days to a "YYYY-MM-DD" date. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The next time, strictly after `after`, that the local clock reads `time`. */
export function nextRunAt(timeZone: string, time: string, after: Date = new Date()): Date {
  const today = localDate(timeZone, after);
  for (let i = 0; i < 3; i++) {
    const t = zonedTimeToUtc(addDays(today, i), time, timeZone);
    if (t.getTime() > after.getTime()) return t;
  }
  throw new Error(`Couldn't find the next ${time} in ${timeZone}.`);
}

/** True if `timeZone` is a zone this runtime knows. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** "HH:MM" in 24-hour time. */
export function isValidTime(time: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}
