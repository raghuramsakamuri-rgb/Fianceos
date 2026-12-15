import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import { getAdminStore, type SessionUser } from "@/lib/auth/session";
import type { BusinessRow, EngagementStatus, OnboardingStatus, PlatformStaffRow, ServiceEngagementRow, ServicePlanRow, StaffRole } from "@/lib/db/schema";
import type { Store } from "@/lib/db/store";
import { todayISO } from "@/lib/dates";
import { audit, notifyUsers } from "./audit";
import { createBusiness, type BusinessInput } from "./businesses";

import { ServiceError } from "@/lib/errors";
export { ServiceError };

// ── Defaults ────────────────────────────────────────────────────────────────────────────

export const DEFAULT_PLANS: Omit<ServicePlanRow, "id" | "created_at" | "updated_at">[] = [
  {
    code: "essentials",
    name: "Essentials",
    description: "Monthly bookkeeping, bank reconciliation and a monthly close.",
    inclusions: ["Document processing and bookkeeping", "Monthly bank reconciliation", "Monthly close checklist", "Monthly financial statements (draft)", "Compliance calendar tracking"],
    exclusions: ["Advance-tax estimates", "CA review of monthly closes", "Return filing", "Payments"],
    monthly_fee: null,
    close_requires_ca_review: false,
    is_active: true,
  },
  {
    code: "growth",
    name: "Growth",
    description: "Essentials plus CA-reviewed closes and advance-tax estimates.",
    inclusions: ["Everything in Essentials", "CA partner review of every monthly close", "Quarterly advance-tax estimates (CA reviewed)", "TDS/TCS credit tracking", "GST document and reconciliation support"],
    exclusions: ["Return filing", "Payments", "Statutory audit"],
    monthly_fee: null,
    close_requires_ca_review: true,
    is_active: true,
  },
  {
    code: "complete",
    name: "Complete",
    description: "Growth plus a named CA partner for specialist matters.",
    inclusions: ["Everything in Growth", "Named CA partner for specialist questions", "Year-end financial statements support", "Tax payment history and records"],
    exclusions: ["Payments", "Statutory audit"],
    monthly_fee: null,
    close_requires_ca_review: true,
    is_active: true,
  },
];

export const DEFAULT_RESPONSIBILITIES = {
  client: [
    "Upload sales invoices, purchase invoices and bank statements by the 5th of the following month",
    "Answer FinanceOS requests for information within three working days",
    "Make every payment and approve every filing yourself — FinanceOS never executes them",
    "Tell the team about new bank accounts, registrations or changes in ownership",
  ],
  financeos: [
    "Process uploaded documents and prepare journal entries for approval",
    "Reconcile bank accounts every month",
    "Run the monthly close checklist and prepare draft financial statements",
    "Prepare advance-tax estimates for CA review",
    "Track the compliance calendar and request missing information",
  ],
  ca: [
    "Review monthly closes where the plan requires it",
    "Review tax computations before they are shared as reviewed",
    "Undertake filings, attestations and professional opinions under their own engagement with the client",
  ],
};

export const DEFAULT_EXCLUSIONS = [
  "Filing tax or GST returns (done by the CA partner under their own engagement)",
  "Making tax, vendor or salary payments",
  "Statutory audit",
  "Legal or tax opinions",
];

