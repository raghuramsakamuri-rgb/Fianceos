import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import type { ExpenseCategory } from "@/lib/db/schema";
import { monthlySeries, profitAndLoss, computeBalances } from "@/lib/accounting/engine";
import { CATEGORY_LABELS } from "@/lib/accounting/chart-of-accounts";
import { addMonths, endOfMonth, formatDate, monthKey, monthLabel, monthsBetween, resolvePeriod, startOfMonth, type PeriodPreset } from "@/lib/dates";
import { formatINR, fromPaise, toPaise } from "@/lib/money";
import { loadLedger, type LedgerData, formatEntryNumber } from "@/lib/services/accounting";
import { openInvoices } from "@/lib/services/invoices";

/**
 * Deterministic tools for the Finance Analyst Agent. Every number the assistant shows
 * comes from here — computed from POSTED journal entries and recorded invoices of the
 * current business only (the context is tenant-scoped). The LLM never calculates.
 */
export interface ToolReference {
  type: "journal_entry" | "invoice" | "document" | "bank_transaction" | "compliance_task" | "page";
  id?: string;
  label: string;
  href: string;
  amount?: number;
}

export interface ToolResult {
  tool: string;
  title: string;
  /** Human-readable summary built from the data (used as the answer in rules mode). */
  summary: string;
  calculation: string[];
  references: ToolReference[];
  table?: { columns: string[]; rows: (string | number)[][] };
  data: Record<string, unknown>;
  /** All monetary values present in this result (for answer validation). */
  amounts: number[];
  unavailable?: string;
}

export interface PeriodArg {
  preset?: PeriodPreset | "this_quarter" | "month";
  month?: string; // YYYY-MM
  from?: string;
  to?: string;
}

/** Percentages are computed here, deterministically, so the assistant can quote but never derive them. */
function pct(part: number, whole: number) {
  return whole ? `${((part / whole) * 100).toFixed(1)}%` : "n/a";
}

export class FinanceTools {
  private ledger: LedgerData | null = null;
  constructor(private readonly ctx: BusinessContext) {}

  private async L() {
    if (!this.ledger) this.ledger = await loadLedger(this.ctx.db, this.ctx.business.id);
    return this.ledger;
  }

  period(arg: PeriodArg = {}) {
    const today = this.ctx.today;
    const fy = this.ctx.business.financial_year_start_month;
    if (arg.month && /^\d{4}-\d{2}$/.test(arg.month)) {
      const from = `${arg.month}-01`;
      return { from, to: endOfMonth(from), label: monthLabel(arg.month, true) };
    }
    if (arg.preset === "this_quarter") {
      const m = Number(today.slice(5, 7));
      const offset = (m - fy + 12) % 3;
      const from = addMonths(startOfMonth(today), -offset);
      return { from, to: endOfMonth(addMonths(from, 2)), label: "This quarter" };
    }
    const p = resolvePeriod(arg.preset, { today, fyStartMonth: fy, from: arg.from, to: arg.to });
    return { from: p.from, to: p.to, label: p.label };
  }

  private noData(tool: string, title: string, msg: string): ToolResult {
    return { tool, title, summary: msg, calculation: [], references: [], data: {}, amounts: [], unavailable: msg };
  }

