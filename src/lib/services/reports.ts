import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import {
  balanceSheet,
  cashFlowStatement,
  monthlySeries,
  profitAndLoss,
  trialBalance,
  type ProfitAndLoss,
} from "@/lib/accounting/engine";
import { CATEGORY_LABELS } from "@/lib/accounting/chart-of-accounts";
import { financialYear, monthsBetween, previousPeriod, addDays, type ISODate } from "@/lib/dates";
import { fromPaise, toPaise } from "@/lib/money";
import { loadLedger, type LedgerData } from "./accounting";
import { openInvoices } from "./invoices";

type Ctx = Pick<BusinessContext, "db" | "business" | "today">;

export type ReportType = "pnl" | "balance-sheet" | "cash-flow" | "expenses" | "revenue" | "receivables" | "payables" | "trial-balance";

export const REPORT_LABELS: Record<ReportType, string> = {
  pnl: "Profit & Loss",
  "balance-sheet": "Balance Sheet",
  "cash-flow": "Cash Flow",
  expenses: "Expense report",
  revenue: "Revenue report",
  receivables: "Accounts receivable",
  payables: "Accounts payable",
  "trial-balance": "Trial balance",
};

export function fyStartFor(ctx: Ctx, date: ISODate) {
  return financialYear(date, ctx.business.financial_year_start_month).from;
}