export const ONBOARDING_TEMPLATE: { key: string; title: string; description: string; gstOnly?: boolean }[] = [
  { key: "business_info", title: "Business and entity information", description: "Legal name, entity type, PAN, GSTIN, registered address, directors or partners." },
  { key: "prior_financials", title: "Prior financial statements", description: "Last audited or filed financial statements." },
  { key: "chart_of_accounts", title: "Chart of accounts", description: "Existing chart of accounts or ledger list, to map balances." },
  { key: "bank_statements", title: "Bank statements", description: "Statements for every bank account from the engagement start date." },
  { key: "sales_invoices", title: "Sales invoices", description: "Sales invoices for the current financial year." },
  { key: "purchase_invoices", title: "Purchase invoices", description: "Purchase invoices and expense bills for the current financial year." },
  { key: "gst_records", title: "GST records", description: "GST registration certificate and recent returns.", gstOnly: true },
  { key: "tds_info", title: "TDS information", description: "TAN, TDS returns and certificates, if the business deducts or suffers TDS." },
  { key: "prior_tax", title: "Prior tax returns and tax payment records", description: "Last income-tax return and challans for tax paid this year." },
  { key: "accounting_exports", title: "Existing accounting exports", description: "Exports from Tally, Zoho Books or spreadsheets used so far." },
  { key: "ca_authorisation", title: "CA authorisation and access permissions", description: "Client authorisation for the CA partner to review records." },
];

export const ONBOARDING_STATUS_LABELS: Record<OnboardingStatus, string> = {
  not_requested: "Not requested",
  requested: "Requested",
  received: "Received",
  under_review: "Under review",
  accepted: "Accepted",
};

export const ENGAGEMENT_STATUS_LABELS: Record<EngagementStatus, string> = {
  onboarding: "Onboarding",
  active: "Active",
  paused: "Paused",
  ended: "Ended",
};

/** Idempotently create the default service plans (FinanceOS-wide configuration). */
export async function ensureDefaultPlans(db: Store = getAdminStore()) {
  const existing = await db.list("service_plans");
  const missing = DEFAULT_PLANS.filter((p) => !existing.some((e) => e.code === p.code));
  if (missing.length) await db.insert("service_plans", missing);
  return db.list("service_plans", { order: [["created_at", "asc"]] });
}

export async function listPlans() {
  return ensureDefaultPlans();
}

// ── Staff ───────────────────────────────────────────────────────────────────────────────

export async function listStaff(staff: PlatformStaffRow) {
  const db = getAdminStore();
  const rows = await db.list("platform_staff", { order: [["created_at", "asc"]] });
  const visible = rows.filter((r) => staff.scope === "all" || r.scope === "demo");
  const ids = visible.map((r) => r.user_id).filter(Boolean) as string[];
  const users = ids.length ? await db.list("users", { where: [["id", "in", ids]] }) : [];
  return visible.map((r) => ({ ...r, user: users.find((u) => u.id === r.user_id) ?? null }));
}

export async function inviteStaff(actor: { user: SessionUser; staff: PlatformStaffRow }, input: { email: string; fullName: string | null; role: StaffRole }) {
  if (actor.staff.role !== "admin") throw new PermissionError("Only FinanceOS administrators can add staff.");
  const db = getAdminStore();
  const email = input.email.trim().toLowerCase();
  const user = await db.findOne("users", [["email", "eq", email]]);
  const clash = user ? await db.findOne("platform_staff", [["user_id", "eq", user.id]]) : await db.findOne("platform_staff", [["invited_email", "eq", email]]);
  if (clash) throw new ServiceError("That person is already on the FinanceOS team.");
  const [row] = await db.insert("platform_staff", {
    user_id: user?.id ?? null,
    invited_email: user ? null : email,
    full_name: input.fullName ?? user?.full_name ?? null,
    role: input.role,
    status: user ? "active" : "invited",
    // Demo administrators can only create demo-scoped staff.
    scope: actor.staff.scope,
    created_by: actor.user.id,
  });
  await db.insert("audit_logs", {
    business_id: null,
    actor_id: actor.user.id,
    actor_type: "user",
    action: "staff.added",
    entity_type: "platform_staff",
    entity_id: row.id,
    summary: `${email} added to the FinanceOS team as ${input.role}`,
    before: null,
    after: { role: input.role, scope: row.scope },
    metadata: null,
  });
  if (user) await notifyUsers([user.id], { businessId: null, type: "staff_added", title: "You joined the FinanceOS team", body: `Role: ${input.role}`, link: "/operations" });
  return row;
}