  async profitAndLossSummary(arg: PeriodArg): Promise<ToolResult> {
    const L = await this.L();
    const p = this.period(arg);
    const pnl = profitAndLoss(L.accounts, L.posted, p.from, p.to);
    if (!pnl.totalRevenue && !pnl.totalSpend) return this.noData("profit_and_loss", `Profit & loss — ${p.label}`, `There are no posted transactions between ${formatDate(p.from)} and ${formatDate(p.to)}.`);
    return {
      tool: "profit_and_loss",
      title: `Profit & loss — ${p.label}`,
      summary: `For ${p.label} (${formatDate(p.from)} – ${formatDate(p.to)}), revenue was ${formatINR(pnl.totalRevenue)}, total expenses were ${formatINR(pnl.totalSpend)}, giving a net ${pnl.netProfit >= 0 ? "profit" : "loss"} of ${formatINR(Math.abs(pnl.netProfit))}.`,
      calculation: [
        `Revenue = sum of credits − debits on revenue accounts = ${formatINR(pnl.totalRevenue)}`,
        `Expenses = cost of goods sold ${formatINR(pnl.totalCogs)} + operating expenses ${formatINR(pnl.totalExpenses)} = ${formatINR(pnl.totalSpend)}`,
        `Net profit = ${formatINR(pnl.totalRevenue)} − ${formatINR(pnl.totalSpend)} = ${formatINR(pnl.netProfit)}`,
        ...(pnl.totalRevenue ? [`Net margin = net profit ÷ revenue = ${pct(pnl.netProfit, pnl.totalRevenue)}; gross margin = ${pct(pnl.grossProfit, pnl.totalRevenue)}`] : []),
        "Only posted journal entries are included; drafts and entries awaiting approval are excluded.",
      ],
      references: [{ type: "page", label: "Open Profit & Loss report", href: `/reports?type=pnl&from=${p.from}&to=${p.to}` }],
      table: {
        columns: ["Line", "Amount"],
        rows: [["Revenue", pnl.totalRevenue], ["Cost of goods sold", pnl.totalCogs], ["Gross profit", pnl.grossProfit], ...pnl.expensesByCategory.map((c) => [CATEGORY_LABELS[c.category], c.amount] as [string, number]), ["Net profit", pnl.netProfit]],
      },
      data: { period: p, revenue: pnl.totalRevenue, expenses: pnl.totalSpend, netProfit: pnl.netProfit },
      amounts: [pnl.totalRevenue, pnl.totalCogs, pnl.totalExpenses, pnl.totalSpend, pnl.netProfit, pnl.grossProfit, ...pnl.expensesByCategory.map((c) => c.amount)],
    };
  }

  async expensesByCategory(arg: PeriodArg & { category?: ExpenseCategory }): Promise<ToolResult> {
    const L = await this.L();
    const p = this.period(arg);
    const byId = new Map(L.accounts.map((a) => [a.id, a]));
    const cats = arg.category ? [arg.category] : null;
    const lines = L.posted.filter((l) => {
      const a = byId.get(l.account_id);
      if (!a || a.type !== "expense" || l.entry_date < p.from || l.entry_date > p.to) return false;
      return !cats || cats.includes((a.category ?? "other") as ExpenseCategory);
    });
    const total = fromPaise(lines.reduce((s, l) => s + toPaise(l.debit) - toPaise(l.credit), 0));
    const label = arg.category ? CATEGORY_LABELS[arg.category].toLowerCase() : "all expenses";
    if (!lines.length) return this.noData("expenses_by_category", `Spend on ${label} — ${p.label}`, `No posted ${label} between ${formatDate(p.from)} and ${formatDate(p.to)}.`);
    const byEntry = new Map<string, { amount: number; date: string; desc: string; no: number }>();
    for (const l of lines) {
      const cur = byEntry.get(l.journal_entry_id) ?? { amount: 0, date: l.entry_date, desc: l.entry_description ?? "", no: l.entry_number ?? 0 };
      cur.amount = fromPaise(toPaise(cur.amount) + toPaise(l.debit) - toPaise(l.credit));
      byEntry.set(l.journal_entry_id, cur);
    }
    const entries = [...byEntry.entries()].sort((a, b) => b[1].amount - a[1].amount);
    const catTotals = new Map<string, number>();
    for (const l of lines) {
      const c = byId.get(l.account_id)!.category ?? "other";
      catTotals.set(c, (catTotals.get(c) ?? 0) + toPaise(l.debit) - toPaise(l.credit));
    }
    return {
      tool: "expenses_by_category",
      title: `Spend on ${label} — ${p.label}`,
      summary: `You spent ${formatINR(total)} on ${label} in ${p.label} across ${entries.length} posted transaction${entries.length === 1 ? "" : "s"}.`,
      calculation: [
        `Sum of debits − credits on ${arg.category ? `"${CATEGORY_LABELS[arg.category]}" expense accounts` : "all expense accounts"} from ${formatDate(p.from)} to ${formatDate(p.to)} = ${formatINR(total)}`,
        ...(arg.category ? [] : [...catTotals.entries()].map(([c, v]) => `${CATEGORY_LABELS[c as ExpenseCategory]}: ${formatINR(fromPaise(v))}`)),
      ],
      references: entries.slice(0, 8).map(([id, e]) => ({ type: "journal_entry", id, label: `${formatEntryNumber(e.no)} · ${formatDate(e.date)} · ${e.desc}`, href: `/accounting/entries/${id}`, amount: e.amount })),
      table: { columns: ["Date", "Entry", "Description", "Amount"], rows: entries.slice(0, 10).map(([, e]) => [formatDate(e.date), formatEntryNumber(e.no), e.desc, e.amount]) },
      data: { total, period: p },
      amounts: [total, ...entries.map(([, e]) => e.amount), ...[...catTotals.values()].map(fromPaise)],
    };
  }

