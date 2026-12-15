import "server-only";
import { createHash } from "node:crypto";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import { getAdminStore } from "@/lib/auth/session";
import type { CloseTaskRow, MonthlyCloseRow } from "@/lib/db/schema";
import type { Store } from "@/lib/db/store";
import { balanceSheet, profitAndLoss, trialBalance } from "@/lib/accounting/engine";
import { financialYear, lastDayOfMonth, makeDate, monthLabel } from "@/lib/dates";
import { loadLedger } from "./accounting";
import { audit, notifyBusinessMembers, notifyUsers } from "./audit";
import { getEngagement, ServiceError } from "./engagements";

/**
 * Monthly finance close. Twelve steps per client and month. Automatic steps are evaluated
 * deterministically from the records every time the close is viewed and again at the moment
 * of closing; manual steps are signed off by a person. A month can only be closed when every
 * mandatory step is resolved, and once closed no entry dated in that month can be posted.
 */

type Ctx = Pick<BusinessContext, "db" | "business" | "user" | "today" | "can" | "via" | "role" | "caFirm">;

export interface StepDef {
  step: number;
  key: string;
  title: string;
  check: "auto" | "manual" | "workflow";
  help: string;
}

export const CLOSE_STEPS: StepDef[] = [
  { step: 1, key: "sales_invoices", title: "Collect sales invoices", check: "manual", help: "Confirm every sales invoice for the month has been uploaded and approved." },
  { step: 2, key: "purchase_invoices", title: "Collect purchase invoices and expenses", check: "manual", help: "Confirm purchase invoices, bills and expense receipts are in." },
  { step: 3, key: "bank_import", title: "Import bank statements", check: "auto", help: "Every bank account has statement lines dated in the month." },
  { step: 4, key: "bank_reconcile", title: "Reconcile bank transactions", check: "auto", help: "No unmatched bank lines dated in the month." },
  { step: 5, key: "ar_ap_review", title: "Review accounts receivable and payable", check: "manual", help: "Review open invoices and aging; chase or write off as needed." },
  { step: 6, key: "unclassified", title: "Review unclassified transactions", check: "auto", help: "No draft or unapproved journal entries dated in the month." },
  { step: 7, key: "missing_documents", title: "Identify missing documents", check: "auto", help: "No documents waiting for review and no open client requests." },
  { step: 8, key: "draft_statements", title: "Prepare draft financial statements", check: "manual", help: "Review the P&L and balance sheet for the month; figures are recorded with the sign-off." },
  { step: 9, key: "exceptions", title: "Resolve exceptions", check: "auto", help: "Trial balance and balance sheet balance; no possible duplicate bank lines left." },
  { step: 10, key: "submit_review", title: "Submit the close for review", check: "workflow", help: "Locks in the figures that the reviewer sees." },
  { step: 11, key: "ca_review", title: "Obtain required CA review", check: "workflow", help: "The assigned CA partner approves the close (if the plan requires it)." },
  { step: 12, key: "close_month", title: "Mark the month closed", check: "workflow", help: "Locks the month: no entry dated in it can be posted afterwards." },
];

export const CLOSE_STATUS_LABELS: Record<MonthlyCloseRow["status"], string> = {
  open: "In progress",
  in_review: "In review",
  changes_requested: "Changes requested",
  closed: "Closed",
};

export function periodBounds(period: string) {
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (!m) throw new ServiceError("Period must look like 2026-11.");
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) throw new ServiceError("Invalid month.");
  return { from: makeDate(y, mo, 1), to: makeDate(y, mo, lastDayOfMonth(y, mo)) };
}

export { assertPeriodOpen } from "./period-lock";

export interface CheckResult {
  passed: boolean;
  detail: string;
  href?: string;
  blocking: string[];
}

export interface EvaluatedStep extends StepDef {
  task: CloseTaskRow;
  state: "done" | "pending" | "not_applicable";
  auto: CheckResult | null;
}

async function fingerprint(db: Store, businessId: string, to: string, fyStartMonth: number) {
  const ledger = await loadLedger(db, businessId);
  const tb = trialBalance(ledger.accounts, ledger.posted, to);
  const fy = financialYear(to, fyStartMonth);
  const bs = balanceSheet(ledger.accounts, ledger.posted, to, fy.from);
  const material = tb.rows.map((r) => [r.account.code, r.debit, r.credit]);
  const hash = createHash("sha256").update(JSON.stringify(material)).digest("hex").slice(0, 16);
  return { hash, ledger, tb, bs };
}