export async function setStaffStatus(actor: { user: SessionUser; staff: PlatformStaffRow }, staffId: string, status: "active" | "disabled") {
  if (actor.staff.role !== "admin") throw new PermissionError("Only FinanceOS administrators can change staff.");
  const db = getAdminStore();
  const row = await db.getById("platform_staff", staffId);
  if (!row || (actor.staff.scope === "demo" && row.scope !== "demo")) throw new ServiceError("Staff member not found.");
  if (row.user_id === actor.user.id) throw new ServiceError("You cannot disable your own account.");
  await db.update("platform_staff", [["id", "eq", staffId]], { status });
  await db.insert("audit_logs", {
    business_id: null,
    actor_id: actor.user.id,
    actor_type: "user",
    action: status === "disabled" ? "staff.disabled" : "staff.enabled",
    entity_type: "platform_staff",
    entity_id: staffId,
    summary: `Staff member ${row.invited_email ?? row.full_name ?? row.user_id} ${status === "disabled" ? "disabled" : "re-enabled"}`,
    before: { status: row.status },
    after: { status },
    metadata: null,
  });
}

/** Active operators an admin may assign (demo admins only see demo-scoped operators). */
export async function assignableOperators(staff: PlatformStaffRow) {
  const rows = await listStaff(staff);
  return rows.filter((r) => r.status === "active" && r.user_id && (r.role === "operator" || r.role === "admin"));
}

/** CA firms that can be assigned as partners. */
export async function partnerFirms(staff: PlatformStaffRow) {
  const db = getAdminStore();
  const firms = await db.list("ca_firms", { order: [["name", "asc"]] });
  if (staff.scope === "demo") {
    // Demo staff only see firms already working with demo businesses.
    const grants = await db.list("ca_client_access", { where: [["status", "eq", "active"]] });
    const demoIds = new Set((await db.list("businesses", { where: [["is_demo", "eq", true]] })).map((b) => b.id));
    const allowed = new Set(grants.filter((g) => demoIds.has(g.business_id)).map((g) => g.ca_firm_id));
    return firms.filter((f) => allowed.has(f.id));
  }
  return firms;
}

// ── Clients ─────────────────────────────────────────────────────────────────────────────

export interface CreateClientInput extends BusinessInput {
  legal_name: string | null;
  industry: string | null;
  existing_software: string | null;
  plan_id: string;
  start_date: string;
  operator_user_id: string | null;
  ca_firm_id: string | null;
  owner_email: string;
  owner_name: string | null;
  inclusions: string[];
  exclusions: string[];
  notes: string | null;
}

/**
 * Admin creates a client business with its service engagement, onboarding checklist,
 * operator and CA partner assignment, and an owner invitation. Runs with the privileged
 * store after the explicit admin check (the admin is not, and does not become, a member).
 */