  async largestExpenses(arg: PeriodArg & { limit?: number }): Promise<ToolResult> {
    const r = await this.expensesByCategory(arg);
    if (r.unavailable) return { ...r, tool: "largest_expenses" };
    const n = Math.min(arg.limit ?? 5, 10);
    const top = r.references.slice(0, n);
    return {
      ...r,
      tool: "largest_expenses",
      title: `Largest expenses — ${this.period(arg).label}`,
      summary: `Your ${top.length} largest expense transactions in ${this.period(arg).label}: ${top.map((t) => `${t.label.split(" · ").slice(2).join(" · ")} (${formatINR(t.amount!)})`).join("; ")}.`,
      references: top,
      table: r.table ? { ...r.table, rows: r.table.rows.slice(0, n) } : undefined,
    };
  }

  async revenueSummary(arg: PeriodArg): Promise<ToolResult> {
    const L = await this.L();
    const p = this.period(arg);
    const pnl = profitAndLoss(L.accounts, L.posted, p.from, p.to);
    if (!pnl.totalRevenue) return this.noData("revenue", `Revenue — ${p.label}`, `No posted revenue between ${formatDate(p.from)} and ${formatDate(p.to)}.`);
    const customers = await this.ctx.db.list("customers", { where: [["business_id", "eq", this.ctx.business.id]] });
    const revIds = new Set(L.accounts.filter((a) => a.type === "revenue").map((a) => a.id));
    const byCust = new Map<string, number>();
    for (const l of L.posted) {
      if (!revIds.has(l.account_id) || l.entry_date < p.from || l.entry_date > p.to) continue;
      const k = l.customer_id ?? "__other";
      byCust.set(k, (byCust.get(k) ?? 0) + toPaise(l.credit) - toPaise(l.debit));
    }
    const rows = [...byCust.entries()].map(([id, v]) => ({ name: id === "__other" ? "Other income" : (customers.find((c) => c.id === id)?.name ?? "Unknown"), amount: fromPaise(v) })).sort((a, b) => b.amount - a.amount);
    return {
      tool: "revenue",
      title: `Revenue — ${p.label}`,
      summary: `Revenue for ${p.label} was ${formatINR(pnl.totalRevenue)}${rows[0] ? `; the largest customer was ${rows[0].name} (${formatINR(rows[0].amount)})` : ""}.`,
      calculation: [`Sum of credits − debits on revenue accounts from ${formatDate(p.from)} to ${formatDate(p.to)} = ${formatINR(pnl.totalRevenue)} (excludes GST collected, which is a liability).`],
      references: [{ type: "page", label: "Open revenue report", href: `/reports?type=revenue&from=${p.from}&to=${p.to}` }],
      table: { columns: ["Customer", "Revenue"], rows: rows.map((r) => [r.name, r.amount]) },
      data: { total: pnl.totalRevenue, period: p },
      amounts: [pnl.totalRevenue, ...rows.map((r) => r.amount)],
    };
  }