/** Deterministic automatic checks for one month. */
export async function runAutoChecks(ctx: Pick<Ctx, "db" | "business">, period: string): Promise<Record<string, CheckResult>> {
  const { from, to } = periodBounds(period);
  const db = ctx.db;
  const bid = ctx.business.id;
  const [banks, txns, docs, entries, requests] = await Promise.all([
    db.list("bank_accounts", { where: [["business_id", "eq", bid]] }),
    db.list("bank_transactions", { where: [["business_id", "eq", bid], ["txn_date", "gte", from], ["txn_date", "lte", to]] }),
    db.list("documents", { where: [["business_id", "eq", bid], ["status", "in", ["uploaded", "processing", "needs_review"]]] }),
    db.list("journal_entries", { where: [["business_id", "eq", bid], ["entry_date", "gte", from], ["entry_date", "lte", to], ["status", "in", ["draft", "pending_approval"]]] }),
    db.list("document_requests", { where: [["business_id", "eq", bid], ["status", "in", ["open", "responded"]]] }),
  ]);
  const withoutLines = banks.filter((b) => !txns.some((t) => t.bank_account_id === b.id));
  const unmatched = txns.filter((t) => t.status === "unmatched");
  const dupes = unmatched.filter((t) => t.possible_duplicate_of);
  const { tb, bs } = await fingerprint(db, bid, to, ctx.business.financial_year_start_month);
  const q = `from=${from}&to=${to}`;
  return {
    bank_import: {
      passed: banks.length > 0 && withoutLines.length === 0,
      detail: !banks.length ? "No bank account set up" : withoutLines.length ? `No statement lines for ${withoutLines.map((b) => b.name).join(", ")}` : `${txns.length} statement line${txns.length === 1 ? "" : "s"} across ${banks.length} account${banks.length === 1 ? "" : "s"}`,
      href: "/reconciliation",
      blocking: !banks.length ? ["Add a bank account"] : withoutLines.map((b) => `Import the ${monthLabel(period)} statement for ${b.name}`),
    },
    bank_reconcile: {
      passed: txns.length > 0 && unmatched.length === 0,
      detail: txns.length ? `${txns.length - unmatched.length} of ${txns.length} lines matched or excluded` : "Nothing to reconcile yet",
      href: "/reconciliation",
      blocking: unmatched.length ? [`${unmatched.length} unmatched bank line${unmatched.length === 1 ? "" : "s"}`] : txns.length ? [] : ["Import the bank statement first"],
    },
    unclassified: {
      passed: entries.length === 0,
      detail: entries.length ? `${entries.length} entr${entries.length === 1 ? "y" : "ies"} not yet approved` : "Every entry in the month is approved",
      href: `/accounting?tab=journal&status=pending_approval&${q}`,
      blocking: entries.length ? [`${entries.length} draft or pending entr${entries.length === 1 ? "y" : "ies"} dated in the month`] : [],
    },
    missing_documents: {
      passed: docs.length === 0 && requests.length === 0,
      detail: `${docs.length} document${docs.length === 1 ? "" : "s"} awaiting review · ${requests.length} open request${requests.length === 1 ? "" : "s"}`,
      href: docs.length ? "/documents?status=needs_review" : "/requests",
      blocking: [...(docs.length ? [`${docs.length} document${docs.length === 1 ? "" : "s"} still to review`] : []), ...(requests.length ? [`${requests.length} client request${requests.length === 1 ? "" : "s"} unresolved`] : [])],
    },
    exceptions: {
      passed: tb.balanced && bs.balanced && dupes.length === 0,
      detail: `Trial balance ${tb.balanced ? "balances" : "does NOT balance"} · balance sheet ${bs.balanced ? "balances" : `off by ₹${bs.difference}`} · ${dupes.length} possible duplicate${dupes.length === 1 ? "" : "s"}`,
      href: "/reconciliation",
      blocking: [...(tb.balanced ? [] : ["Trial balance does not balance"]), ...(bs.balanced ? [] : ["Balance sheet does not balance"]), ...(dupes.length ? [`${dupes.length} possible duplicate bank line${dupes.length === 1 ? "" : "s"}`] : [])],
    },
  };
}

export async function listCloses(ctx: Pick<Ctx, "db" | "business">) {
  const closes = await ctx.db.list("monthly_closes", { where: [["business_id", "eq", ctx.business.id]], order: [["period", "desc"]] });
  // Use the same evaluation as the detail view, so automatic steps count the same way in both.
  return Promise.all(
    closes.map(async (c) => {
      const ev = await evaluateClose(ctx, c.id);
      return { close: c, total: ev.total, resolved: ev.resolved, pct: ev.pct };
    }),
  );
}