export async function createClient(actor: { user: SessionUser; staff: PlatformStaffRow }, input: CreateClientInput) {
  if (actor.staff.role !== "admin") throw new PermissionError("Only FinanceOS administrators can create clients.");
  const db = getAdminStore();
  const plans = await ensureDefaultPlans(db);
  const plan = plans.find((p) => p.id === input.plan_id && p.is_active);
  if (!plan) throw new ServiceError("Choose an active service plan.");
  if (input.operator_user_id) {
    const ops = await assignableOperators(actor.staff);
    if (!ops.some((o) => o.user_id === input.operator_user_id)) throw new ServiceError("Choose an operator from the FinanceOS team.");
  }
  if (input.ca_firm_id) {
    const firms = await partnerFirms(actor.staff);
    if (!firms.some((f) => f.id === input.ca_firm_id)) throw new ServiceError("Choose a CA firm from the partner list.");
  }
  const dupe = await db.findOne("businesses", [["business_email", "eq", input.business_email]]);
  if (dupe) throw new ServiceError("A business with that email already exists.");

  const business = await createBusiness(
    db,
    actor.user,
    {
      name: input.name,
      business_type: input.business_type,
      gstin: input.gstin,
      pan: input.pan,
      business_email: input.business_email,
      address: input.address,
      state: input.state,
      financial_year_start_month: input.financial_year_start_month,
      currency: input.currency,
      accounting_basis: input.accounting_basis,
      legal_name: input.legal_name,
      industry: input.industry,
      existing_software: input.existing_software,
    },
    { isDemo: actor.staff.scope === "demo", creatorIsOwner: false },
  );
  const scope = { db, business, user: actor.user };
  const [engagement] = await db.insert("service_engagements", {
    business_id: business.id,
    plan_id: plan.id,
    status: "onboarding",
    start_date: input.start_date,
    inclusions: input.inclusions.length ? input.inclusions : plan.inclusions,
    exclusions: input.exclusions.length ? input.exclusions : [...plan.exclusions, ...DEFAULT_EXCLUSIONS.filter((e) => !plan.exclusions.includes(e))],
    client_responsibilities: DEFAULT_RESPONSIBILITIES.client,
    financeos_responsibilities: DEFAULT_RESPONSIBILITIES.financeos,
    ca_responsibilities: DEFAULT_RESPONSIBILITIES.ca,
    assigned_operator_id: input.operator_user_id,
    assigned_ca_firm_id: null,
    close_requires_ca_review: plan.close_requires_ca_review,
    notes: input.notes,
    created_by: actor.user.id,
  });
  await seedOnboardingChecklist(db, business);
  await audit(scope, {
    action: "engagement.created",
    entityType: "service_engagement",
    entityId: engagement.id,
    summary: `Client onboarded on the ${plan.name} plan`,
    after: { plan: plan.code, start_date: input.start_date, operator: input.operator_user_id },
  });
  await inviteOwner(scope, business, input.owner_email, input.owner_name);
  if (input.ca_firm_id) await assignCaFirm(scope, engagement, input.ca_firm_id);
  if (input.operator_user_id) {
    await notifyUsers([input.operator_user_id], { businessId: business.id, type: "client_assigned", title: `New client assigned: ${business.name}`, link: `/clients/${business.id}` });
  }
  return business;
}

async function inviteOwner(scope: { db: Store; business: BusinessRow; user: SessionUser }, business: BusinessRow, email: string, name: string | null) {
  const normalized = email.trim().toLowerCase();
  const user = await scope.db.findOne("users", [["email", "eq", normalized]]);
  await scope.db.insert("business_members", {
    business_id: business.id,
    user_id: user?.id ?? null,
    invited_email: user ? null : normalized,
    role: "owner",
    status: user ? "active" : "invited",
  });
  await audit(scope, {
    action: "member.invited",
    entityType: "business_member",
    entityId: null,
    summary: `${normalized}${name ? ` (${name})` : ""} invited as business owner`,
    after: { email: normalized, role: "owner" },
  });
  if (user) await notifyUsers([user.id], { businessId: business.id, type: "member_added", title: `FinanceOS set up ${business.name} for you`, link: "/dashboard" });
}

export async function seedOnboardingChecklist(db: Store, business: BusinessRow) {
  const existing = await db.list("onboarding_items", { where: [["business_id", "eq", business.id]] });
  const rows = ONBOARDING_TEMPLATE.filter((t) => !existing.some((e) => e.key === t.key)).map((t) => ({
    business_id: business.id,
    key: t.key,
    title: t.title,
    description: t.description,
    sort_order: ONBOARDING_TEMPLATE.indexOf(t),
    applicable: t.gstOnly ? !!business.gstin : true,
    status: "not_requested" as const,
    document_id: null,
    notes: null,
    updated_by: null,
  }));
  if (rows.length) await db.insert("onboarding_items", rows);
}

/**
 * Assign the CA partner. The engagement authorises a review-level grant (view + approve),
 * which the business owner can see, change or revoke in Settings → CA access.
 */
