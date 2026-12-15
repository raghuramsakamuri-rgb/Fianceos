/**
 * The FinanceOS accounting engine. Pure, deterministic functions over chart-of-accounts
 * rows and posted journal lines. No AI, no I/O. Everything is computed in integer paise.
 *
 * Conventions:
 *  - Assets and expenses have a natural DEBIT balance; liabilities, equity and revenue
 *    have a natural CREDIT balance. "Natural balance" below is positive when the account
 *    carries its normal balance.
 *  - Only POSTED entries feed reports. Drafts and pending entries never touch balances.
 */
import type { AccountRow, AccountType, ExpenseCategory } from "@/lib/db/schema";
import { fromPaise, toPaise, type Paise } from "@/lib/money";
import { addDays, monthKey, type ISODate } from "@/lib/dates";

export interface LineInput {
  account_id: string;
  debit: number;
  credit: number;
  description?: string | null;
}

export interface EntryValidation {
  ok: boolean;
  errors: string[];
  totalDebit: number;
  totalCredit: number;
  difference: number;
}

/** Validate that a set of journal lines forms a postable, balanced entry. */
export function validateEntryLines(lines: LineInput[], accountIds?: Set<string>, opts: { allowUnbalanced?: boolean } = {}): EntryValidation {
  const errors: string[] = [];
  let dr = 0;
  let cr = 0;
  const meaningful = lines.filter((l) => toPaise(l.debit) !== 0 || toPaise(l.credit) !== 0);
  if (meaningful.length < (opts.allowUnbalanced ? 1 : 2)) errors.push("A journal entry needs at least two lines.");
  meaningful.forEach((l, i) => {
    const d = toPaise(l.debit);
    const c = toPaise(l.credit);
    const n = i + 1;
    if (!l.account_id) errors.push(`Line ${n}: choose an account.`);
    else if (accountIds && !accountIds.has(l.account_id)) errors.push(`Line ${n}: account does not belong to this business.`);
    if (d < 0 || c < 0) errors.push(`Line ${n}: amounts cannot be negative.`);
    if (d > 0 && c > 0) errors.push(`Line ${n}: a line can be a debit or a credit, not both.`);
    if (Math.abs(Number(l.debit) * 100 - d) > 1e-6 || Math.abs(Number(l.credit) * 100 - c) > 1e-6)
      errors.push(`Line ${n}: amounts can have at most two decimal places.`);
    dr += d;
    cr += c;
  });
  if (dr === 0 && cr === 0) errors.push("The entry has no amounts.");
  // Drafts may be saved out of balance; posting always requires dr === cr (re-checked at post time and by the database).
  if (dr !== cr && !opts.allowUnbalanced) errors.push(`Debits (${fromPaise(dr).toFixed(2)}) and credits (${fromPaise(cr).toFixed(2)}) must be equal.`);
  return {
    ok: errors.length === 0,
    errors,
    totalDebit: fromPaise(dr),
    totalCredit: fromPaise(cr),
    difference: fromPaise(dr - cr),
  };
}

export function isDebitNormal(type: AccountType) {
  return type === "asset" || type === "expense";
}

export interface PostedLine {
  journal_entry_id: string;
  account_id: string;
  debit: number;
  credit: number;
  entry_date: ISODate;
  vendor_id?: string | null;
  customer_id?: string | null;
  description?: string | null;
  entry_description?: string;
  entry_number?: number;
}

export interface AccountBalance {
  account: AccountRow;
  debit: number;
  credit: number;
  /** Positive when the account carries its normal balance. */
  balance: number;
}

function inRange(date: ISODate, from?: ISODate, to?: ISODate) {
  return (!from || date >= from) && (!to || date <= to);
}

export function computeBalances(
  accounts: AccountRow[],
  lines: PostedLine[],
  range: { from?: ISODate; to?: ISODate } = {},
): Map<string, AccountBalance> {
  const acc = new Map<string, { dr: Paise; cr: Paise }>();
  for (const l of lines) {
    if (!inRange(l.entry_date, range.from, range.to)) continue;
    const cur = acc.get(l.account_id) ?? { dr: 0, cr: 0 };
    cur.dr += toPaise(l.debit);
    cur.cr += toPaise(l.credit);
    acc.set(l.account_id, cur);
  }
  const out = new Map<string, AccountBalance>();
  for (const a of accounts) {
    const t = acc.get(a.id) ?? { dr: 0, cr: 0 };
    const natural = isDebitNormal(a.type) ? t.dr - t.cr : t.cr - t.dr;
    out.set(a.id, { account: a, debit: fromPaise(t.dr), credit: fromPaise(t.cr), balance: fromPaise(natural) });
  }
  return out;
}