export async function getClose(ctx: Pick<Ctx, "db" | "business">, closeId: string) {
  const close = await ctx.db.getById("monthly_closes", closeId);
  if (!close || close.business_id !== ctx.business.id) throw new ServiceError("Monthly close not found.");
  return close;
}

export async function startClose(ctx: Ctx, period: string) {
  if (!ctx.can("edit")) throw new PermissionError("Your role cannot start a monthly close.");
  const { to } = periodBounds(period);
  if (to > ctx.today && period !== ctx.today.slice(0, 7)) throw new ServiceError("You can't start a close for a future month.");
  const existing = await ctx.db.findOne("monthly_closes", [["business_id", "eq", ctx.business.id], ["period", "eq", period]]);
  if (existing) return existing;
  const engagement = await getEngagement(ctx.db, ctx.business.id);
  const [close] = await ctx.db.insert("monthly_closes", {
    business_id: ctx.business.id,
    period,
    status: "open",
    assigned_to: engagement?.assigned_operator_id ?? ctx.user.id,
    requires_ca_review: engagement?.close_requires_ca_review ?? false,
    submitted_by: null,
    submitted_at: null,
    review_id: null,
    closed_by: null,
    closed_at: null,
    reopened_reason: null,
    snapshot: null,
    is_synthetic: ctx.business.is_demo,
  });
  await ctx.db.insert(
    "close_tasks",
    CLOSE_STEPS.map((s) => ({
      business_id: ctx.business.id,
      close_id: close.id,
      step: s.step,
      key: s.key,
      title: s.title,
      mandatory: true,
      check_type: s.check,
      status: s.key === "ca_review" && !close.requires_ca_review ? ("not_applicable" as const) : ("pending" as const),
      completed_by: null,
      completed_at: null,
      note: s.key === "ca_review" && !close.requires_ca_review ? "Not required by the service plan" : null,
    })),
  );
  await audit(ctx, { action: "close.started", entityType: "monthly_close", entityId: close.id, summary: `Monthly close started for ${monthLabel(period, true)}` });
  return close;
}

/** The close with every step evaluated now. */
export async function evaluateClose(ctx: Pick<Ctx, "db" | "business">, closeId: string) {
  const close = await getClose(ctx, closeId);
  const tasks = await ctx.db.list("close_tasks", { where: [["close_id", "eq", close.id]], order: [["step", "asc"]] });
  const checks = close.status === "closed" ? null : await runAutoChecks(ctx, close.period);
  const steps: EvaluatedStep[] = CLOSE_STEPS.map((def) => {
    const task = tasks.find((t) => t.key === def.key)!;
    const auto = def.check === "auto" ? (checks?.[def.key] ?? null) : null;
    let state: EvaluatedStep["state"] = task.status === "not_applicable" ? "not_applicable" : task.status === "done" ? "done" : "pending";
    // Automatic steps are live: they pass or fail on the records, until the month is closed.
    if (def.check === "auto" && close.status !== "closed" && task.status !== "not_applicable") state = auto?.passed ? "done" : "pending";
    return { ...def, task, state, auto };
  });
  const resolved = steps.filter((s) => s.state !== "pending").length;
  const issues = steps.filter((s) => s.state === "pending" && s.step <= 9).flatMap((s) => (s.auto?.blocking.length ? s.auto.blocking.map((b) => `${s.title}: ${b}`) : [`${s.title}: not signed off`]));
  const review = close.review_id ? await ctx.db.getById("review_requests", close.review_id) : null;
  const admin = getAdminStore();
  const people = [...new Set([close.assigned_to, close.submitted_by, close.closed_by, ...tasks.map((t) => t.completed_by)].filter(Boolean))] as string[];
  const users = people.length ? await admin.list("users", { where: [["id", "in", people]] }) : [];
  const nameOf = (id: string | null) => (id ? (users.find((u) => u.id === id)?.full_name ?? users.find((u) => u.id === id)?.email ?? "Unknown") : null);
  return { close, steps, resolved, total: steps.length, pct: Math.round((resolved / steps.length) * 100), issues, review, nameOf: Object.fromEntries(people.map((p) => [p, nameOf(p)])) as Record<string, string | null> };
}

async function getTask(ctx: Ctx, taskId: string) {
  const task = await ctx.db.getById("close_tasks", taskId);
  if (!task || task.business_id !== ctx.business.id) throw new ServiceError("Checklist step not found.");
  const close = await getClose(ctx, task.close_id);
  return { task, close };
}

