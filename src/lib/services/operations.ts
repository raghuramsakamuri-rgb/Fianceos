import "server-only";
import { listAccessibleBusinesses, type BusinessAccess } from "@/lib/auth/context";
import { getAdminStore, getUserStore } from "@/lib/auth/session";
import type { PlatformStaffRow } from "@/lib/db/schema";
import { addDays, todayISO } from "@/lib/dates";
import { findOperationalExceptions } from "@/lib/agents/operations-agent";
import { uncertainFieldQueue } from "./field-review";

/**
 * Cross-client operations view for FinanceOS staff (and, filtered, for CA firms). Every count
 * is a query over real records of businesses the user can access; nothing is estimated.
 */
export async function portfolio(filter: (a: BusinessAccess) => boolean) {
  const all = (await listAccessibleBusinesses()).filter(filter);
  const ids = all.map((a) => a.business.id);
  const db = await getUserStore();
  const today = todayISO();
  if (!ids.length) return { today, accesses: all, empty: true as const };
  const inIds = ["business_id", "in", ids] as const;
  const [documents, entries, bankTxns, closes, requests, tasks, reviews, engagements, estimates] = await Promise.all([
    db.list("documents", { where: [inIds as never] }),
    db.list("journal_entries", { where: [inIds as never, ["status", "in", ["draft", "pending_approval"]]] }),
    db.list("bank_transactions", { where: [inIds as never] }),
    db.list("monthly_closes", { where: [inIds as never] }),
    db.list("document_requests", { where: [inIds as never] }),
    db.list("compliance_tasks", { where: [inIds as never] }),
    db.list("review_requests", { where: [inIds as never], order: [["created_at", "desc"]] }),
    db.list("service_engagements", { where: [inIds as never] }),
    db.list("tax_estimates", { where: [inIds as never] }),
  ]);
  const businesses = all.map((a) => a.business);
  const findings = findOperationalExceptions({ today, businesses, documents, bankTxns, closes, requests, tasks, reviews });
  const uncertain = await uncertainFieldQueue(db, ids);
  const operatorIds = [...new Set(engagements.map((e) => e.assigned_operator_id).filter(Boolean))] as string[];
  const firmIds = [...new Set(engagements.map((e) => e.assigned_ca_firm_id).filter(Boolean))] as string[];
  const admin = getAdminStore();
  const [operators, firms] = await Promise.all([
    operatorIds.length ? admin.list("users", { where: [["id", "in", operatorIds]] }) : [],
    firmIds.length ? admin.list("ca_firms", { where: [["id", "in", firmIds]] }) : [],
  ]);
  const horizon = addDays(today, 30);
  const perClient = all.map((a) => {
    const b = a.business;
    const mine = <T extends { business_id: string }>(rows: T[]) => rows.filter((x) => x.business_id === b.id);
    const e = engagements.find((x) => x.business_id === b.id) ?? null;
    const myTxns = mine(bankTxns);
    const unmatched = myTxns.filter((t) => t.status === "unmatched").length;
    const myCloses = mine(closes).sort((x, y) => y.period.localeCompare(x.period));
    return {
      access: a,
      business: b,
      engagement: e,
      operatorName: e?.assigned_operator_id ? (operators.find((u) => u.id === e.assigned_operator_id)?.full_name ?? operators.find((u) => u.id === e.assigned_operator_id)?.email ?? null) : null,
      firmName: e?.assigned_ca_firm_id ? (firms.find((f) => f.id === e.assigned_ca_firm_id)?.name ?? null) : null,
      awaitingExtraction: mine(documents).filter((d) => d.status === "uploaded" || d.status === "processing").length,
      awaitingReview: mine(documents).filter((d) => d.status === "needs_review").length,
      uncategorised: mine(entries).length,
      unmatched,
      reconciliationPct: myTxns.length ? Math.round(((myTxns.length - unmatched) / myTxns.length) * 100) : null,
      latestClose: myCloses[0] ?? null,
      lastClosed: myCloses.find((c) => c.status === "closed") ?? null,
      overdueRequests: mine(requests).filter((r) => r.status === "open" && r.due_date && r.due_date < today).length,
      openRequests: mine(requests).filter((r) => r.status === "open" || r.status === "responded").length,
      pendingReviews: mine(reviews).filter((r) => r.status === "pending").length,
      nextDeadline: mine(tasks).filter((t) => (t.status === "pending" || t.status === "in_progress") && t.due_date >= today).sort((x, y) => x.due_date.localeCompare(y.due_date))[0] ?? null,
      draftEstimates: mine(estimates).filter((x) => x.status === "draft" || x.status === "in_review" || x.status === "changes_requested").length,
      findings: findings.filter((f) => f.businessId === b.id).length,
    };
  });
  const totals = {
    activeClients: engagements.filter((e) => e.status === "active" || e.status === "onboarding").length || all.length,
    awaitingExtraction: perClient.reduce((s, c) => s + c.awaitingExtraction, 0),
    awaitingReview: perClient.reduce((s, c) => s + c.awaitingReview, 0),
    uncertainDocs: uncertain.filter((u) => u.uncertain.length).length,
    uncategorised: perClient.reduce((s, c) => s + c.uncategorised, 0),
    unmatched: perClient.reduce((s, c) => s + c.unmatched, 0),
    closesInProgress: closes.filter((c) => c.status !== "closed").length,
    overdueRequests: perClient.reduce((s, c) => s + c.overdueRequests, 0),
    awaitingCaReview: reviews.filter((r) => r.status === "pending").length,
    upcomingDeadlines: tasks.filter((t) => (t.status === "pending" || t.status === "in_progress") && t.due_date >= today && t.due_date <= horizon).length,
    exceptions: findings.length,
  };
  const deadlines = tasks
    .filter((t) => (t.status === "pending" || t.status === "in_progress") && t.due_date <= horizon)
    .sort((a, b) => a.due_date.localeCompare(b.due_date))
    .slice(0, 12)
    .map((t) => ({ task: t, business: businesses.find((b) => b.id === t.business_id)! }));
  const recentReviews = reviews.slice(0, 12).map((r) => ({ review: r, business: businesses.find((b) => b.id === r.business_id)! }));
  return { today, accesses: all, empty: false as const, perClient, totals, findings, uncertain, deadlines, recentReviews, closes, requests, documents, estimates, businesses };
}

