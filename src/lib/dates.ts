/**
 * Date helpers. FinanceOS stores accounting dates as "YYYY-MM-DD" strings and works in
 * calendar dates only (no timezones) so that period boundaries are deterministic.
 * The Indian financial year runs 1 April – 31 March by default; it is configurable
 * per business via businesses.financial_year_start_month.
 */
export type ISODate = string;

export interface Period {
  from: ISODate;
  to: ISODate;
  label: string;
  key: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function toISODate(d: Date): ISODate {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Today's date in India (IST), as a calendar date. */
export function todayISO(now: Date = new Date()): ISODate {
  const ist = new Date(now.getTime() + (330 + now.getTimezoneOffset()) * 60_000);
  return toISODate(ist);
}

export function parseISODate(s: ISODate): { y: number; m: number; d: number } {
  const [y, m, d] = s.split("-").map(Number);
  return { y, m, d };
}

export function makeDate(y: number, m: number, d: number): ISODate {
  // Normalise overflow (e.g. month 13) through Date in UTC to avoid DST/timezone drift.
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function lastDayOfMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function addDays(date: ISODate, days: number): ISODate {
  const { y, m, d } = parseISODate(date);
  return makeDate(y, m, d + days);
}

export function addMonths(date: ISODate, months: number): ISODate {
  const { y, m, d } = parseISODate(date);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const ty = target.getUTCFullYear();
  const tm = target.getUTCMonth() + 1;
  return makeDate(ty, tm, Math.min(d, lastDayOfMonth(ty, tm)));
}

export function diffDays(a: ISODate, b: ISODate): number {
  const pa = parseISODate(a);
  const pb = parseISODate(b);
  return Math.round((Date.UTC(pa.y, pa.m - 1, pa.d) - Date.UTC(pb.y, pb.m - 1, pb.d)) / 86_400_000);
}

export function startOfMonth(date: ISODate): ISODate {
  const { y, m } = parseISODate(date);
  return makeDate(y, m, 1);
}

export function endOfMonth(date: ISODate): ISODate {
  const { y, m } = parseISODate(date);
  return makeDate(y, m, lastDayOfMonth(y, m));
}

export function monthKey(date: ISODate): string {
  return date.slice(0, 7);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function monthLabel(key: string, long = false): string {
  const [y, m] = key.split("-").map(Number);
  return `${(long ? MONTHS_LONG : MONTHS)[m - 1]} ${long ? y : String(y).slice(2)}`;
}

export function formatDate(date: ISODate | null | undefined): string {
  if (!date) return "—";
  const { y, m, d } = parseISODate(date.slice(0, 10));
  return `${pad(d)} ${MONTHS[m - 1]} ${y}`;
}

export function formatDateTime(ts: string | null | undefined): string {
  if (!ts) return "—";
  const dt = new Date(ts);
  return dt.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });
}

/** Financial year containing `date`, e.g. FY 2026-27 = 2026-04-01..2027-03-31 when startMonth = 4. */
export function financialYear(date: ISODate, startMonth = 4): Period {
  const { y, m } = parseISODate(date);
  const startYear = m >= startMonth ? y : y - 1;
  const from = makeDate(startYear, startMonth, 1);
  const to = addDays(makeDate(startYear + 1, startMonth, 1), -1);
  const label =
    startMonth === 1 ? `FY ${startYear}` : `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
  return { from, to, label, key: `fy-${startYear}` };
}

export type PeriodPreset = "this_month" | "last_month" | "last_3_months" | "this_fy" | "last_fy" | "custom";

export const PERIOD_PRESETS: { value: PeriodPreset; label: string }[] = [
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "last_3_months", label: "Last 3 months" },
  { value: "this_fy", label: "This financial year" },
  { value: "last_fy", label: "Last financial year" },
  { value: "custom", label: "Custom range" },
];

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isISODate(s: unknown): s is ISODate {
  if (typeof s !== "string" || !ISO_RE.test(s)) return false;
  const { y, m, d } = parseISODate(s);
  return m >= 1 && m <= 12 && d >= 1 && d <= lastDayOfMonth(y, m);
}

export function resolvePeriod(
  preset: string | undefined,
  opts: { today: ISODate; fyStartMonth?: number; from?: string; to?: string },
): Period & { preset: PeriodPreset } {
  const { today } = opts;
  const fyStart = opts.fyStartMonth ?? 4;
  switch (preset) {
    case "last_month": {
      const ref = addMonths(startOfMonth(today), -1);
      return { preset, from: ref, to: endOfMonth(ref), label: monthLabel(monthKey(ref), true), key: preset };
    }
    case "last_3_months": {
      const from = addMonths(startOfMonth(today), -2);
      return { preset, from, to: endOfMonth(today), label: "Last 3 months", key: preset };
    }
    case "this_fy": {
      const fy = financialYear(today, fyStart);
      return { preset, ...fy, key: preset };
    }
    case "last_fy": {
      const fy = financialYear(addDays(financialYear(today, fyStart).from, -1), fyStart);
      return { preset, ...fy, key: preset };
    }
    case "custom": {
      if (isISODate(opts.from) && isISODate(opts.to) && opts.from <= opts.to) {
        return {
          preset,
          from: opts.from,
          to: opts.to,
          label: `${formatDate(opts.from)} – ${formatDate(opts.to)}`,
          key: `custom-${opts.from}-${opts.to}`,
        };
      }
      break;
    }
  }
  return {
    preset: "this_month",
    from: startOfMonth(today),
    to: endOfMonth(today),
    label: monthLabel(monthKey(today), true),
    key: "this_month",
  };
}

/** The equal-length period immediately before `p` (used for comparisons). */
export function previousPeriod(p: { from: ISODate; to: ISODate }): { from: ISODate; to: ISODate } {
  const { d: fd } = parseISODate(p.from);
  const isWholeMonths = fd === 1 && p.to === endOfMonth(p.to);
  if (isWholeMonths) {
    const months =
      (parseISODate(p.to).y - parseISODate(p.from).y) * 12 + parseISODate(p.to).m - parseISODate(p.from).m + 1;
    const from = addMonths(p.from, -months);
    return { from, to: addDays(p.from, -1) };
  }
  const len = diffDays(p.to, p.from) + 1;
  return { from: addDays(p.from, -len), to: addDays(p.from, -1) };
}

export function monthsBetween(from: ISODate, to: ISODate): string[] {
  const out: string[] = [];
  let cur = startOfMonth(from);
  while (cur <= to) {
    out.push(monthKey(cur));
    cur = addMonths(cur, 1);
  }
  return out;
}

/**
 * Parse dates as they appear on Indian invoices and bank statements.
 * Supports dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy, dd/mm/yy, dd-Mon-yyyy, dd Mon yyyy,
 * Mon dd, yyyy and yyyy-mm-dd. Returns null when ambiguous or invalid — never guesses.
 */
export function parseFlexibleDate(input: unknown): ISODate | null {
  if (input === null || input === undefined) return null;
  if (input instanceof Date && !Number.isNaN(input.getTime())) {
    return `${input.getUTCFullYear()}-${pad(input.getUTCMonth() + 1)}-${pad(input.getUTCDate())}`;
  }
  const s = String(input).trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (m) return validDate(normYear(+m[3]), +m[2], +m[1]);
  m = s.match(/^(\d{1,2})[\s\-/.]*([A-Za-z]{3,9})[\s\-/.,]*(\d{2,4})$/);
  if (m) {
    const mi = monthIndex(m[2]);
    if (mi) return validDate(normYear(+m[3]), mi, +m[1]);
  }
  m = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) {
    const mi = monthIndex(m[1]);
    if (mi) return validDate(+m[3], mi, +m[2]);
  }
  return null;
}

function normYear(y: number) {
  return y < 100 ? 2000 + y : y;
}

function monthIndex(name: string): number | null {
  const i = MONTHS.findIndex((mm) => mm.toLowerCase() === name.slice(0, 3).toLowerCase());
  return i >= 0 ? i + 1 : null;
}

function validDate(y: number, m: number, d: number): ISODate | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > lastDayOfMonth(y, m)) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}