/** Sign off (or undo) a manual step. */
export async function setManualStep(ctx: Ctx, taskId: string, done: boolean, note: string | null) {
  if (!ctx.can("edit")) throw new PermissionError("Your role cannot sign off close steps.");
  const { task, close } = await getTask(ctx, taskId);
  if (task.check_type !== "manual") throw new ServiceError("This step is checked automatically or by the workflow.");
  if (close.status === "closed" || close.status === "in_review") throw new ServiceError(`The close is ${CLOSE_STATUS_LABELS[close.status].toLowerCase()}; it can't be changed now.`);
  let recorded = note?.trim() || null;
  if (done && task.key === "draft_statements") {
    // Record the statement figures that were reviewed, so the sign-off is traceable.
    const { from, to } = periodBounds(close.period);
    const ledger = await loadLedger(ctx.db, ctx.business.id);
    const pnl = profitAndLoss(ledger.accounts, ledger.posted, from, to);
    recorded = `${recorded ? `${recorded} · ` : ""}Revenue ₹${pnl.totalRevenue.toFixed(2)}, expenses ₹${pnl.totalSpend.toFixed(2)}, net ₹${pnl.netProfit.toFixed(2)} (from posted entries)`;
  }
  const [row] = await ctx.db.update("close_tasks", [["id", "eq", task.id]], done ? { status: "done", completed_by: ctx.user.id, completed_at: new Date().toISOString(), note: recorded } : { status: "pending", completed_by: null, completed_at: null, note: null });
  await audit(ctx, { action: done ? "close.step_done" : "close.step_reopened", entityType: "monthly_close", entityId: close.id, summary: `${monthLabel(close.period)} close · step ${task.step} "${task.title}" ${done ? "signed off" : "re-opened"}`, after: { note: recorded } });
  return row;
}

/** Submit the close for review: steps 1–9 must be resolved; figures are fingerprinted. */
export async function submitClose(ctx: Ctx, closeId: string) {
  if (!ctx.can("edit")) throw new PermissionError("Your role cannot submit a close.");
  const ev = await evaluateClose(ctx, closeId);
  const close = ev.close;
  if (close.status === "closed") throw new ServiceError("This month is already closed.");
  if (close.status === "in_review") throw new ServiceError("This close is already in review.");
  if (ev.issues.length) throw new ServiceError(`Resolve these first: ${ev.issues.slice(0, 4).join("; ")}${ev.issues.length > 4 ? "…" : ""}`);
  const { to } = periodBounds(close.period);
  const fp = await fingerprint(ctx.db, ctx.business.id, to, ctx.business.financial_year_start_month);
  const { from } = periodBounds(close.period);
  const pnl = profitAndLoss(fp.ledger.accounts, fp.ledger.posted, from, to);
  const snapshot = { hash: fp.hash, revenue: pnl.totalRevenue, expenses: pnl.totalSpend, netProfit: pnl.netProfit, totalAssets: fp.bs.totalAssets, asOf: to };
  let reviewId: string | null = null;
  if (close.requires_ca_review) {
    const engagement = await getEngagement(ctx.db, ctx.business.id);
    if (!engagement?.assigned_ca_firm_id) throw new ServiceError("This plan requires a CA review, but no CA partner is assigned. Ask a FinanceOS admin to assign one.");
    const { requestReview } = await import("./reviews");
    const review = await requestReview(ctx, { subjectType: "monthly_close", subjectId: close.id, firmId: engagement.assigned_ca_firm_id, title: `${monthLabel(close.period, true)} monthly close`, periodLabel: monthLabel(close.period, true), snapshot });
    reviewId = review.id;
  }
  await ctx.db.update("monthly_closes", [["id", "eq", close.id]], { status: "in_review", submitted_by: ctx.user.id, submitted_at: new Date().toISOString(), snapshot, review_id: reviewId ?? close.review_id });
  const submitTask = ev.steps.find((s) => s.key === "submit_review")!.task;
  await ctx.db.update("close_tasks", [["id", "eq", submitTask.id]], { status: "done", completed_by: ctx.user.id, completed_at: new Date().toISOString(), note: `Figures fingerprint ${fp.hash}` });
  await audit(ctx, { action: "close.submitted", entityType: "monthly_close", entityId: close.id, summary: `${monthLabel(close.period, true)} close submitted for ${close.requires_ca_review ? "CA review" : "final sign-off"}`, after: snapshot });
}

