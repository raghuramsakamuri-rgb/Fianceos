import "server-only";
import { randomUUID } from "node:crypto";
import type { BusinessContext } from "@/lib/auth/context";
import type { SessionUser } from "@/lib/auth/session";
import { STAFF_CAPABILITIES } from "@/lib/auth/permissions";
import type { BusinessRow, CaFirmRow, StaffRole } from "@/lib/db/schema";
import type { Store } from "@/lib/db/store";
import { addDays, makeDate, parseISODate, type ISODate, monthLabel } from "@/lib/dates";
import { createBusiness } from "@/lib/services/businesses";
import { DEFAULT_EXCLUSIONS, DEFAULT_RESPONSIBILITIES, ensureDefaultPlans, seedOnboardingChecklist } from "@/lib/services/engagements";
import { createEstimate, ensureRuleDrafts, recordCredit, recordTaxPayment, submitEstimate, taxYearFor, verifyTaxPayment } from "@/lib/services/tax";
import { setManualStep, startClose } from "@/lib/services/close";
import { createRequest, postMessage, respondToRequest } from "@/lib/services/requests";
import { taxYearBounds } from "@/lib/tax/engine";
import { DEFAULT_RULE_DRAFTS } from "@/lib/tax/rules";

/**
 * FICTIONAL managed-service demo data layered on the Acme demo business: FinanceOS staff
 * personas, a service engagement, onboarding checklist, client requests and messages, an
 * open monthly close, demo-scoped tax rules approved by the fictional demo CA, a draft
 * advance-tax estimate computed by the engine and sent for CA review, and a second
 * fictional client in onboarding. Every workflow step goes through the real services, so
 * the audit log records each one. Nothing here is real.
 */

export const DEMO_PARTNER_FIRM_NAME = "Iyer & Rao Chartered Accountants (Demo — fictional)";
export const DEMO_SECOND_CLIENT = "Bluewave Foods LLP (Demo — fictional)";

export interface DemoPersonas {
  owner: SessionUser;
  operator: SessionUser;
  admin: SessionUser;
  ca: SessionUser;
}

function ctxFor(db: Store, user: SessionUser, business: BusinessRow, today: ISODate, as: "owner" | StaffRole | "ca", firm: CaFirmRow | null = null): BusinessContext {
  const caps = as === "owner" ? (["view", "upload", "edit", "approve", "manage"] as const) : as === "ca" ? (["view", "approve"] as const) : STAFF_CAPABILITIES[as];
  return {
    user,
    db,
    business,
    role: as === "owner" ? "owner" : as === "ca" ? "reviewer" : `staff_${as}`,
    via: as === "owner" ? "member" : as === "ca" ? "ca" : "staff",
    caFirm: firm,
    capabilities: [...caps],
    today,
    can: (c) => (caps as readonly string[]).includes(c),
  };
}

