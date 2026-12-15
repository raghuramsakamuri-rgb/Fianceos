import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { computeBalances, monthlySeries, profitAndLoss } from "@/lib/accounting/engine";
import { CATEGORY_LABELS } from "@/lib/accounting/chart-of-accounts";
import { addDays, addMonths, monthsBetween, previousPeriod, startOfMonth, type ISODate } from "@/lib/dates";
import { fromPaise, toPaise } from "@/lib/money";
import { formatEntryNumber, loadLedger } from "./accounting";
import { openInvoices } from "./invoices";
import { getReconciliationView } from "./reconciliation";
import { listBankAccounts } from "./bank";

/** Everything on /dashboard, computed from database records (posted entries only). */
export async function getDashboard(ctx: BusinessContext, period: { from: ISODate; to: ISODate }) {
  // Every query below is independent: fetch them all at once (one round-trip wait, not eight).
  const [L, [ar, ap], [recentDocs, pendingDocs, pendingEntries, tasks], recon, [firstDoc, overdueTasks, dueSoonTasks, unmatchedBank, docCount, bankCount, taskCount, caAccess, memberCount]] = await Promise.all([
    loadLedger(ctx.db, ctx.business.id),
    Promise.all([openInvoices(ctx, "sales"), openInvoices(ctx, "purchase")]),
    Promise.all([
      ctx.db.list("documents", { where: [["business_id", "eq", ctx.business.id]], order: [["created_at", "desc"]], limit: 5 }),
      ctx.db.count("documents", [["business_id", "eq", ctx.business.id], ["status", "eq", "needs_review"]]),
      ctx.db.list("journal_entries", { where: [["business_id", "eq", ctx.business.id], ["status", "eq", "pending_approval"]], order: [["entry_date", "desc"]] }),
      ctx.db.list("compliance_tasks", { where: [["business_id", "eq", ctx.business.id], ["status", "in", ["pending", "in_progress"]]], order: [["due_date", "asc"]] }),
    ]),
    listBankAccounts(ctx).then((banks) =>
      Promise.all(
        banks.map(async (b) => {
          const v = await getReconciliationView(ctx, b.id);
          return { bank: b, ...v.stats, statementClosing: v.balances.statementClosing, ledgerBalance: v.balances.ledgerBalance };
        }),
      ),
    ),
    Promise.all([
      ctx.db.list("documents", { where: [["business_id", "eq", ctx.business.id], ["status", "eq", "needs_review"]], order: [["created_at", "asc"]], limit: 1 }),
      ctx.db.count("compliance_tasks", [["business_id", "eq", ctx.business.id], ["status", "in", ["pending", "in_progress"]], ["due_date", "lt", ctx.today]]),
      ctx.db.count("compliance_tasks", [["business_id", "eq", ctx.business.id], ["status", "in", ["pending", "in_progress"]], ["due_date", "gte", ctx.today], ["due_date", "lte", addDays(ctx.today, 7)]]),
      ctx.db.count("bank_transactions", [["business_id", "eq", ctx.business.id], ["status", "eq", "unmatched"]]),
      ctx.db.count("documents", [["business_id", "eq", ctx.business.id]]),
      ctx.db.count("bank_transactions", [["business_id", "eq", ctx.business.id]]),
      ctx.db.count("compliance_tasks", [["business_id", "eq", ctx.business.id]]),
      ctx.db.count("ca_client_access", [["business_id", "eq", ctx.business.id], ["status", "eq", "active"]]),
      ctx.db.count("business_members", [["business_id", "eq", ctx.business.id]]),
    ]),
  ]);
  const pnl = profitAndLoss(L.accounts, L.posted, period.from, period.to);
  const prev = previousPeriod(period);
  const prevPnl = profitAndLoss(L.accounts, L.posted, prev.from, prev.to);

  const balances = computeBalances(L.accounts, L.posted, { to: ctx.today });
  const cash = fromPaise([...balances.values()].filter((b) => b.account.subtype === "cash" || b.account.subtype === "bank").reduce((s, b) => s + toPaise(b.balance), 0));
  // Cash at the end of the previous calendar month, for the "vs last month" delta.
  const cashPrevMonthEnd = computeBalances(L.accounts, L.posted, { to: addDays(startOfMonth(ctx.today), -1) });
  const cashLastMonth = fromPaise([...cashPrevMonthEnd.values()].filter((b) => b.account.subtype === "cash" || b.account.subtype === "bank").reduce((s, b) => s + toPaise(b.balance), 0));

  const sum = (xs: { outstanding: number }[]) => fromPaise(xs.reduce((s, x) => s + toPaise(x.outstanding), 0));

  const chartFrom = monthsBetween(period.from, period.to).length >= 6 ? period.from : addMonths(startOfMonth(period.to), -5);
  const fullSeries = monthlySeries(L.accounts, L.posted, monthsBetween(chartFrom, period.to));
  // Trim leading months with no activity (e.g. before the business started using FinanceOS).
  const firstActive = fullSeries.findIndex((m) => m.revenue || m.expenses);
  const monthly = firstActive > 0 ? fullSeries.slice(Math.min(firstActive, fullSeries.length - 3)) : fullSeries;
  const expenseBreakdown = [
    ...(pnl.totalCogs ? [{ category: "cogs", label: CATEGORY_LABELS.cogs, amount: pnl.totalCogs }] : []),
    ...pnl.expensesByCategory.map((c) => ({ category: c.category, label: CATEGORY_LABELS[c.category], amount: c.amount })),
  ].sort((a, b) => b.amount - a.amount);

  const accById = new Map(L.accounts.map((a) => [a.id, a]));
  const recentEntries = L.entries
    .filter((e) => e.status === "posted")
    .sort((a, b) => b.entry_date.localeCompare(a.entry_date) || b.entry_number - a.entry_number)
    .slice(0, 8)
    .map((e) => {
      const lines = L.lines.filter((l) => l.journal_entry_id === e.id);
      const amount = fromPaise(lines.reduce((s, l) => s + toPaise(l.debit), 0));
      // Classify for display: money in / money out / non-cash.
      const cashNet = lines.filter((l) => ["cash", "bank"].includes(accById.get(l.account_id)?.subtype ?? "")).reduce((s, l) => s + toPaise(l.debit) - toPaise(l.credit), 0);
      const main = lines.find((l) => {
        const a = accById.get(l.account_id);
        return a && (a.type === "revenue" || a.type === "expense");
      });
      return {
        id: e.id,
        number: formatEntryNumber(e.entry_number),
        date: e.entry_date,
        description: e.description,
        amount,
        direction: cashNet > 0 ? ("in" as const) : cashNet < 0 ? ("out" as const) : ("none" as const),
        account: main ? accById.get(main.account_id)?.name ?? null : null,
        synthetic: e.is_synthetic,
      };
    });

  const pendingWithTotals = pendingEntries.slice(0, 5).map((e) => ({
    ...e,
    total: fromPaise(L.lines.filter((l) => l.journal_entry_id === e.id).reduce((s, l) => s + toPaise(l.debit), 0)),
  }));


  // Daily cash & bank balance for the last 90 days (posted entries only).
  const cashIds = new Set(L.accounts.filter((a) => a.subtype === "cash" || a.subtype === "bank").map((a) => a.id));
  const seriesFrom = addDays(ctx.today, -89);
  const deltas = new Map<string, number>();
  let running = 0;
  for (const l of L.posted) {
    if (!cashIds.has(l.account_id)) continue;
    const amt = toPaise(l.debit) - toPaise(l.credit);
    if (l.entry_date < seriesFrom) running += amt;
    else if (l.entry_date <= ctx.today) deltas.set(l.entry_date, (deltas.get(l.entry_date) ?? 0) + amt);
  }
  const cashSeries: { date: string; balance: number }[] = [];
  for (let d = seriesFrom; d <= ctx.today; d = addDays(d, 1)) {
    running += deltas.get(d) ?? 0;
    cashSeries.push({ date: d, balance: fromPaise(running) });
  }
  const cashMin = cashSeries.reduce((m, p) => Math.min(m, p.balance), Infinity);

  // Action centre: everything that needs a human, with the first item to open.
  const overdueAr = ar.filter((i) => i.overdue);
  const overdueAp = ap.filter((i) => i.overdue);
  const actions = [
    { key: "documents", count: firstDoc.length ? undefined : 0, label: "document to review", plural: "documents to review", detail: "AI-extracted, waiting for your check", href: firstDoc[0] ? `/documents/${firstDoc[0].id}` : "/documents", cta: "Start review", tone: "warning" as const },
    { key: "entries", count: pendingEntries.length, label: "entry to approve", plural: "entries to approve", detail: "Prepared by the agent or your team", href: pendingEntries.length ? `/accounting/entries/${[...pendingEntries].sort((a, b) => a.entry_date.localeCompare(b.entry_date) || a.entry_number - b.entry_number)[0].id}` : "/accounting", cta: "Review", tone: "warning" as const },
    { key: "bank", count: unmatchedBank, label: "bank line to reconcile", plural: "bank lines to reconcile", detail: "Not yet matched to your books", href: "/reconciliation?view=unmatched", cta: "Reconcile", tone: "info" as const },
    { key: "ar", count: overdueAr.length, label: "overdue customer invoice", plural: "overdue customer invoices", detail: overdueAr.length ? `${overdueAr.length > 1 ? "Totalling" : "Worth"} ${fromPaise(overdueAr.reduce((s, i) => s + toPaise(i.outstanding), 0)).toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 })}` : "", href: "/accounting?tab=receivables", cta: "Follow up", tone: "danger" as const },
    { key: "ap", count: overdueAp.length, label: "overdue bill to pay", plural: "overdue bills to pay", detail: "Past their due date", href: "/accounting?tab=payables", cta: "View", tone: "danger" as const },
    { key: "compliance", count: overdueTasks + dueSoonTasks, label: overdueTasks ? "compliance deadline overdue or due this week" : "compliance deadline this week", plural: overdueTasks ? "compliance deadlines overdue or due this week" : "compliance deadlines this week", detail: overdueTasks ? `${overdueTasks} overdue` : "Due within 7 days", href: "/compliance", cta: "Open", tone: overdueTasks ? ("danger" as const) : ("warning" as const) },
  ];
  actions[0].count = pendingDocs;
  const setup = [
    { key: "documents", label: "Upload your first invoice or receipt", done: docCount > 0, href: "/documents" },
    { key: "bank", label: "Import a bank statement", done: bankCount > 0, href: "/documents" },
    { key: "team", label: "Invite your CA or a teammate", done: caAccess > 0 || memberCount > 1, href: "/settings?tab=ca" },
    { key: "compliance", label: "Set up GST & TDS deadlines", done: taskCount > 0, href: "/compliance" },
  ];

  return {
    cashSeries,
    cashMin: Number.isFinite(cashMin) ? cashMin : 0,
    actions: actions.filter((a) => (a.count ?? 0) > 0),
    setup,
    kpis: {
      revenue: pnl.totalRevenue,
      revenuePrev: prevPnl.totalRevenue,
      expenses: pnl.totalSpend,
      expensesPrev: prevPnl.totalSpend,
      netProfit: pnl.netProfit,
      netProfitPrev: prevPnl.netProfit,
      cash,
      cashLastMonth,
      receivables: sum(ar),
      receivablesOverdue: sum(ar.filter((i) => i.overdue)),
      receivablesCount: ar.length,
      payables: sum(ap),
      payablesOverdue: sum(ap.filter((i) => i.overdue)),
      payablesCount: ap.length,
    },
    monthly,
    expenseBreakdown,
    recentEntries,
    recentDocs,
    pending: { documents: pendingDocs, entries: pendingWithTotals, entriesCount: pendingEntries.length },
    reconciliation: recon,
    compliance: tasks.slice(0, 5),
    overdueCompliance: tasks.filter((t) => t.due_date < ctx.today).length,
    hasData: L.entries.length > 0,
  };
}
