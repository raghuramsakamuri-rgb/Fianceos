import "server-only";
import { randomBytes } from "node:crypto";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import type { SessionUser } from "@/lib/auth/session";
import { getAdminStore, getUserStore } from "@/lib/auth/session";
import type { AccessLevel, CaFirmMemberRow, CaFirmRow, FirmRole } from "@/lib/db/schema";
import { financialYear, todayISO } from "@/lib/dates";
import { profitAndLoss } from "@/lib/accounting/engine";
import { loadLedger } from "./accounting";
import { notifyBusinessMembers, notifyUsers } from "./audit";

import { CaError } from "@/lib/errors";
import { getStaff } from "@/lib/auth/staff";
export { CaError };

function firmCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  return `CA-${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")}`;
}

/** Firms the user belongs to (active memberships) with their role. */
export async function myFirms(user: SessionUser): Promise<{ firm: CaFirmRow; membership: CaFirmMemberRow }[]> {
  const db = await getUserStore();
  const memberships = await db.list("ca_firm_members", {
    where: [
      ["user_id", "eq", user.id],
      ["status", "eq", "active"],
    ],
  });
  if (!memberships.length) return [];
  const firms = await db.list("ca_firms", { where: [["id", "in", memberships.map((m) => m.ca_firm_id)]] });
  return memberships.map((m) => ({ firm: firms.find((f) => f.id === m.ca_firm_id)!, membership: m })).filter((x) => x.firm);
}

export async function requireFirm(user: SessionUser, firmId: string, roles: FirmRole[] = ["firm_admin", "accountant", "reviewer"]) {
  const firms = await myFirms(user);
  const f = firms.find((x) => x.firm.id === firmId);
  if (!f || !roles.includes(f.membership.role)) throw new PermissionError("You are not a member of this CA firm with the required role.");
  return f;
}

export async function createFirm(user: SessionUser, input: { name: string; email: string; registrationNumber: string | null; phone: string | null }) {
  // FinanceOS staff work with CA firms; they must not become one (it would give them a firm's view of clients).
  if (await getStaff()) throw new PermissionError("FinanceOS staff cannot create a CA firm.");
  const db = await getUserStore();
  const [firm] = await db.insert("ca_firms", {
    name: input.name,
    firm_code: firmCode(),
    registration_number: input.registrationNumber,
    email: input.email.toLowerCase(),
    phone: input.phone,
    created_by: user.id,
  });
  // Supabase: a trigger adds the creator as firm_admin; locally we do it here.
  if (db.kind === "local") {
    await db.insert("ca_firm_members", { ca_firm_id: firm.id, user_id: user.id, invited_email: null, role: "firm_admin", status: "active" });
  }
  return firm;
}

export async function listFirmMembers(user: SessionUser, firmId: string) {
  await requireFirm(user, firmId);
  const db = await getUserStore();
  const members = await db.list("ca_firm_members", { where: [["ca_firm_id", "eq", firmId]] });
  const ids = members.map((m) => m.user_id).filter(Boolean) as string[];
  const users = ids.length ? await getAdminStore().list("users", { where: [["id", "in", ids]] }) : [];
  return members.map((m) => ({ ...m, user: users.find((u) => u.id === m.user_id) ?? null }));
}

export async function inviteFirmMember(user: SessionUser, firmId: string, email: string, role: FirmRole) {
  const { firm } = await requireFirm(user, firmId, ["firm_admin"]);
  const db = await getUserStore();
  const normalized = email.trim().toLowerCase();
  const existingUser = await getAdminStore().findOne("users", [["email", "eq", normalized]]);
  const members = await db.list("ca_firm_members", { where: [["ca_firm_id", "eq", firmId]] });
  if (members.some((m) => m.invited_email === normalized || (existingUser && m.user_id === existingUser.id))) {
    throw new CaError("That person is already in the firm or invited.");
  }
  await db.insert("ca_firm_members", {
    ca_firm_id: firmId,
    user_id: existingUser?.id ?? null,
    invited_email: existingUser ? null : normalized,
    role,
    status: existingUser ? "active" : "invited",
  });
  if (existingUser) {
    await notifyUsers([existingUser.id], { businessId: null, type: "firm_invite", title: `You joined ${firm.name}`, body: `Role: ${role.replace("_", " ")}`, link: "/ca-portal" });
  }
}

/**
 * A CA firm asks a business for access, identified by the business email. The response is
 * identical whether or not such a business exists (no account enumeration). Access only
 * becomes active once an owner/admin of the business approves it.
 */