export async function pnlReport(ctx: Ctx, from: ISODate, to: ISODate, compare: "previous" | "last_year" | "none" = "previous", ledger?: LedgerData) {
  const L = ledger ?? (await loadLedger(ctx.db, ctx.business.id));
  const current = profitAndLoss(L.accounts, L.posted, from, to);
  let comparison: ProfitAndLoss | null = null;
  let comparisonLabel = "";
  if (compare === "previous") {
    const p = previousPeriod({ from, to });
    comparison = profitAndLoss(L.accounts, L.posted, p.from, p.to);
    comparisonLabel = "Previous period";
  } else if (compare === "last_year") {
    const shift = (d: string) => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`;
    const lyTo = shift(to).endsWith("02-29") ? `${shift(to).slice(0, 8)}28` : shift(to);
    comparison = profitAndLoss(L.accounts, L.posted, shift(from), lyTo);
    comparisonLabel = "Same period last year";
  }
  const months = monthsBetween(from, to);
  const monthly = months.length <= 13 ? monthlySeries(L.accounts, L.posted, months) : [];
  return { current, comparison, comparisonLabel, monthly };
}

export async function balanceSheetReport(ctx: Ctx, asOf: ISODate, ledger?: LedgerData) {
  const L = ledger ?? (await loadLedger(ctx.db, ctx.business.id));
  const fyStart = fyStartFor(ctx, asOf);
  const current = balanceSheet(L.accounts, L.posted, asOf, fyStart);
  const priorFyEnd = addDays(fyStart, -1);
  const prior = balanceSheet(L.accounts, L.posted, priorFyEnd, fyStartFor(ctx, priorFyEnd));
  const tb = trialBalance(L.accounts, L.posted, asOf);
  return { current, prior, priorLabel: `As of ${priorFyEnd}`, trialBalanced: tb.balanced };
}

export async function cashFlowReport(ctx: Ctx, from: ISODate, to: ISODate, ledger?: LedgerData) {
  const L = ledger ?? (await loadLedger(ctx.db, ctx.business.id));
  return cashFlowStatement(L.accounts, L.posted, from, to);
}

/** Expenses by category and by vendor, from posted lines only. */
export async function expenseReport(ctx: Ctx, from: ISODate, to: ISODate, ledger?: LedgerData) {
  const L = ledger ?? (await loadLedger(ctx.db, ctx.business.id));
  const pnl = profitAndLoss(L.accounts, L.posted, from, to);
  const vendors = await ctx.db.list("vendors", { where: [["business_id", "eq", ctx.business.id]] });
  const expenseIds = new Set(L.accounts.filter((a) => a.type === "expense").map((a) => a.id));
  const byVendor = new Map<string, number>();
  const byMonthCat = new Map<string, Map<string, number>>();
  for (const l of L.posted) {
    if (!expenseIds.has(l.account_id) || l.entry_date < from || l.entry_date > to) continue;
    const amt = toPaise(l.debit) - toPaise(l.credit);
    const key = l.vendor_id ?? "__none";
    byVendor.set(key, (byVendor.get(key) ?? 0) + amt);
    const acc = L.accounts.find((a) => a.id === l.account_id)!;
    const m = l.entry_date.slice(0, 7);
    const cat = acc.category ?? "other";
    if (!byMonthCat.has(m)) byMonthCat.set(m, new Map());
    byMonthCat.get(m)!.set(cat, (byMonthCat.get(m)!.get(cat) ?? 0) + amt);
  }
  const vendorRows = [...byVendor.entries()]
    .map(([id, p]) => ({ id: id === "__none" ? "none" : id, vendor: id === "__none" ? "Unassigned (no vendor)" : (vendors.find((v) => v.id === id)?.name ?? "Unknown"), amount: fromPaise(p) }))
    .filter((r) => r.amount !== 0)
    .sort((a, b) => b.amount - a.amount);
  const categories = [
    ...(pnl.totalCogs ? [{ category: "cogs" as const, label: CATEGORY_LABELS.cogs, amount: pnl.totalCogs }] : []),
    ...pnl.expensesByCategory.map((c) => ({ ...c, label: CATEGORY_LABELS[c.category] })),
  ].sort((a, b) => b.amount - a.amount);
  return { total: pnl.totalSpend, categories, accounts: [...pnl.cogs, ...pnl.expenses], vendors: vendorRows };
}

export async function revenueReport(ctx: Ctx, from: ISODate, to: ISODate, ledger?: LedgerData) {
  const L = ledger ?? (await loadLedger(ctx.db, ctx.business.id));
  const pnl = profitAndLoss(L.accounts, L.posted, from, to);
  const customers = await ctx.db.list("customers", { where: [["business_id", "eq", ctx.business.id]] });
  const revenueIds = new Set(L.accounts.filter((a) => a.type === "revenue").map((a) => a.id));
  const byCustomer = new Map<string, number>();
  for (const l of L.posted) {
    if (!revenueIds.has(l.account_id) || l.entry_date < from || l.entry_date > to) continue;
    const key = l.customer_id ?? "__none";
    byCustomer.set(key, (byCustomer.get(key) ?? 0) + toPaise(l.credit) - toPaise(l.debit));
  }
  const customerRows = [...byCustomer.entries()]
    .map(([id, p]) => ({ id: id === "__none" ? "none" : id, customer: id === "__none" ? "Other income (no customer)" : (customers.find((c) => c.id === id)?.name ?? "Unknown"), amount: fromPaise(p) }))
    .filter((r) => r.amount !== 0)
    .sort((a, b) => b.amount - a.amount);
  const monthly = monthlySeries(L.accounts, L.posted, monthsBetween(from, to).slice(-24));
  return { total: pnl.totalRevenue, accounts: pnl.revenue, customers: customerRows, monthly };
}

export async function agingReport(ctx: Ctx, direction: "sales" | "purchase") {
  const open = await openInvoices(ctx, direction);
  const buckets = new Map<string, number>();
  for (const i of open) buckets.set(i.bucket, (buckets.get(i.bucket) ?? 0) + toPaise(i.outstanding));
  const total = fromPaise(open.reduce((s, i) => s + toPaise(i.outstanding), 0));
  const byParty = new Map<string, { name: string; amount: number; overdue: number; count: number }>();
  for (const i of open) {
    const cur = byParty.get(i.counterparty_name) ?? { name: i.counterparty_name, amount: 0, overdue: 0, count: 0 };
    cur.amount = fromPaise(toPaise(cur.amount) + toPaise(i.outstanding));
    if (i.overdue) cur.overdue = fromPaise(toPaise(cur.overdue) + toPaise(i.outstanding));
    cur.count++;
    byParty.set(i.counterparty_name, cur);
  }
  return {
    invoices: open,
    total,
    overdue: fromPaise(open.filter((i) => i.overdue).reduce((s, i) => s + toPaise(i.outstanding), 0)),
    buckets: [...buckets.entries()].map(([label, p]) => ({ label, amount: fromPaise(p) })),
    parties: [...byParty.values()].sort((a, b) => b.amount - a.amount),
  };
}

// ---------- CSV export ----------
function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "number" ? v.toFixed(2) : String(v);
  // Neutralise spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(s) && typeof v !== "number") s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: unknown[][]): string {
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

export async function reportCsv(ctx: Ctx, type: ReportType, from: ISODate, to: ISODate): Promise<string> {
  const head = [[`${ctx.business.name} — ${REPORT_LABELS[type]}`], [`Period: ${from} to ${to}`], [`Generated from posted journal entries by FinanceOS on ${ctx.today}`], []];
  switch (type) {
    case "pnl": {
      const { current, comparison, comparisonLabel } = await pnlReport(ctx, from, to);
      const rows: unknown[][] = [["Section", "Code", "Account", "Amount", comparisonLabel || ""]];
      const cmp = (id: string, list?: { accountId: string; amount: number }[]) => list?.find((x) => x.accountId === id)?.amount ?? (comparison ? 0 : "");
      for (const r of current.revenue) rows.push(["Revenue", r.code, r.name, r.amount, cmp(r.accountId, comparison?.revenue)]);
      rows.push(["Total revenue", "", "", current.totalRevenue, comparison?.totalRevenue ?? ""]);
      for (const r of current.cogs) rows.push(["Cost of goods sold", r.code, r.name, r.amount, cmp(r.accountId, comparison?.cogs)]);
      rows.push(["Gross profit", "", "", current.grossProfit, comparison?.grossProfit ?? ""]);
      for (const r of current.expenses) rows.push(["Operating expenses", r.code, r.name, r.amount, cmp(r.accountId, comparison?.expenses)]);
      rows.push(["Total operating expenses", "", "", current.totalExpenses, comparison?.totalExpenses ?? ""]);
      rows.push(["Net profit", "", "", current.netProfit, comparison?.netProfit ?? ""]);
      return toCsv([...head, ...rows]);
    }
    case "balance-sheet": {
      const { current } = await balanceSheetReport(ctx, to);
      const rows: unknown[][] = [["Section", "Code", "Account", "Amount"]];
      for (const r of current.assets) rows.push(["Assets", r.code, r.name, r.amount]);
      rows.push(["Total assets", "", "", current.totalAssets]);
      for (const r of current.liabilities) rows.push(["Liabilities", r.code, r.name, r.amount]);
      rows.push(["Total liabilities", "", "", current.totalLiabilities]);
      for (const r of current.equity) rows.push(["Equity", r.code, r.name, r.amount]);
      rows.push(["Equity", "", "Retained earnings (prior years)", current.retainedEarningsFromPriorYears]);
      rows.push(["Equity", "", "Current year earnings", current.currentYearEarnings]);
      rows.push(["Total equity", "", "", current.totalEquity]);
      rows.push(["Liabilities + equity", "", "", fromPaise(toPaise(current.totalLiabilities) + toPaise(current.totalEquity))]);
      rows.push(["Difference (must be 0)", "", "", current.difference]);
      return toCsv([[`${ctx.business.name} — Balance Sheet as of ${to}`], [], ...rows]);
    }
    case "cash-flow": {
      const cf = await cashFlowReport(ctx, from, to);
      const rows: unknown[][] = [["Activity", "Code", "Account", "Amount"], ["Opening cash & bank", "", "", cf.openingCash]];
      for (const s of cf.sections) {
        for (const l of s.lines) rows.push([s.activity, l.code, l.name, l.amount]);
        rows.push([`Net cash from ${s.activity} activities`, "", "", s.total]);
      }
      rows.push(["Net change in cash", "", "", cf.netChange], ["Closing cash & bank", "", "", cf.closingCash]);
      return toCsv([...head, ...rows]);
    }
    case "expenses": {
      const r = await expenseReport(ctx, from, to);
      const rows: unknown[][] = [["Category", "Amount"], ...r.categories.map((c) => [c.label, c.amount]), ["Total", r.total], [], ["Vendor", "Amount"], ...r.vendors.map((v) => [v.vendor, v.amount])];
      return toCsv([...head, ...rows]);
    }
    case "revenue": {
      const r = await revenueReport(ctx, from, to);
      const rows: unknown[][] = [["Customer", "Amount"], ...r.customers.map((c) => [c.customer, c.amount]), ["Total", r.total]];
      return toCsv([...head, ...rows]);
    }
    case "receivables":
    case "payables": {
      const r = await agingReport(ctx, type === "receivables" ? "sales" : "purchase");
      const rows: unknown[][] = [
        [type === "receivables" ? "Customer" : "Vendor", "Invoice", "Invoice date", "Due date", "Total", "Paid", "Outstanding", "Days overdue", "Bucket"],
        ...r.invoices.map((i) => [i.counterparty_name, i.invoice_number, i.invoice_date, i.due_date, i.total, i.amount_paid, i.outstanding, Math.max(0, i.daysOverdue), i.bucket]),
        ["Total", "", "", "", "", "", r.total],
      ];
      return toCsv([[`${ctx.business.name} — ${REPORT_LABELS[type]} as of ${ctx.today}`], [], ...rows]);
    }
    case "trial-balance": {
      const L = await loadLedger(ctx.db, ctx.business.id);
      const tb = trialBalance(L.accounts, L.posted, to);
      const rows: unknown[][] = [["Code", "Account", "Debit", "Credit"]];
      for (const r of tb.rows) {
        const net = toPaise(r.debit) - toPaise(r.credit);
        rows.push([r.account.code, r.account.name, net > 0 ? fromPaise(net) : "", net < 0 ? fromPaise(-net) : ""]);
      }
      rows.push(["", "Total", tb.totalDebit, tb.totalCredit]);
      return toCsv([[`${ctx.business.name} — Trial balance as of ${to}`], [], ...rows]);
    }
  }
}