/** Called by the review service when the CA decides. */
export async function applyCloseReviewDecision(db: Store, closeId: string, decision: "approved" | "rejected" | "changes_requested", actorId: string) {
  const close = await db.getById("monthly_closes", closeId);
  if (!close) return;
  const tasks = await db.list("close_tasks", { where: [["close_id", "eq", close.id]] });
  const review = tasks.find((t) => t.key === "ca_review");
  const submit = tasks.find((t) => t.key === "submit_review");
  if (decision === "approved") {
    if (review) await db.update("close_tasks", [["id", "eq", review.id]], { status: "done", completed_by: actorId, completed_at: new Date().toISOString(), note: "Approved by the CA partner" });
  } else {
    await db.update("monthly_closes", [["id", "eq", close.id]], { status: "changes_requested" });
    if (submit) await db.update("close_tasks", [["id", "eq", submit.id]], { status: "pending", completed_by: null, completed_at: null, note: null });
  }
}

/** Mark the month closed. Every mandatory step is re-checked now, and the reviewed figures must be unchanged. */
export async function closeMonth(ctx: Ctx, closeId: string) {
  if (!ctx.can("approve") || ctx.via === "ca") throw new PermissionError("Only the FinanceOS team or the business can close the month.");
  const ev = await evaluateClose(ctx, closeId);
  const close = ev.close;
  if (close.status === "closed") throw new ServiceError("This month is already closed.");
  if (close.status !== "in_review") throw new ServiceError("Submit the close for review first.");
  const pending = ev.steps.filter((s) => s.state === "pending" && s.key !== "close_month");
  if (pending.length) throw new ServiceError(`Mandatory steps are unresolved: ${pending.map((s) => `${s.step}. ${s.title}`).join("; ")}`);
  if (close.requires_ca_review && ev.review?.status !== "approved") throw new ServiceError("The CA review has not been approved yet.");
  const { to } = periodBounds(close.period);
  const fp = await fingerprint(ctx.db, ctx.business.id, to, ctx.business.financial_year_start_month);
  const reviewedHash = (close.snapshot as { hash?: string } | null)?.hash;
  if (reviewedHash && reviewedHash !== fp.hash) {
    throw new ServiceError("The books for this month changed after the close was submitted. Re-submit so the reviewer sees the current figures.");
  }
  await ctx.db.update("monthly_closes", [["id", "eq", close.id]], { status: "closed", closed_by: ctx.user.id, closed_at: new Date().toISOString() });
  const last = ev.steps.find((s) => s.key === "close_month")!.task;
  await ctx.db.update("close_tasks", [["id", "eq", last.id]], { status: "done", completed_by: ctx.user.id, completed_at: new Date().toISOString(), note: "Month locked for posting" });
  // Persist the auto-check results as done so the closed record shows its final state.
  for (const s of ev.steps.filter((x) => x.check === "auto" && x.task.status === "pending")) {
    await ctx.db.update("close_tasks", [["id", "eq", s.task.id]], { status: "done", completed_by: ctx.user.id, completed_at: new Date().toISOString(), note: s.auto?.detail ?? null });
  }
  await audit(ctx, { action: "close.closed", entityType: "monthly_close", entityId: close.id, summary: `${monthLabel(close.period, true)} closed and locked for posting`, after: { hash: fp.hash } });
  await notifyBusinessMembers(ctx.business.id, { type: "close_completed", title: `Your books for ${monthLabel(close.period, true)} are closed`, link: "/close", dedupeKey: `close-${close.id}` }, ["owner", "admin", "accountant", "reviewer", "viewer"]);
}

export async function reopenClose(ctx: Ctx, closeId: string, reason: string) {
  if (ctx.role !== "staff_admin") throw new PermissionError("Only a FinanceOS admin can reopen a closed month.");
  if (reason.trim().length < 5) throw new ServiceError("Give a reason for reopening the month.");
  const close = await getClose(ctx, closeId);
  if (close.status !== "closed") throw new ServiceError("Only closed months can be reopened.");
  await ctx.db.update("monthly_closes", [["id", "eq", close.id]], { status: "open", closed_by: null, closed_at: null, reopened_reason: reason.trim(), snapshot: null });
  const tasks = await ctx.db.list("close_tasks", { where: [["close_id", "eq", close.id]] });
  for (const t of tasks.filter((t) => ["submit_review", "close_month", ...(close.requires_ca_review ? ["ca_review"] : [])].includes(t.key) || t.check_type === "auto")) {
    await ctx.db.update("close_tasks", [["id", "eq", t.id]], { status: "pending", completed_by: null, completed_at: null, note: null });
  }
  await audit(ctx, { action: "close.reopened", entityType: "monthly_close", entityId: close.id, summary: `${monthLabel(close.period, true)} reopened: ${reason.trim()}` });
  if (close.assigned_to) await notifyUsers([close.assigned_to], { businessId: ctx.business.id, type: "close_reopened", title: `${ctx.business.name}: ${monthLabel(close.period)} reopened`, body: reason.trim(), link: "/close" });
}