export interface TrialBalance {
  rows: AccountBalance[];
  totalDebit: number;
  totalCredit: number;
  balanced: boolean;
}

export function trialBalance(accounts: AccountRow[], lines: PostedLine[], asOf?: ISODate): TrialBalance {
  const balances = computeBalances(accounts, lines, { to: asOf });
  const rows = [...balances.values()].filter((b) => b.debit !== 0 || b.credit !== 0);
  let dr = 0;
  let cr = 0;
  for (const r of rows) {
    const net = toPaise(r.debit) - toPaise(r.credit);
    if (net > 0) dr += net;
    else cr += -net;
  }
  return { rows: sortByCode(rows), totalDebit: fromPaise(dr), totalCredit: fromPaise(cr), balanced: dr === cr };
}

function sortByCode<T extends { account: AccountRow }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.account.code.localeCompare(b.account.code));
}

export interface StatementLine {
  accountId: string;
  code: string;
  name: string;
  amount: number;
  category?: ExpenseCategory | null;
}

export interface ProfitAndLoss {
  from: ISODate;
  to: ISODate;
  revenue: StatementLine[];
  totalRevenue: number;
  operatingRevenue: number;
  otherIncome: number;
  cogs: StatementLine[];
  totalCogs: number;
  grossProfit: number;
  expenses: StatementLine[];
  totalExpenses: number;
  /** Operating expenses grouped by category label key. */
  expensesByCategory: { category: ExpenseCategory; amount: number }[];
  netProfit: number;
  /** Total expenses including COGS (what a business owner calls "expenses"). */
  totalSpend: number;
}

export function profitAndLoss(accounts: AccountRow[], lines: PostedLine[], from: ISODate, to: ISODate): ProfitAndLoss {
  const balances = computeBalances(accounts, lines, { from, to });
  const pick = (pred: (a: AccountRow) => boolean) =>
    sortByCode([...balances.values()].filter((b) => pred(b.account) && b.balance !== 0)).map((b) => ({
      accountId: b.account.id,
      code: b.account.code,
      name: b.account.name,
      amount: b.balance,
      category: b.account.category,
    }));
  const revenue = pick((a) => a.type === "revenue");
  const cogs = pick((a) => a.type === "expense" && a.subtype === "cogs");
  const expenses = pick((a) => a.type === "expense" && a.subtype !== "cogs");
  const sum = (xs: StatementLine[]) => fromPaise(xs.reduce((s, x) => s + toPaise(x.amount), 0));
  const totalRevenue = sum(revenue);
  const otherIncome = sum(revenue.filter((r) => accounts.find((a) => a.id === r.accountId)?.subtype === "other_income"));
  const totalCogs = sum(cogs);
  const totalExpenses = sum(expenses);
  const byCat = new Map<ExpenseCategory, Paise>();
  for (const e of expenses) {
    const c = e.category ?? "other";
    byCat.set(c, (byCat.get(c) ?? 0) + toPaise(e.amount));
  }
  return {
    from,
    to,
    revenue,
    totalRevenue,
    operatingRevenue: fromPaise(toPaise(totalRevenue) - toPaise(otherIncome)),
    otherIncome,
    cogs,
    totalCogs,
    grossProfit: fromPaise(toPaise(totalRevenue) - toPaise(totalCogs)),
    expenses,
    totalExpenses,
    expensesByCategory: [...byCat.entries()]
      .map(([category, p]) => ({ category, amount: fromPaise(p) }))
      .sort((a, b) => b.amount - a.amount),
    netProfit: fromPaise(toPaise(totalRevenue) - toPaise(totalCogs) - toPaise(totalExpenses)),
    totalSpend: fromPaise(toPaise(totalCogs) + toPaise(totalExpenses)),
  };
}

export interface BalanceSheet {
  asOf: ISODate;
  assets: StatementLine[];
  liabilities: StatementLine[];
  equity: StatementLine[];
  totalAssets: number;
  totalLiabilities: number;
  /** Equity accounts plus retained earnings plus current-period profit. */
  totalEquity: number;
  currentYearEarnings: number;
  retainedEarningsFromPriorYears: number;
  /** Assets − (Liabilities + Equity); must be exactly zero. */
  difference: number;
  balanced: boolean;
}

/**
 * Balance sheet as of a date. Profit for the current financial year is shown as
 * "Current year earnings"; profit from earlier years rolls into retained earnings.
 * Because every posted entry balances, Assets = Liabilities + Equity holds by
 * construction — `difference` is computed independently as a check, not forced.
 */