export async function assignCaFirm(scope: { db: Store; business: BusinessRow; user: SessionUser }, engagement: ServiceEngagementRow, firmId: string | null) {
  const db = scope.db;
  const previous = engagement.assigned_ca_firm_id;
  await db.update("service_engagements", [["id", "eq", engagement.id]], { assigned_ca_firm_id: firmId });
  if (firmId) {
    const firm = await db.getById("ca_firms", firmId);
    if (!firm) throw new ServiceError("CA firm not found.");
    const grant = await db.findOne("ca_client_access", [["ca_firm_id", "eq", firmId], ["business_id", "eq", scope.business.id]]);
    if (grant) {
      if (grant.status !== "active") await db.update("ca_client_access", [["id", "eq", grant.id]], { status: "active", access_level: "review", granted_by: scope.user.id, granted_at: new Date().toISOString() });
    } else {
      await db.insert("ca_client_access", { ca_firm_id: firmId, business_id: scope.business.id, access_level: "review", status: "active", requested_by: scope.user.id, granted_by: scope.user.id, granted_at: new Date().toISOString() });
    }
    const members = await db.list("ca_firm_members", { where: [["ca_firm_id", "eq", firmId], ["status", "eq", "active"]] });
    await notifyUsers(members.map((m) => m.user_id).filter(Boolean) as string[], {
      businessId: scope.business.id,
      type: "ca_assigned",
      title: `${scope.business.name} assigned to ${firm.name} for review`,
      link: "/ca-portal",
    });
    await audit(scope, { action: "engagement.ca_assigned", entityType: "service_engagement", entityId: engagement.id, summary: `${firm.name} assigned as CA partner (review access granted under the engagement)`, before: { ca_firm_id: previous }, after: { ca_firm_id: firmId } });
  } else {
    await audit(scope, { action: "engagement.ca_unassigned", entityType: "service_engagement", entityId: engagement.id, summary: "CA partner unassigned (existing access grants are unchanged — revoke them in CA access)", before: { ca_firm_id: previous }, after: { ca_firm_id: null } });
  }
}

export async function getEngagement(db: Store, businessId: string) {
  return db.findOne("service_engagements", [["business_id", "eq", businessId]]);
}

export async function updateEngagement(
  actor: { user: SessionUser; staff: PlatformStaffRow },
  businessId: string,
  patch: { status?: EngagementStatus; plan_id?: string; operator_user_id?: string | null; ca_firm_id?: string | null; close_requires_ca_review?: boolean; inclusions?: string[]; exclusions?: string[]; client_responsibilities?: string[]; financeos_responsibilities?: string[]; ca_responsibilities?: string[]; notes?: string | null },
) {
  if (actor.staff.role !== "admin") throw new PermissionError("Only FinanceOS administrators can change engagements.");
  const db = getAdminStore();
  const business = await db.getById("businesses", businessId);
  if (!business || (actor.staff.scope === "demo" && !business.is_demo)) throw new ServiceError("Client not found.");
  const engagement = await getEngagement(db, businessId);
  if (!engagement) throw new ServiceError("This business has no service engagement.");
  const scope = { db, business, user: actor.user };
  const next: Partial<ServiceEngagementRow> = {};
  if (patch.status) next.status = patch.status;
  if (patch.plan_id) {
    const plan = (await ensureDefaultPlans(db)).find((p) => p.id === patch.plan_id);
    if (!plan) throw new ServiceError("Unknown plan.");
    next.plan_id = plan.id;
  }
  if (patch.operator_user_id !== undefined) {
    if (patch.operator_user_id && !(await assignableOperators(actor.staff)).some((o) => o.user_id === patch.operator_user_id)) throw new ServiceError("Choose an operator from the FinanceOS team.");
    next.assigned_operator_id = patch.operator_user_id;
  }
  for (const k of ["close_requires_ca_review", "inclusions", "exclusions", "client_responsibilities", "financeos_responsibilities", "ca_responsibilities", "notes"] as const) {
    if (patch[k] !== undefined) (next as Record<string, unknown>)[k] = patch[k];
  }
  if (Object.keys(next).length) {
    await db.update("service_engagements", [["id", "eq", engagement.id]], next);
    await audit(scope, {
      action: "engagement.updated",
      entityType: "service_engagement",
      entityId: engagement.id,
      summary: `Engagement updated (${Object.keys(next).join(", ")})`,
      before: Object.fromEntries(Object.keys(next).map((k) => [k, (engagement as unknown as Record<string, unknown>)[k]])),
      after: next as Record<string, unknown>,
    });
    if (next.assigned_operator_id) await notifyUsers([next.assigned_operator_id], { businessId, type: "client_assigned", title: `Client assigned: ${business.name}`, link: `/clients/${businessId}` });
  }
  if (patch.ca_firm_id !== undefined && patch.ca_firm_id !== engagement.assigned_ca_firm_id) {
    if (patch.ca_firm_id && !(await partnerFirms(actor.staff)).some((f) => f.id === patch.ca_firm_id)) throw new ServiceError("Choose a CA firm from the partner list.");
    await assignCaFirm(scope, { ...engagement, ...next }, patch.ca_firm_id);
  }
}