  private async openItems(direction: "sales" | "purchase"): Promise<ToolResult> {
    const open = await openInvoices(this.ctx, direction);
    const isAR = direction === "sales";
    const tool = isAR ? "outstanding_receivables" : "outstanding_payables";
    const title = isAR ? "Customers who haven't paid" : "Vendors with outstanding payments";
    if (!open.length) return this.noData(tool, title, isAR ? "No customer invoices are outstanding." : "No vendor invoices are outstanding.");
    const total = fromPaise(open.reduce((s, i) => s + toPaise(i.outstanding), 0));
    const overdue = open.filter((i) => i.overdue);
    const overdueTotal = fromPaise(overdue.reduce((s, i) => s + toPaise(i.outstanding), 0));
    const parties = new Map<string, number>();
    for (const i of open) parties.set(i.counterparty_name, (parties.get(i.counterparty_name) ?? 0) + toPaise(i.outstanding));
    const partyRows = [...parties.entries()].sort((a, b) => b[1] - a[1]);
    return {
      tool,
      title,
      summary: `${partyRows.length} ${isAR ? "customer" : "vendor"}${partyRows.length === 1 ? "" : "s"} ${isAR ? "owe you" : "are owed"} ${formatINR(total)} across ${open.length} invoice${open.length === 1 ? "" : "s"}; ${formatINR(overdueTotal)} of that is overdue. ${partyRows.slice(0, 5).map(([n, v]) => `${n}: ${formatINR(fromPaise(v))}`).join("; ")}.`,
      calculation: [
        `Outstanding per invoice = invoice total − payments recorded`,
        `Total outstanding = ${formatINR(total)}; overdue (past due date as of ${formatDate(this.ctx.today)}) = ${formatINR(overdueTotal)}`,
      ],
      references: open.slice(0, 10).map((i) => ({
        type: "invoice",
        id: i.id,
        label: `${i.counterparty_name} · ${i.invoice_number} · due ${formatDate(i.due_date)}${i.overdue ? ` · ${i.daysOverdue}d overdue` : ""}`,
        href: `/accounting?tab=${isAR ? "receivables" : "payables"}`,
        amount: i.outstanding,
      })),
      table: { columns: [isAR ? "Customer" : "Vendor", "Invoice", "Due", "Outstanding", "Status"], rows: open.map((i) => [i.counterparty_name, i.invoice_number, formatDate(i.due_date), i.outstanding, i.overdue ? `${i.daysOverdue} days overdue` : "Not yet due"]) },
      data: { total, overdue: overdueTotal, count: open.length },
      amounts: [total, overdueTotal, ...open.map((i) => i.outstanding), ...partyRows.map(([, v]) => fromPaise(v))],
    };
  }

  outstandingReceivables() {
    return this.openItems("sales");
  }
  outstandingPayables() {
    return this.openItems("purchase");
  }

  async cashPosition(): Promise<ToolResult> {
    const L = await this.L();
    const bal = computeBalances(L.accounts, L.posted, { to: this.ctx.today });
    const cashAccts = [...bal.values()].filter((b) => b.account.subtype === "cash" || b.account.subtype === "bank");
    // Opening balances are posted as journal entries, so ledger balances are complete.
    const ledgerTotal = fromPaise(cashAccts.reduce((s, b) => s + toPaise(b.balance), 0));
    const openings = 0;
    const total = ledgerTotal;
    const txns = await this.ctx.db.list("bank_transactions", { where: [["business_id", "eq", this.ctx.business.id]], order: [["txn_date", "desc"]], limit: 1 });
    const stmt = txns[0]?.balance ?? null;
    return {
      tool: "cash_position",
      title: "Current cash position",
      summary: `Your books show ${formatINR(total)} in cash and bank as of ${formatDate(this.ctx.today)}.${stmt !== null ? ` The latest imported bank statement balance is ${formatINR(stmt)} (${formatDate(txns[0].txn_date)}).` : ""}`,
      calculation: [
        ...cashAccts.filter((b) => b.balance !== 0).map((b) => `${b.account.name}: ${formatINR(b.balance)}`),
        ...(openings ? [`Opening balances recorded on bank accounts: ${formatINR(openings)}`] : []),
        `Total = ${formatINR(total)} (posted entries only)`,
        ...(stmt !== null && toPaise(stmt) !== toPaise(total) ? [`Difference vs latest statement: ${formatINR(fromPaise(toPaise(stmt) - toPaise(total)))} — check unreconciled items.`] : []),
      ],
      references: [
        { type: "page", label: "Open reconciliation", href: "/reconciliation" },
        { type: "page", label: "Open cash flow statement", href: "/reports?type=cash-flow" },
      ],
      data: { total, statement: stmt },
      amounts: [total, ledgerTotal, openings, ...(stmt !== null ? [stmt, fromPaise(toPaise(stmt) - toPaise(total))] : []), ...cashAccts.map((b) => b.balance)],
    };
  }