export function balanceSheet(accounts: AccountRow[], lines: PostedLine[], asOf: ISODate, fyStart: ISODate): BalanceSheet {
  const all = computeBalances(accounts, lines, { to: asOf });
  const section = (type: AccountType) =>
    sortByCode([...all.values()].filter((b) => b.account.type === type && b.balance !== 0)).map((b) => ({
      accountId: b.account.id,
      code: b.account.code,
      name: b.account.name,
      amount: b.balance,
    }));
  const assets = section("asset");
  const liabilities = section("liability");
  const equity = section("equity");
  const pnlBefore = profitAndLoss(accounts, lines, "1900-01-01", addDays(fyStart, -1)).netProfit;
  const pnlCurrent = asOf >= fyStart ? profitAndLoss(accounts, lines, fyStart, asOf).netProfit : 0;
  const sum = (xs: StatementLine[]) => xs.reduce((s, x) => s + toPaise(x.amount), 0);
  const totalAssets = sum(assets);
  const totalLiabilities = sum(liabilities);
  const totalEquity = sum(equity) + toPaise(pnlBefore) + toPaise(pnlCurrent);
  const diff = totalAssets - totalLiabilities - totalEquity;
  return {
    asOf,
    assets,
    liabilities,
    equity,
    totalAssets: fromPaise(totalAssets),
    totalLiabilities: fromPaise(totalLiabilities),
    totalEquity: fromPaise(totalEquity),
    currentYearEarnings: pnlCurrent,
    retainedEarningsFromPriorYears: pnlBefore,
    difference: fromPaise(diff),
    balanced: diff === 0,
  };
}

export type CashFlowActivity = "operating" | "investing" | "financing";

export function cashFlowActivity(a: AccountRow): CashFlowActivity {
  if (a.subtype === "fixed_asset") return "investing";
  if (a.type === "equity" || a.subtype === "long_term_liability") return "financing";
  return "operating";
}

export interface CashFlowStatement {
  from: ISODate;
  to: ISODate;
  openingCash: number;
  closingCash: number;
  sections: { activity: CashFlowActivity; lines: StatementLine[]; total: number }[];
  netChange: number;
  /** closing − opening − net change; must be zero. */
  difference: number;
}

/**
 * Cash flow statement using the DIRECT method: every posted entry that moves a cash or
 * bank account is attributed, pro rata, to the non-cash accounts on the other side of
 * that entry, and grouped into operating / investing / financing activities.
 */
export interface CashFlowContribution {
  journal_entry_id: string;
  entry_date: ISODate;
  account_id: string;
  /** Portion of the entry's cash movement attributed to this non-cash account (paise-exact). */
  amount: number;
}

/**
 * Per-entry attribution behind the cash flow statement. Every posted entry that moves a
 * cash/bank account has its net cash movement split pro rata across the non-cash accounts
 * on the other side. Summing these rows by account reproduces each cash flow line exactly,
 * so every cash flow figure can be traced to the entries that make it up.
 */
export function cashFlowContributions(accounts: AccountRow[], lines: PostedLine[], from: ISODate, to: ISODate): CashFlowContribution[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const isCash = (id: string) => {
    const a = byId.get(id);
    return !!a && (a.subtype === "cash" || a.subtype === "bank");
  };
  const entries = new Map<string, PostedLine[]>();
  for (const l of lines) {
    if (!inRange(l.entry_date, from, to)) continue;
    const arr = entries.get(l.journal_entry_id) ?? [];
    arr.push(l);
    entries.set(l.journal_entry_id, arr);
  }
  const out: CashFlowContribution[] = [];
  for (const [entryId, ls] of entries) {
    const cashNet = ls.filter((l) => isCash(l.account_id)).reduce((s, l) => s + toPaise(l.debit) - toPaise(l.credit), 0);
    if (cashNet === 0) continue;
    const others = ls.filter((l) => !isCash(l.account_id));
    const weights = others.map((l) => ({ l, w: Math.abs(toPaise(l.credit) - toPaise(l.debit)) }));
    const totalW = weights.reduce((s, x) => s + x.w, 0);
    if (totalW === 0) continue;
    let allocated = 0;
    weights.forEach((x, i) => {
      const share = i === weights.length - 1 ? cashNet - allocated : Math.round((cashNet * x.w) / totalW);
      allocated += share;
      out.push({ journal_entry_id: entryId, entry_date: ls[0].entry_date, account_id: x.l.account_id, amount: fromPaise(share) });
    });
  }
  return out;
}

/**
 * Cash flow statement using the DIRECT method, built from cashFlowContributions():
 * grouped into operating / investing / financing activities.
 */
