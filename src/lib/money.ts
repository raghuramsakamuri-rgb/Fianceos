/**
 * All financial arithmetic happens in integer paise to avoid floating-point drift.
 * Values are converted to paise at the edge (toPaise), summed as integers, and only
 * converted back to rupees (fromPaise) for storage or display.
 */
export type Paise = number;

export function toPaise(amount: number | string | null | undefined): Paise {
  if (amount === null || amount === undefined || amount === "") return 0;
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

export function fromPaise(p: Paise): number {
  return Math.round(p) / 100;
}

export function sumPaise(values: (number | string | null | undefined)[]): Paise {
  return values.reduce<number>((acc, v) => acc + toPaise(v), 0);
}

/** Round a rupee amount to 2 decimals deterministically. */
export function round2(n: number): number {
  return fromPaise(toPaise(n));
}

/** True when a and b are equal to the paisa. */
export function moneyEq(a: number, b: number): boolean {
  return toPaise(a) === toPaise(b);
}

const inrFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const inrCompact = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  notation: "compact",
  maximumFractionDigits: 1,
});

const plain = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatINR(amount: number | null | undefined, opts: { compact?: boolean } = {}): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return "—";
  return opts.compact ? inrCompact.format(amount) : inrFormatter.format(amount);
}

/** Format without the currency symbol (for ledgers and tables). Negative in parentheses. */
export function formatAmount(amount: number | null | undefined, opts: { parens?: boolean } = {}): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return "—";
  if (opts.parens && amount < 0) return `(${plain.format(Math.abs(amount))})`;
  return plain.format(amount);
}

/**
 * Parse money written the Indian way: "₹1,23,456.78", "1,23,456.78 Dr", "(500.00)", "-500".
 * Returns null when the string is not a number — never guesses.
 */
export function parseMoney(input: unknown): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "number") return Number.isFinite(input) ? round2(input) : null;
  let s = String(input).trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (/\bdr\.?$/i.test(s)) s = s.replace(/\bdr\.?$/i, "");
  if (/\bcr\.?$/i.test(s)) s = s.replace(/\bcr\.?$/i, "");
  s = s.replace(/(₹|rs\.?|inr)/gi, "").replace(/[,\s]/g, "");
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = round2(Number(s));
  return negative ? -n : n;
}