export async function requestClientAccess(user: SessionUser, firmId: string, businessEmail: string, level: AccessLevel) {
  const { firm } = await requireFirm(user, firmId, ["firm_admin", "accountant"]);
  const admin = getAdminStore();
  const business = await admin.findOne("businesses", [["business_email", "eq", businessEmail.trim().toLowerCase()]]);
  if (!business) return;
  const existing = await admin.findOne("ca_client_access", [
    ["ca_firm_id", "eq", firmId],
    ["business_id", "eq", business.id],
  ]);
  if (existing && (existing.status === "active" || existing.status === "requested")) return;
  if (existing) {
    await admin.update("ca_client_access", [["id", "eq", existing.id]], { status: "requested", access_level: level, requested_by: user.id, granted_by: null, granted_at: null });
  } else {
    await admin.insert("ca_client_access", {
      ca_firm_id: firmId,
      business_id: business.id,
      access_level: level,
      status: "requested",
      requested_by: user.id,
      granted_by: null,
      granted_at: null,
    });
  }
  await notifyBusinessMembers(
    business.id,
    {
      type: "ca_access_request",
      title: `${firm.name} requested access to your books`,
      body: `Requested level: ${level}. Approve or decline in Settings → CA access.`,
      link: "/settings?tab=ca",
      dedupeKey: `ca-request-${firmId}-${business.id}-${Date.now()}`,
    },
    ["owner", "admin"],
  );
}

/** Business side: grant a firm access using its firm code. */
export async function grantAccessByCode(ctx: BusinessContext, code: string, level: AccessLevel) {
  if (!ctx.can("manage")) throw new PermissionError("Only owners and admins can grant CA access.");
  const admin = getAdminStore();
  const firm = await admin.findOne("ca_firms", [["firm_code", "eq", code.trim().toUpperCase()]]);
  if (!firm) throw new CaError("No CA firm found with that code.");
  const existing = await ctx.db.findOne("ca_client_access", [
    ["ca_firm_id", "eq", firm.id],
    ["business_id", "eq", ctx.business.id],
  ]);
  const now = new Date().toISOString();
  if (existing) {
    await ctx.db.update("ca_client_access", [["id", "eq", existing.id]], { status: "active", access_level: level, granted_by: ctx.user.id, granted_at: now });
  } else {
    await ctx.db.insert("ca_client_access", {
      ca_firm_id: firm.id,
      business_id: ctx.business.id,
      access_level: level,
      status: "active",
      requested_by: null,
      granted_by: ctx.user.id,
      granted_at: now,
    });
  }
  await ctx.db.insert("audit_logs", {
    business_id: ctx.business.id,
    actor_id: ctx.user.id,
    actor_type: "user",
    action: "ca_access.granted",
    entity_type: "ca_firm",
    entity_id: firm.id,
    summary: `Granted ${level} access to CA firm ${firm.name}`,
    before: null,
    after: { level },
    metadata: null,
  });
  const firmMembers = await admin.list("ca_firm_members", { where: [["ca_firm_id", "eq", firm.id], ["status", "eq", "active"]] });
  await notifyUsers(
    firmMembers.map((m) => m.user_id!).filter(Boolean),
    { businessId: ctx.business.id, type: "ca_access_granted", title: `${ctx.business.name} granted your firm access`, body: `Access level: ${level}`, link: "/ca-portal" },
  );
  return firm;
}

export async function listCaAccess(ctx: BusinessContext) {
  const rows = await ctx.db.list("ca_client_access", { where: [["business_id", "eq", ctx.business.id]] });
  const firms = rows.length ? await getAdminStore().list("ca_firms", { where: [["id", "in", rows.map((r) => r.ca_firm_id)]] }) : [];
  return rows.map((r) => ({ ...r, firm: firms.find((f) => f.id === r.ca_firm_id) ?? null }));
}

export async function respondToAccess(ctx: BusinessContext, accessId: string, decision: "approve" | "decline" | "revoke", level?: AccessLevel) {
  if (!ctx.can("manage")) throw new PermissionError("Only owners and admins can manage CA access.");
  const row = await ctx.db.getById("ca_client_access", accessId);
  if (!row || row.business_id !== ctx.business.id) throw new CaError("Access record not found.");
  const patch =
    decision === "approve"
      ? { status: "active" as const, access_level: level ?? row.access_level, granted_by: ctx.user.id, granted_at: new Date().toISOString() }
      : { status: decision === "decline" ? ("declined" as const) : ("revoked" as const) };
  await ctx.db.update("ca_client_access", [["id", "eq", row.id]], patch);
  await ctx.db.insert("audit_logs", {
    business_id: ctx.business.id,
    actor_id: ctx.user.id,
    actor_type: "user",
    action: `ca_access.${decision}d`,
    entity_type: "ca_client_access",
    entity_id: row.id,
    summary: `CA access ${decision === "approve" ? "approved" : decision === "decline" ? "declined" : "revoked"}`,
    before: { status: row.status },
    after: patch,
    metadata: null,
  });
}