export function cashFlowStatement(accounts: AccountRow[], lines: PostedLine[], from: ISODate, to: ISODate): CashFlowStatement {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const isCash = (id: string) => {
    const a = byId.get(id);
    return !!a && (a.subtype === "cash" || a.subtype === "bank");
  };
  const cashBefore = lines
    .filter((l) => l.entry_date < from && isCash(l.account_id))
    .reduce((s, l) => s + toPaise(l.debit) - toPaise(l.credit), 0);
  const netChange = lines
    .filter((l) => inRange(l.entry_date, from, to) && isCash(l.account_id))
    .reduce((s, l) => s + toPaise(l.debit) - toPaise(l.credit), 0);
  const contrib = new Map<string, Paise>();
  for (const c of cashFlowContributions(accounts, lines, from, to)) contrib.set(c.account_id, (contrib.get(c.account_id) ?? 0) + toPaise(c.amount));
  const sections = (["operating", "investing", "financing"] as CashFlowActivity[]).map((activity) => {
    const ls = [...contrib.entries()]
      .map(([id, p]) => ({ a: byId.get(id)!, p }))
      .filter((x) => x.a && cashFlowActivity(x.a) === activity && x.p !== 0)
      .sort((x, y) => x.a.code.localeCompare(y.a.code))
      .map((x) => ({ accountId: x.a.id, code: x.a.code, name: x.a.name, amount: fromPaise(x.p) }));
    return { activity, lines: ls, total: fromPaise(ls.reduce((s, x) => s + toPaise(x.amount), 0)) };
  });
  const closing = cashBefore + netChange;
  const sectionSum = sections.reduce((s, x) => s + toPaise(x.total), 0);
  return {
    from,
    to,
    openingCash: fromPaise(cashBefore),
    closingCash: fromPaise(closing),
    sections,
    netChange: fromPaise(netChange),
    difference: fromPaise(closing - cashBefore - sectionSum),
  };
}

export interface LedgerRow extends PostedLine {
  running: number;
}

/** General ledger for one account with a running natural balance. */
export function accountLedger(
  account: AccountRow,
  lines: PostedLine[],
  from: ISODate,
  to: ISODate,
): { opening: number; rows: LedgerRow[]; closing: number } {
  const mine = lines.filter((l) => l.account_id === account.id);
  const sign = isDebitNormal(account.type) ? 1 : -1;
  const opening = mine.filter((l) => l.entry_date < from).reduce((s, l) => s + sign * (toPaise(l.debit) - toPaise(l.credit)), 0);
  let running = opening;
  const rows = mine
    .filter((l) => inRange(l.entry_date, from, to))
    .sort((a, b) => a.entry_date.localeCompare(b.entry_date) || (a.entry_number ?? 0) - (b.entry_number ?? 0))
    .map((l) => {
      running += sign * (toPaise(l.debit) - toPaise(l.credit));
      return { ...l, running: fromPaise(running) };
    });
  return { opening: fromPaise(opening), rows, closing: fromPaise(running) };
}

/** Monthly revenue / expense / profit series for charts. */
export function monthlySeries(accounts: AccountRow[], lines: PostedLine[], months: string[]) {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const buckets = new Map(months.map((m) => [m, { revenue: 0, expenses: 0 }]));
  for (const l of lines) {
    const a = byId.get(l.account_id);
    const b = buckets.get(monthKey(l.entry_date));
    if (!a || !b) continue;
    if (a.type === "revenue") b.revenue += toPaise(l.credit) - toPaise(l.debit);
    if (a.type === "expense") b.expenses += toPaise(l.debit) - toPaise(l.credit);
  }
  return months.map((m) => {
    const b = buckets.get(m)!;
    return { month: m, revenue: fromPaise(b.revenue), expenses: fromPaise(b.expenses), profit: fromPaise(b.revenue - b.expenses) };
  });
}

export interface AgingBucket {
  label: string;
  min: number;
  max: number | null;
}

export const AGING_BUCKETS: AgingBucket[] = [
  { label: "Not due", min: -Infinity, max: 0 },
  { label: "1–30 days", min: 1, max: 30 },
  { label: "31–60 days", min: 31, max: 60 },
  { label: "61–90 days", min: 61, max: 90 },
  { label: "90+ days", min: 91, max: null },
];

export function agingBucket(daysOverdue: number): string {
  for (const b of AGING_BUCKETS) {
    if (daysOverdue >= b.min && (b.max === null || daysOverdue <= b.max)) return b.label;
  }
  return AGING_BUCKETS[AGING_BUCKETS.length - 1].label;
}
