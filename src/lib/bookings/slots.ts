/**
 * Booking times: which start times are free for a service, from opening hours, each person's hours
 * and the bookings already made. Pure (no database), so it's easy to test. Times are worked out in
 * the business's time zone and returned as real instants (Date).
 */

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
/** One opening period per day; null or missing = closed. */
export type WeekHours = Partial<Record<Weekday, [string, string] | null>>;

export const DEFAULT_HOURS: WeekHours = {
  mon: ["08:00", "17:00"],
  tue: ["08:00", "17:00"],
  wed: ["08:00", "17:00"],
  thu: ["08:00", "17:00"],
  fri: ["08:00", "17:00"],
  sat: ["08:00", "13:00"],
  sun: null,
};

export interface SlotRules {
  hours: WeekHours;
  slotMinutes: number;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  timezone: string;
}

export interface BookableStaff {
  id: string;
  name: string;
  /** null = the business's opening hours */
  hours: WeekHours | null;
}

export interface Busy {
  staffId: string | null;
  start: Date;
  end: Date;
}

export interface Slot {
  start: Date;
  end: Date;
  /** Who it would be with; null when the business has nobody set to take bookings. */
  staffId: string | null;
}

const toMin = (hm: string) => {
  const [h, m] = hm.split(":").map(Number);
  return h * 60 + m;
};
const pad = (n: number) => String(n).padStart(2, "0");
const fromMin = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