  async profitTrend(arg: { months?: number }): Promise<ToolResult> {
    const L = await this.L();
    const n = Math.min(Math.max(arg.months ?? 3, 2), 12);
    const from = addMonths(startOfMonth(this.ctx.today), -(n - 1));
    const months = monthsBetween(from, this.ctx.today);
    const series = monthlySeries(L.accounts, L.posted, months);
    if (series.every((s) => !s.revenue && !s.expenses)) return this.noData("profit_trend", "Profit trend", "No posted transactions in that period.");
    const first = series[0];
    const last = series[series.length - 1];
    const change = fromPaise(toPaise(last.profit) - toPaise(first.profit));
    const partial = monthKey(this.ctx.today) === last.month;
    return {
      tool: "profit_trend",
      title: `Profit over the last ${n} months`,
      summary: `Net profit moved from ${formatINR(first.profit)} in ${monthLabel(first.month, true)} to ${formatINR(last.profit)} in ${monthLabel(last.month, true)}${partial ? " (month to date)" : ""} — a change of ${formatINR(change)}. ${series.map((s) => `${monthLabel(s.month)}: ${formatINR(s.profit)}`).join(", ")}.`,
      calculation: [
        ...series.map((s) => `${monthLabel(s.month, true)}: revenue ${formatINR(s.revenue)} − expenses ${formatINR(s.expenses)} = ${formatINR(s.profit)}`),
        `Change from first to last month = ${formatINR(last.profit)} − ${formatINR(first.profit)} = ${formatINR(change)}${first.profit ? ` (${pct(change, Math.abs(first.profit))} of the first month's profit)` : ""}`,
      ],
      references: [{ type: "page", label: "Open Profit & Loss report", href: "/reports?type=pnl&preset=last_3_months" }],
      table: { columns: ["Month", "Revenue", "Expenses", "Net profit"], rows: series.map((s) => [monthLabel(s.month, true), s.revenue, s.expenses, s.profit]) },
      data: { series },
      amounts: [change, ...series.flatMap((s) => [s.revenue, s.expenses, s.profit])],
    };
  }

  async attentionItems(): Promise<ToolResult> {
    const { db, business, today } = this.ctx;
    const [docs, entries, bank, tasks, ar] = await Promise.all([
      db.list("documents", { where: [["business_id", "eq", business.id], ["status", "in", ["needs_review", "failed"]]] }),
      db.list("journal_entries", { where: [["business_id", "eq", business.id], ["status", "eq", "pending_approval"]] }),
      db.list("bank_transactions", { where: [["business_id", "eq", business.id], ["status", "eq", "unmatched"]] }),
      db.list("compliance_tasks", { where: [["business_id", "eq", business.id], ["status", "in", ["pending", "in_progress"]]], order: [["due_date", "asc"]] }),
      openInvoices(this.ctx, "sales"),
    ]);
    const overdueTasks = tasks.filter((t) => t.due_date < today);
    const dueSoon = tasks.filter((t) => t.due_date >= today && t.due_date <= addMonths(today, 1)).slice(0, 3);
    const overdueAR = ar.filter((i) => i.overdue);
    const refs: ToolReference[] = [
      ...docs.map((d) => ({ type: "document" as const, id: d.id, label: `Review document: ${d.file_name}`, href: `/documents/${d.id}` })),
      ...entries.map((e) => ({ type: "journal_entry" as const, id: e.id, label: `Approve ${formatEntryNumber(e.entry_number)}: ${e.description}`, href: `/accounting/entries/${e.id}` })),
      ...bank.slice(0, 5).map((t) => ({ type: "bank_transaction" as const, id: t.id, label: `Unreconciled bank txn ${formatDate(t.txn_date)}: ${t.description}`, href: "/reconciliation", amount: t.debit || t.credit })),
      ...overdueTasks.map((t) => ({ type: "compliance_task" as const, id: t.id, label: `Overdue compliance: ${t.title}`, href: "/compliance" })),
      ...dueSoon.map((t) => ({ type: "compliance_task" as const, id: t.id, label: `Due ${formatDate(t.due_date)}: ${t.title}`, href: "/compliance" })),
    ];
    const parts = [
      `${docs.length} document${docs.length === 1 ? "" : "s"} to review`,
      `${entries.length} journal entr${entries.length === 1 ? "y" : "ies"} awaiting approval`,
      `${bank.length} unreconciled bank transaction${bank.length === 1 ? "" : "s"}`,
      `${overdueTasks.length} overdue compliance task${overdueTasks.length === 1 ? "" : "s"}`,
      `${overdueAR.length} overdue customer invoice${overdueAR.length === 1 ? "" : "s"}`,
    ];
    return {
      tool: "attention_items",
      title: "What needs your attention",
      summary: `You have ${parts.join(", ")}.`,
      calculation: ["Counts come directly from documents, journal entries, bank transactions, compliance tasks and invoices in their current status."],
      references: refs.slice(0, 15),
      data: { documents: docs.length, entries: entries.length, bank: bank.length, overdueTasks: overdueTasks.length, overdueInvoices: overdueAR.length },
      amounts: bank.map((t) => t.debit || t.credit),
    };
  }
}

export const CATEGORY_KEYWORDS: [ExpenseCategory, RegExp][] = [
  ["marketing", /marketing|advertis|ads\b|promotion/i],
  ["salaries", /salar|payroll|wage|staff cost/i],
  ["rent", /\brent\b|lease/i],
  ["software", /software|saas|subscription|tools?\b/i],
  ["travel", /travel|flight|cab|hotel|conveyance/i],
  ["office", /office|utilit|stationery|internet/i],
  ["taxes", /\btax(es)?\b|duty|duties/i],
  ["cogs", /cogs|cost of goods|inventory|stock purchase|purchases/i],
];

export function categoryFromText(q: string): ExpenseCategory | undefined {
  return CATEGORY_KEYWORDS.find(([, re]) => re.test(q))?.[0];
}

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** Deterministic period parsing for natural-language questions. */
export function periodFromText(q: string, today: string): PeriodArg {
  const s = q.toLowerCase();
  if (/last\s+(financial\s+)?year|previous\s+(financial\s+)?year|last\s+fy/.test(s)) return { preset: "last_fy" };
  if (/this\s+(financial\s+)?year|\bfy\b|year\s+to\s+date|ytd|so\s+far\s+this\s+year/.test(s)) return { preset: "this_fy" };
  if (/(last|past)\s+(3|three)\s+months|last\s+quarter|past\s+quarter/.test(s)) return { preset: "last_3_months" };
  if (/this\s+quarter/.test(s)) return { preset: "this_quarter" };
  if (/last\s+month|previous\s+month/.test(s)) return { preset: "last_month" };
  if (/this\s+month|month\s+to\s+date|mtd/.test(s)) return { preset: "this_month" };
  const m = MONTH_NAMES.findIndex((name) => new RegExp(`\\b(${name}|${name.slice(0, 3)})\\b`).test(s));
  if (m >= 0) {
    const yearMatch = s.match(/\b(20\d{2})\b/);
    let year = yearMatch ? Number(yearMatch[1]) : Number(today.slice(0, 4));
    if (!yearMatch && m + 1 > Number(today.slice(5, 7))) year -= 1;
    return { month: `${year}-${String(m + 1).padStart(2, "0")}` };
  }
  return { preset: "this_month" };
}