export async function listOnboarding(ctx: Pick<BusinessContext, "db" | "business">) {
  return ctx.db.list("onboarding_items", { where: [["business_id", "eq", ctx.business.id]], order: [["sort_order", "asc"]] });
}

export async function updateOnboardingItem(ctx: BusinessContext, itemId: string, patch: { status?: OnboardingStatus; applicable?: boolean; notes?: string | null; document_id?: string | null }) {
  if (ctx.via !== "staff" || !ctx.can("edit")) throw new PermissionError("Only the FinanceOS team updates the onboarding checklist.");
  const item = await ctx.db.getById("onboarding_items", itemId);
  if (!item || item.business_id !== ctx.business.id) throw new ServiceError("Checklist item not found.");
  if (patch.document_id) {
    const doc = await ctx.db.getById("documents", patch.document_id);
    if (!doc || doc.business_id !== ctx.business.id) throw new ServiceError("Document not found.");
  }
  const [row] = await ctx.db.update("onboarding_items", [["id", "eq", itemId]], { ...patch, updated_by: ctx.user.id });
  await audit(ctx, {
    action: "onboarding.updated",
    entityType: "onboarding_item",
    entityId: itemId,
    summary: `Onboarding "${item.title}": ${patch.status ? ONBOARDING_STATUS_LABELS[patch.status] : patch.applicable === false ? "marked not applicable" : "updated"}`,
    before: { status: item.status, applicable: item.applicable },
    after: { status: row.status, applicable: row.applicable },
  });
  // When everything applicable is accepted, the engagement moves from onboarding to active.
  const items = await listOnboarding(ctx);
  const engagement = await getEngagement(ctx.db, ctx.business.id);
  if (engagement?.status === "onboarding" && items.filter((i) => i.applicable).every((i) => i.status === "accepted")) {
    await getAdminStore().update("service_engagements", [["id", "eq", engagement.id]], { status: "active" });
    await audit(ctx, { action: "engagement.activated", entityType: "service_engagement", entityId: engagement.id, summary: "Onboarding checklist complete — engagement is now active" });
  }
  return row;
}

/** Everything a client page needs about the service relationship. */
export async function serviceOverview(ctx: Pick<BusinessContext, "db" | "business">) {
  const db = ctx.db;
  const admin = getAdminStore();
  const engagement = await getEngagement(db, ctx.business.id);
  const plan = engagement?.plan_id ? await admin.getById("service_plans", engagement.plan_id) : null;
  const operator = engagement?.assigned_operator_id ? await admin.getById("users", engagement.assigned_operator_id) : null;
  const firm = engagement?.assigned_ca_firm_id ? await admin.getById("ca_firms", engagement.assigned_ca_firm_id) : null;
  const onboarding = await listOnboarding(ctx);
  return { engagement, plan, operator, firm, onboarding, startedDaysAgo: engagement ? Math.max(0, Math.round((Date.parse(todayISO()) - Date.parse(engagement.start_date)) / 86400000)) : null };
}