/** The time zone's offset from UTC, in minutes, at that instant. */
function tzOffset(at: Date, timezone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** "2026-12-15" + "09:30" in the business's time zone → the instant. */
export function zonedTime(date: string, hm: string, timezone: string): Date {
  const [y, mo, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d) + toMin(hm) * 60000;
  let t = guess - tzOffset(new Date(guess), timezone) * 60000;
  t = guess - tzOffset(new Date(t), timezone) * 60000; // once more, for days when the offset changes
  return new Date(t);
}

/** The calendar date ("2026-12-15") of an instant in the business's time zone. */
export function localDate(at: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** "09:30" of an instant in the business's time zone. */
export function localTime(at: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).format(at);
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function weekdayOf(date: string): Weekday {
  const [y, m, d] = date.split("-").map(Number);
  return WEEKDAYS[(new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7];
}

/** "Tue 15 Dec" */
export function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

/** Cleans hours read from the database (bad entries count as closed). */
export function normaliseHours(raw: unknown): WeekHours {
  const out: WeekHours = {};
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  for (const d of WEEKDAYS) {
    const v = o[d];
    out[d] = Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "string" && /^\d{2}:\d{2}$/.test(x)) && toMin(v[0]) < toMin(v[1]) ? [v[0], v[1]] : null;
  }
  return out;
}

const DAY_NAMES: Record<string, Weekday> = {
  mon: "mon", monday: "mon", tue: "tue", tues: "tue", tuesday: "tue", wed: "wed", wednesday: "wed", thu: "thu", thur: "thu", thurs: "thu", thursday: "thu",
  fri: "fri", friday: "fri", sat: "sat", saturday: "sat", sun: "sun", sunday: "sun",
};

/**
 * Reads hours typed in settings, one line per day or range of days:
 *   Mon-Fri 08:00-17:00
 *   Sat 8:00-13:00
 *   Sun closed
 * Days not mentioned are closed.
 */
export function parseHoursText(text: string): { hours: WeekHours; errors: string[] } {
  const hours: WeekHours = Object.fromEntries(WEEKDAYS.map((d) => [d, null]));
  const errors: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim().toLowerCase();
    if (!line) continue;
    const m = /^([a-z]+)\s*(?:(?:-|–|to)\s*([a-z]+))?[\s:,]+(closed|(\d{1,2})[:.h]?(\d{2})?\s*(?:-|–|to)\s*(\d{1,2})[:.h]?(\d{2})?)$/.exec(line);
    const from = m && DAY_NAMES[m[1]];
    const to = m && (m[2] ? DAY_NAMES[m[2]] : from);
    if (!m || !from || !to) {
      errors.push(`“${raw.trim()}”: write it like “Mon-Fri 08:00-17:00” or “Sun closed”.`);
      continue;
    }
    let period: [string, string] | null = null;
    if (m[3] !== "closed") {
      const open = Number(m[4]) * 60 + Number(m[5] ?? 0);
      const close = Number(m[6]) * 60 + Number(m[7] ?? 0);
      if (open >= close || close > 24 * 60) {
        errors.push(`“${raw.trim()}”: the closing time must be after the opening time.`);
        continue;
      }
      period = [fromMin(open), fromMin(close)];
    }
    const i = WEEKDAYS.indexOf(from), j = WEEKDAYS.indexOf(to);
    for (let k = i; ; k = (k + 1) % 7) {
      hours[WEEKDAYS[k]] = period;
      if (k === j) break;
    }
  }
  return { hours, errors };
}

/** Hours as settings text, grouping days in a row with the same hours. */
export function formatHours(hours: WeekHours): string {
  const lines: string[] = [];
  const label = (d: Weekday) => d[0].toUpperCase() + d.slice(1);
  let i = 0;
  while (i < 7) {
    const h = hours[WEEKDAYS[i]] ?? null;
    let j = i;
    while (j + 1 < 7 && JSON.stringify(hours[WEEKDAYS[j + 1]] ?? null) === JSON.stringify(h)) j++;
    const days = i === j ? label(WEEKDAYS[i]) : `${label(WEEKDAYS[i])}-${label(WEEKDAYS[j])}`;
    lines.push(`${days} ${h ? `${h[0]}-${h[1]}` : "closed"}`);
    i = j + 1;
  }
  return lines.join("\n");
}

/** Free start times on one day for a service lasting `minutes`, with `onlyStaff` or anyone. */
export function freeSlots(rules: SlotRules, staff: BookableStaff[], busy: Busy[], minutes: number, date: string, now: Date, onlyStaff?: string | null): Slot[] {
  const people: (BookableStaff | null)[] = staff.length ? staff.filter((s) => !onlyStaff || s.id === onlyStaff) : [null];
  const earliest = now.getTime() + rules.minNoticeMinutes * 60000;
  const lastDay = addDays(localDate(now, rules.timezone), rules.maxDaysAhead);
  if (date > lastDay) return [];
  const day = weekdayOf(date);
  const step = Math.max(5, rules.slotMinutes);

  // Booked minutes that day per person, so "anyone" goes to whoever is least busy.
  const load = new Map<string | null, number>();
  for (const b of busy) if (localDate(b.start, rules.timezone) === date) load.set(b.staffId, (load.get(b.staffId) ?? 0) + (b.end.getTime() - b.start.getTime()));

  const byStart = new Map<number, Slot[]>();
  for (const p of people) {
    const h = (p?.hours ?? rules.hours)[day];
    if (!h) continue;
    const mine = busy.filter((b) => b.staffId === (p?.id ?? null));
    for (let m = toMin(h[0]); m + minutes <= toMin(h[1]); m += step) {
      const start = zonedTime(date, fromMin(m), rules.timezone);
      const end = new Date(start.getTime() + minutes * 60000);
      if (start.getTime() < earliest) continue;
      if (mine.some((b) => b.start < end && b.end > start)) continue;
      const list = byStart.get(start.getTime()) ?? [];
      list.push({ start, end, staffId: p?.id ?? null });
      byStart.set(start.getTime(), list);
    }
  }
  return [...byStart.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, options]) => options.sort((a, b) => (load.get(a.staffId) ?? 0) - (load.get(b.staffId) ?? 0))[0]);
}

/** The next days that have at least one free time (up to `limit`), with how many. */
export function daysWithSlots(rules: SlotRules, staff: BookableStaff[], busy: Busy[], minutes: number, now: Date, onlyStaff?: string | null, limit = 9): { date: string; count: number }[] {
  const out: { date: string; count: number }[] = [];
  const today = localDate(now, rules.timezone);
  for (let i = 0; i <= rules.maxDaysAhead && out.length < limit; i++) {
    const date = addDays(today, i);
    const count = freeSlots(rules, staff, busy, minutes, date, now, onlyStaff).length;
    if (count) out.push({ date, count });
  }
  return out;
}

/** Whether a time is one of the free slots (for checking a customer's choice again before booking). */
export function slotIsFree(rules: SlotRules, staff: BookableStaff[], busy: Busy[], minutes: number, start: Date, now: Date, onlyStaff?: string | null): Slot | null {
  const date = localDate(start, rules.timezone);
  return freeSlots(rules, staff, busy, minutes, date, now, onlyStaff).find((s) => s.start.getTime() === start.getTime()) ?? null;
}