/** Per-client summary for the multi-client CA dashboard. */
export async function clientSummaries(user: SessionUser, firmId: string) {
  await requireFirm(user, firmId);
  const db = await getUserStore();
  const grants = await db.list("ca_client_access", { where: [["ca_firm_id", "eq", firmId]] });
  const active = grants.filter((g) => g.status === "active");
  const businesses = active.length ? await db.list("businesses", { where: [["id", "in", active.map((g) => g.business_id)]] }) : [];
  const today = todayISO();
  const summaries = [];
  for (const g of active) {
    const b = businesses.find((x) => x.id === g.business_id);
    if (!b) continue;
    const [docs, entries, bankUnmatched, tasks, ledger, lastAudit] = await Promise.all([
      db.count("documents", [["business_id", "eq", b.id], ["status", "eq", "needs_review"]]),
      db.count("journal_entries", [["business_id", "eq", b.id], ["status", "eq", "pending_approval"]]),
      db.count("bank_transactions", [["business_id", "eq", b.id], ["status", "eq", "unmatched"]]),
      db.list("compliance_tasks", { where: [["business_id", "eq", b.id], ["status", "in", ["pending", "in_progress"]]] }),
      loadLedger(db, b.id),
      db.list("audit_logs", { where: [["business_id", "eq", b.id]], order: [["created_at", "desc"]], limit: 1 }),
    ]);
    const fy = financialYear(today, b.financial_year_start_month);
    const pnl = profitAndLoss(ledger.accounts, ledger.posted, fy.from, today);
    const totalBank = await db.count("bank_transactions", [["business_id", "eq", b.id]]);
    summaries.push({
      access: g,
      business: b,
      pendingDocuments: docs,
      pendingEntries: entries,
      unmatchedBank: bankUnmatched,
      reconciliationProgress: totalBank ? Math.round(((totalBank - bankUnmatched) / totalBank) * 100) : null,
      overdueTasks: tasks.filter((t) => t.due_date < today).length,
      nextTask: tasks.filter((t) => t.due_date >= today).sort((a, z) => a.due_date.localeCompare(z.due_date))[0] ?? null,
      revenueFy: pnl.totalRevenue,
      netProfitFy: pnl.netProfit,
      fyLabel: fy.label,
      lastActivity: lastAudit[0]?.created_at ?? null,
    });
  }
  return { summaries, requests: grants.filter((g) => g.status === "requested") };
}

/** Pending journal entries across all clients that this firm can approve. */
export async function reviewQueue(user: SessionUser, firmId: string) {
  await requireFirm(user, firmId);
  const db = await getUserStore();
  const grants = (await db.list("ca_client_access", { where: [["ca_firm_id", "eq", firmId], ["status", "eq", "active"]] })).filter((g) => g.access_level !== "read");
  if (!grants.length) return [];
  const ids = grants.map((g) => g.business_id);
  const [entries, businesses] = await Promise.all([
    db.list("journal_entries", { where: [["business_id", "in", ids], ["status", "eq", "pending_approval"]], order: [["entry_date", "asc"]] }),
    db.list("businesses", { where: [["id", "in", ids]] }),
  ]);
  const lines = entries.length ? await db.list("journal_entry_lines", { where: [["journal_entry_id", "in", entries.map((e) => e.id)]] }) : [];
  return entries.map((e) => ({
    entry: e,
    business: businesses.find((b) => b.id === e.business_id)!,
    total: lines.filter((l) => l.journal_entry_id === e.id).reduce((s, l) => s + Number(l.debit), 0),
  }));
}

export async function createDocumentRequest(user: SessionUser, firmId: string, input: { businessId: string; title: string; description: string | null; dueDate: string | null }) {
  const { firm } = await requireFirm(user, firmId, ["firm_admin", "accountant"]);
  const db = await getUserStore();
  const grant = await db.findOne("ca_client_access", [
    ["ca_firm_id", "eq", firmId],
    ["business_id", "eq", input.businessId],
    ["status", "eq", "active"],
  ]);
  if (!grant) throw new PermissionError("Your firm does not have access to this business.");
  await db.insert("document_requests", {
    business_id: input.businessId,
    ca_firm_id: firmId,
    requested_by: user.id,
    title: input.title,
    description: input.description,
    due_date: input.dueDate,
    status: "open",
    fulfilled_document_id: null,
    request_type: "document",
    requester_role: "ca",
  });
  await notifyBusinessMembers(input.businessId, {
    type: "document_request",
    title: `${firm.name} requested: ${input.title}`,
    body: input.description ?? (input.dueDate ? `Due ${input.dueDate}` : null),
    link: "/documents",
    dedupeKey: `docreq-${firmId}-${input.businessId}-${input.title}-${input.dueDate}`,
  });
}

export async function listDocumentRequests(ctx: Pick<BusinessContext, "db" | "business">) {
  const rows = await ctx.db.list("document_requests", { where: [["business_id", "eq", ctx.business.id]], order: [["created_at", "desc"]] });
  const firmIds = [...new Set(rows.map((r) => r.ca_firm_id).filter(Boolean))] as string[];
  const firms = firmIds.length ? await getAdminStore().list("ca_firms", { where: [["id", "in", firmIds]] }) : [];
  return rows.map((r) => ({ ...r, firm: firms.find((f) => f.id === r.ca_firm_id) ?? null }));
}

export async function firmDocumentRequests(user: SessionUser, firmId: string) {
  await requireFirm(user, firmId);
  const db = await getUserStore();
  return db.list("document_requests", { where: [["ca_firm_id", "eq", firmId]], order: [["created_at", "desc"]] });
}