export async function staffPortfolio() {
  return portfolio((a) => a.via === "staff");
}

export async function caPortfolio() {
  return portfolio((a) => a.via === "ca");
}

/** Service-delivery metrics for administrators (real counts over the visible clients). */
export async function serviceMetrics(staff: PlatformStaffRow) {
  const p = await staffPortfolio();
  if (p.empty) return null;
  const admin = getAdminStore();
  const staffRows = (await admin.list("platform_staff", { where: [["status", "eq", "active"]] })).filter((s) => staff.scope === "all" || s.scope === "demo");
  const users = staffRows.length ? await admin.list("users", { where: [["id", "in", staffRows.map((s) => s.user_id).filter(Boolean) as string[]]] }) : [];
  const workload = staffRows
    .filter((s) => s.role === "operator")
    .map((s) => {
      const clients = p.perClient.filter((c) => c.engagement?.assigned_operator_id === s.user_id);
      return {
        name: users.find((u) => u.id === s.user_id)?.full_name ?? users.find((u) => u.id === s.user_id)?.email ?? "Operator",
        clients: clients.length,
        openWork: clients.reduce((sum, c) => sum + c.awaitingReview + c.uncategorised + c.unmatched, 0),
        exceptions: clients.reduce((sum, c) => sum + c.findings, 0),
      };
    });
  const byStatus = { onboarding: 0, active: 0, paused: 0, ended: 0 } as Record<string, number>;
  for (const c of p.perClient) if (c.engagement) byStatus[c.engagement.status] += 1;
  const closed = p.closes.filter((c) => c.status === "closed");
  const decided = p.recentReviews.filter((r) => r.review.status !== "pending" && r.review.status !== "withdrawn");
  return {
    byStatus,
    workload,
    closesClosed: closed.length,
    closesTotal: p.closes.length,
    reviewsApproved: decided.filter((r) => r.review.status === "approved").length,
    reviewsDecided: decided.length,
    requestsOpen: p.requests.filter((r) => r.status === "open").length,
    requestsOverdue: p.totals.overdueRequests,
    documentsTotal: p.documents.length,
    documentsApproved: p.documents.filter((d) => d.status === "approved").length,
  };
}
