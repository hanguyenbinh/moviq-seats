type Part = 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second';

/** The wall-clock fields of `at` in `tz`. */
function wall(at: Date, tz: string): Record<Part, number> {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const out = Object.fromEntries(fmt.formatToParts(at).map((p) => [p.type, Number(p.value)]));
  return out as Record<Part, number>;
}

/** Zone offset at `at`, in ms (wall clock minus UTC). */
function offsetMs(at: Date, tz: string): number {
  const w = wall(at, tz);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant of 00:00 on the wall-clock date `y-m-d` in `tz`; `d` may overflow the month. */
function localMidnight(y: number, m: number, d: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d);
  // The offset is read twice: once at the guess, once at the corrected instant (a DST change between the two).
  const first = guess - offsetMs(new Date(guess), tz);
  return new Date(guess - offsetMs(new Date(first), tz));
}

/** `[from, to)` of the calendar day of `now` in the IANA zone `tz` (dashboard "today", R§13). */
export function dayBounds(now: Date, tz: string): { from: Date; to: Date } {
  const w = wall(now, tz);
  return { from: localMidnight(w.year, w.month, w.day, tz), to: localMidnight(w.year, w.month, w.day + 1, tz) };
}

/** True when `tz` is an IANA zone name the runtime knows. */
export function isTimeZone(tz: string): boolean {
  if (tz === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