function previousPeriod(today: ISODate) {
  const { y, m } = parseISODate(today);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

export async function seedStaff(db: Store, p: DemoPersonas) {
  for (const [user, role] of [
    [p.admin, "admin"],
    [p.operator, "operator"],
  ] as const) {
    const existing = await db.findOne("platform_staff", [["user_id", "eq", user.id]]);
    if (!existing) await db.insert("platform_staff", { user_id: user.id, invited_email: user.email, full_name: user.full_name, role, status: "active", scope: "demo", created_by: null });
  }
}

export async function seedManagedService(db: Store, p: DemoPersonas, acme: BusinessRow, today: ISODate) {
  if (await db.findOne("service_engagements", [["business_id", "eq", acme.id]])) return;
  await seedStaff(db, p);
  const plans = await ensureDefaultPlans(db);
  const growth = plans.find((x) => x.code === "growth") ?? plans[0];

  // Demo CA partner firm (not a FinanceOS partner for real rules: it can only approve demo-scoped ones).
  const [firm] = await db.insert("ca_firms", {
    name: DEMO_PARTNER_FIRM_NAME,
    firm_code: `CA-IRDEMO${randomUUID().slice(0, 3).toUpperCase()}`,
    registration_number: "FRN 000000S (fictional)",
    email: `partners+${randomUUID().slice(0, 6)}@iyer-rao.example`,
    phone: null,
    // The demo CA leads her own firm. (In Supabase a trigger makes the creator firm admin;
    // creating it as the FinanceOS admin used to make the admin persona a CA too.)
    created_by: p.ca.id,
    is_partner: false,
  });
  if (db.kind === "local") await db.insert("ca_firm_members", { ca_firm_id: firm.id, user_id: p.ca.id, invited_email: null, role: "firm_admin", status: "active" });
  await db.insert("ca_client_access", { ca_firm_id: firm.id, business_id: acme.id, access_level: "review", status: "active", requested_by: p.admin.id, granted_by: p.admin.id, granted_at: new Date().toISOString() });

  await db.insert("service_engagements", {
    business_id: acme.id,
    plan_id: growth.id,
    status: "active",
    start_date: addDays(today, -120),
    inclusions: growth.inclusions,
    exclusions: growth.exclusions.length ? growth.exclusions : DEFAULT_EXCLUSIONS,
    client_responsibilities: DEFAULT_RESPONSIBILITIES.client,
    financeos_responsibilities: DEFAULT_RESPONSIBILITIES.financeos,
    ca_responsibilities: DEFAULT_RESPONSIBILITIES.ca,
    assigned_operator_id: p.operator.id,
    assigned_ca_firm_id: firm.id,
    close_requires_ca_review: growth.close_requires_ca_review,
    notes: "FICTIONAL demo engagement.",
    created_by: p.admin.id,
  });
  await seedOnboardingChecklist(db, acme);
  const items = await db.list("onboarding_items", { where: [["business_id", "eq", acme.id]] });
  for (const i of items) await db.update("onboarding_items", [["id", "eq", i.id]], { status: "accepted", updated_by: p.operator.id });

  const op = ctxFor(db, p.operator, acme, today, "operator");
  const owner = ctxFor(db, p.owner, acme, today, "owner");

  // Requests and messages (through the services, so each step is audited).
  // The CA partner's own request (the demo has one CA firm: this one).
  await db.insert("document_requests", {
    business_id: acme.id,
    ca_firm_id: firm.id,
    requested_by: p.ca.id,
    title: "Purchase invoices for GSTR-3B reconciliation",
    description: "Please upload all purchase invoices for last month so we can reconcile input tax credit with GSTR-2B.",
    due_date: addDays(today, 5),
    status: "open",
    fulfilled_document_id: null,
  });
  await createRequest(op, { type: "document", title: `Bank statement for ${monthLabel(previousPeriod(today), true)} (HDFC current account)`, description: "Download the CSV or PDF statement from net banking and attach it here.", dueDate: addDays(today, -2), onboardingItemId: null });
  const info = await createRequest(op, { type: "information", title: "Confirm your TAN and who deducts TDS on rent", description: "We need this to set up TDS tracking for the year.", dueDate: addDays(today, 3), onboardingItemId: null });
  await respondToRequest(owner, info.id, { text: "TAN is BLRA00000A (fictional). Our accountant deducts TDS on rent each month.", documentId: null });
  await postMessage(owner, "Hi team — I've uploaded last month's purchase invoices. Let me know if anything is missing.");
  await postMessage(op, "Thanks! We'll review them today. One bank statement is still pending — see Requests.");

  // Monthly close for last month: started, with the first manual steps signed off.
  const period = previousPeriod(today);
  const close = await startClose(op, period);
  const tasks = await db.list("close_tasks", { where: [["close_id", "eq", close.id]] });
  for (const key of ["sales_invoices", "purchase_invoices"]) {
    const t = tasks.find((x) => x.key === key);
    if (t) await setManualStep(op, t.id, true, "Fictional demo sign-off");
  }

  // Tax: demo-scoped rule versions approved by the fictional demo CA (clearly labelled).
  const taxYear = taxYearFor(today, acme.financial_year_start_month);
  await ensureRuleDrafts(taxYear, db);
  const { from, to } = taxYearBounds(taxYear);
  for (const d of DEFAULT_RULE_DRAFTS.filter((x) => x.entity_category === "domestic_company")) {
    await db.insert("tax_rule_versions", {
      rule_key: `${d.rule_key}-${taxYear}-demo-${acme.id.slice(0, 8)}`,
      version: 1,
      label: `DEMO — ${d.label} (fictional approval)`,
      tax_year: taxYear,
      effective_from: from,
      effective_to: to,
      entity_category: d.entity_category,
      regime: d.regime,
      config: d.config as unknown as Record<string, unknown>,
      source_references: d.source_references,
      last_verified_on: today,
      status: "approved",
      created_by: p.admin.id,
      submitted_by: p.admin.id,
      approved_by: p.ca.id,
      approved_at: new Date().toISOString(),
      approver_firm_id: firm.id,
      approver_membership_no: "DEMO-000000 (fictional)",
      approval_note: "FICTIONAL demo approval so the workflow can be shown. Not a professional verification of these rates.",
      scope_business_id: acme.id,
    });
  }
  await db.insert("audit_logs", { business_id: acme.id, actor_id: p.ca.id, actor_type: "user", action: "tax_rule.approved", entity_type: "tax_rule_version", entity_id: null, summary: `Demo tax rules for ${taxYear} approved by the fictional demo CA (demo only)`, before: null, after: null, metadata: { demo: true } });

  // A past advance-tax payment recorded by the owner and verified by the operator; one unverified TDS credit.
  const { y: ty } = { y: Number(taxYear.slice(0, 4)) };
  const sept = makeDate(ty, 9, 14);
  if (sept <= today) {
    const pay = await recordTaxPayment(owner, { tax_year: taxYear, tax_type: "advance_tax", payment_date: sept, amount: 85000, challan_reference: "DEMO-CIN-0001 (fictional)", notes: "Fictional demo challan" });
    await verifyTaxPayment(op, pay.id);
  }
  await recordCredit(op, { tax_year: taxYear, kind: "tds", deductor_name: "Metro Mart Hypermarkets Pvt Ltd", deductor_tan: "BLRM12345B", section: "194Q", quarter: "Q2", gross_amount: 1250000, tax_amount: 1250, source: "form_26as" });

  // Draft advance-tax estimate from the engine, sent to the CA for review.
  const est = await createEstimate(op, taxYear, {
    entity_category: "domestic_company",
    regime: "company_concessional",
    profit_basis: "annualised_books",
    business_profit: null,
    other_income: 0,
    turnover: null,
    prior_year_tax: null,
    adjustments: [],
    notes: "FICTIONAL demo estimate — regime assumed for illustration.",
  });
  await submitEstimate(op, est.id);
  return firm;
}

/** A second fictional client, still onboarding, assigned to the same operator and CA. */
export async function seedSecondClient(db: Store, p: DemoPersonas, firm: CaFirmRow, today: ISODate) {
  const existing = await db.findOne("businesses", [["name", "eq", DEMO_SECOND_CLIENT]]);
  if (existing) return existing;
  const plans = await ensureDefaultPlans(db);
  const essentials = plans.find((x) => x.code === "essentials") ?? plans[0];
  const b = await createBusiness(
    db,
    p.admin,
    {
      name: DEMO_SECOND_CLIENT,
      legal_name: "Bluewave Foods LLP (fictional)",
      business_type: "Limited Liability Partnership",
      industry: "Packaged foods (fictional)",
      gstin: null,
      pan: null,
      business_email: `bluewave+${randomUUID().slice(0, 6)}@bluewave-foods.example`,
      address: "SYNTHETIC ADDRESS — Kochi",
      state: "Kerala",
      currency: "INR",
      financial_year_start_month: 4,
      accounting_basis: "accrual",
      existing_software: "Tally Prime",
    },
    { isDemo: true, creatorIsOwner: false },
  );
  await db.insert("service_engagements", {
    business_id: b.id,
    plan_id: essentials.id,
    status: "onboarding",
    start_date: addDays(today, -6),
    inclusions: essentials.inclusions,
    exclusions: essentials.exclusions.length ? essentials.exclusions : DEFAULT_EXCLUSIONS,
    client_responsibilities: DEFAULT_RESPONSIBILITIES.client,
    financeos_responsibilities: DEFAULT_RESPONSIBILITIES.financeos,
    ca_responsibilities: DEFAULT_RESPONSIBILITIES.ca,
    assigned_operator_id: p.operator.id,
    assigned_ca_firm_id: firm.id,
    close_requires_ca_review: essentials.close_requires_ca_review,
    notes: "FICTIONAL demo client in onboarding.",
    created_by: p.admin.id,
  });
  await db.insert("ca_client_access", { ca_firm_id: firm.id, business_id: b.id, access_level: "review", status: "active", requested_by: p.admin.id, granted_by: p.admin.id, granted_at: new Date().toISOString() });
  await seedOnboardingChecklist(db, b);
  const items = await db.list("onboarding_items", { where: [["business_id", "eq", b.id]] });
  const done = ["business_info", "ca_authorisation"];
  for (const i of items) {
    if (done.includes(i.key)) await db.update("onboarding_items", [["id", "eq", i.id]], { status: "accepted", updated_by: p.operator.id });
  }
  const op = ctxFor(db, p.operator, b, today, "operator");
  const tb = items.find((i) => i.key === "accounting_exports");
  await createRequest(op, { type: "document", title: "Trial balance and ledgers exported from Tally", description: "Export the trial balance as at the start date (Gateway of Tally → Display → Trial Balance → Export as Excel).", dueDate: addDays(today, -1), onboardingItemId: tb?.id ?? null });
  await db.insert("audit_logs", { business_id: b.id, actor_id: p.admin.id, actor_type: "user", action: "client.created", entity_type: "business", entity_id: b.id, summary: `Fictional demo client ${b.name} created and assigned`, before: null, after: null, metadata: { demo: true } });
  return b;
}
