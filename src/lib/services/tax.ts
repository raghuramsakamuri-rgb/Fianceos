import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import { getAdminStore, type SessionUser } from "@/lib/auth/session";
import type { ReviewRequestRow, TaxEntityCategory, TaxEstimateRow, TaxRuleVersionRow, TdsCreditRow } from "@/lib/db/schema";
import type { Store } from "@/lib/db/store";
import { profitAndLoss } from "@/lib/accounting/engine";
import { SYSTEM_CODES } from "@/lib/accounting/chart-of-accounts";
import { financialYear, monthKey, monthsBetween } from "@/lib/dates";
import { fromPaise, toPaise } from "@/lib/money";
import { computeAdvanceTax, taxYearBounds, TAX_ENGINE_VERSION, type RuleForEngine, type TaxInputs, type TaxResult, type TaxRuleConfig } from "@/lib/tax/engine";
import { DEFAULT_RULE_DRAFTS, RULE_REGIMES } from "@/lib/tax/rules";
import { loadLedger } from "./accounting";
import { audit, logAgentRun } from "./audit";
import { getEngagement, ServiceError } from "./engagements";

type Ctx = Pick<BusinessContext, "db" | "business" | "user" | "today" | "can" | "via" | "role" | "caFirm">;

export const ESTIMATE_STATUS_LABELS: Record<TaxEstimateRow["status"], string> = {
  draft: "Draft — not reviewed",
  in_review: "With CA for review",
  approved: "Reviewed and approved by CA",
  changes_requested: "Changes requested by CA",
  rejected: "Rejected by CA",
  superseded: "Superseded",
};

export const RULE_STATUS_LABELS: Record<TaxRuleVersionRow["status"], string> = {
  draft: "Draft",
  pending_review: "Awaiting professional review",
  approved: "Approved for use",
  retired: "Retired",
};

/** "2026-27" for any date in the April 2026 – March 2027 financial year. */
export function taxYearFor(date: string, fyStartMonth = 4) {
  const fy = financialYear(date, fyStartMonth);
  const start = Number(fy.from.slice(0, 4));
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

// ── Rules ───────────────────────────────────────────────────────────────────────────────

const ruleConfigSchema = z.object({
  base_rate_by_turnover: z.object({ turnover_up_to: z.number().nonnegative(), rate: z.number().min(0).max(100), else_rate: z.number().min(0).max(100), reference_year_note: z.string() }).optional(),
  slabs: z.array(z.object({ up_to: z.number().positive().nullable(), rate: z.number().min(0).max(100) })).min(1),
  surcharge: z.array(z.object({ above: z.number().nonnegative(), rate: z.number().min(0).max(100) })),
  cess_rate: z.number().min(0).max(100),
  round_income_to: z.number().int().min(0),
  round_tax_to: z.number().int().min(0),
  advance_tax_threshold: z.number().nonnegative(),
  instalments: z.array(z.object({ label: z.string().min(1), due: z.string().regex(/^\d{2}-\d{2}$/), cumulative_pct: z.number().min(0).max(100) })).min(1),
  interest_rules: z.array(z.string()),
  not_modelled: z.array(z.string()),
});

export function parseRuleConfig(json: unknown): TaxRuleConfig {
  const c = ruleConfigSchema.parse(json);
  const lastSlab = c.slabs[c.slabs.length - 1];
  if (lastSlab.up_to !== null) throw new ServiceError("The last slab must be open-ended (up_to: null).");
  const pcts = c.instalments.map((i) => i.cumulative_pct);
  if (pcts.some((p, i) => i > 0 && p < pcts[i - 1]) || pcts[pcts.length - 1] !== 100) throw new ServiceError("Instalment percentages must be cumulative and end at 100.");
  return c;
}

/** Load the shipped drafts for a tax year (idempotent). They start unapproved. */
export async function ensureRuleDrafts(taxYear: string, db: Store = getAdminStore()) {
  const { from, to } = taxYearBounds(taxYear);
  const existing = await db.list("tax_rule_versions", { where: [["tax_year", "eq", taxYear]] });
  const missing = DEFAULT_RULE_DRAFTS.filter((d) => !existing.some((e) => e.rule_key === `${d.rule_key}-${taxYear}` && !e.scope_business_id));
  if (missing.length) {
    await db.insert(
      "tax_rule_versions",
      missing.map((d) => ({
        rule_key: `${d.rule_key}-${taxYear}`,
        version: 1,
        label: d.label,
        tax_year: taxYear,
        effective_from: from,
        effective_to: to,
        entity_category: d.entity_category,
        regime: d.regime,
        config: d.config as unknown as Record<string, unknown>,
        source_references: d.source_references,
        last_verified_on: null,
        status: "pending_review" as const,
        created_by: null,
        submitted_by: null,
        approved_by: null,
        approved_at: null,
        approver_firm_id: null,
        approver_membership_no: null,
        approval_note: "Shipped draft — every value must be verified by an authorised tax professional before use.",
        scope_business_id: null,
      })),
    );
  }
}

/** Rules visible to one business: global rules plus any scoped to it (demo rule sets). */
export async function rulesFor(businessId: string, taxYear: string) {
  // Rules are FinanceOS-wide configuration (readable by every signed-in user in Supabase).
  const rows = await getAdminStore().list("tax_rule_versions", { where: [["tax_year", "eq", taxYear]] });
  return rows.filter((r) => !r.scope_business_id || r.scope_business_id === businessId);
}

export function pickRule(rules: TaxRuleVersionRow[], entity: string, regime: string | null): TaxRuleVersionRow | null {
  const candidates = rules.filter((r) => r.entity_category === entity && (!regime || r.regime === regime) && r.status !== "retired");
  const approved = candidates.filter((r) => r.status === "approved");
  const pool = approved.length ? approved : candidates;
  // A business-scoped rule wins over the global one; then the highest version.
  return [...pool].sort((a, b) => Number(!!b.scope_business_id) - Number(!!a.scope_business_id) || b.version - a.version)[0] ?? null;
}

function toEngineRule(r: TaxRuleVersionRow): RuleForEngine {
  return { ...r, config: r.config as unknown as TaxRuleConfig };
}

export async function listAllRules(scope: "all" | "demo") {
  const db = getAdminStore();
  const rows = await db.list("tax_rule_versions", { order: [["tax_year", "desc"], ["rule_key", "asc"], ["version", "desc"]] });
  if (scope === "all") return rows;
  const demo = new Set((await db.list("businesses", { where: [["is_demo", "eq", true]] })).map((b) => b.id));
  return rows.filter((r) => !r.scope_business_id || demo.has(r.scope_business_id));
}

async function staffRuleGuard(staff: { role: string; scope: string }, rule: TaxRuleVersionRow | null) {
  if (staff.role !== "admin") throw new PermissionError("Only FinanceOS administrators maintain tax rules.");
  if (rule && staff.scope === "demo" && !rule.scope_business_id) throw new PermissionError("Demo administrators can only change demo rule sets.");
}

/** Admin drafts a new version from an existing one (copying it), editing config and sources. */
export async function draftRuleVersion(actor: { user: SessionUser; staff: { role: string; scope: string } }, baseRuleId: string, input: { config: unknown; sources: string[]; label: string }) {
  const db = getAdminStore();
  const base = await db.getById("tax_rule_versions", baseRuleId);
  if (!base) throw new ServiceError("Rule not found.");
  await staffRuleGuard(actor.staff, base);
  const config = parseRuleConfig(input.config);
  const versions = await db.list("tax_rule_versions", { where: [["rule_key", "eq", base.rule_key]] });
  const [row] = await db.insert("tax_rule_versions", {
    ...base,
    id: undefined,
    created_at: undefined,
    updated_at: undefined,
    version: Math.max(...versions.map((v) => v.version)) + 1,
    label: input.label.trim() || base.label,
    config: config as unknown as Record<string, unknown>,
    source_references: input.sources.filter(Boolean),
    status: "draft",
    last_verified_on: null,
    created_by: actor.user.id,
    submitted_by: null,
    approved_by: null,
    approved_at: null,
    approver_firm_id: null,
    approver_membership_no: null,
    approval_note: null,
  } as Partial<TaxRuleVersionRow>);
  await db.insert("audit_logs", { business_id: base.scope_business_id, actor_id: actor.user.id, actor_type: "user", action: "tax_rule.drafted", entity_type: "tax_rule_version", entity_id: row.id, summary: `Tax rule ${row.rule_key} v${row.version} drafted`, before: null, after: { config }, metadata: null });
  return row;
}

export async function submitRuleForReview(actor: { user: SessionUser; staff: { role: string; scope: string } }, ruleId: string) {
  const db = getAdminStore();
  const rule = await db.getById("tax_rule_versions", ruleId);
  if (!rule) throw new ServiceError("Rule not found.");
  await staffRuleGuard(actor.staff, rule);
  if (rule.status !== "draft") throw new ServiceError("Only draft rules can be submitted.");
  await db.update("tax_rule_versions", [["id", "eq", ruleId]], { status: "pending_review", submitted_by: actor.user.id });
  await db.insert("audit_logs", { business_id: rule.scope_business_id, actor_id: actor.user.id, actor_type: "user", action: "tax_rule.submitted", entity_type: "tax_rule_version", entity_id: rule.id, summary: `Tax rule ${rule.rule_key} v${rule.version} submitted for professional review`, before: null, after: null, metadata: null });
}

/** Firms whose reviewers may approve this rule: partner firms (global rules) or firms with access to the scoped business. */
export async function approverFirmIds(rule: TaxRuleVersionRow) {
  const db = getAdminStore();
  if (rule.scope_business_id) {
    const grants = await db.list("ca_client_access", { where: [["business_id", "eq", rule.scope_business_id], ["status", "eq", "active"]] });
    return grants.filter((g) => g.access_level !== "read").map((g) => g.ca_firm_id);
  }
  return (await db.list("ca_firms", { where: [["is_partner", "eq", true]] })).map((f) => f.id);
}

export async function decideRule(user: SessionUser, ruleId: string, decision: "approve" | "reject", input: { lastVerifiedOn: string | null; membershipNo: string | null; note: string; today: string }) {
  const db = getAdminStore();
  const rule = await db.getById("tax_rule_versions", ruleId);
  if (!rule) throw new ServiceError("Rule not found.");
  if (rule.status !== "pending_review") throw new ServiceError("This rule version is not awaiting review.");
  const firms = await approverFirmIds(rule);
  const membership = (await db.list("ca_firm_members", { where: [["user_id", "eq", user.id], ["status", "eq", "active"]] })).find((m) => firms.includes(m.ca_firm_id) && (m.role === "firm_admin" || m.role === "reviewer"));
  if (!membership) throw new PermissionError("Only a reviewer or firm admin at a FinanceOS partner CA firm can approve tax rules.");
  if (rule.created_by === user.id || rule.submitted_by === user.id) throw new PermissionError("The person who drafted or submitted a rule cannot approve it.");
  if (decision === "approve") {
    if (!input.lastVerifiedOn || input.lastVerifiedOn > input.today) throw new ServiceError("Enter the date you verified the rule against the official sources (today or earlier).");
    if (!input.membershipNo?.trim()) throw new ServiceError("Enter your professional membership number.");
    const older = await db.list("tax_rule_versions", { where: [["rule_key", "eq", rule.rule_key], ["status", "eq", "approved"]] });
    for (const o of older) await db.update("tax_rule_versions", [["id", "eq", o.id]], { status: "retired" });
    await db.update("tax_rule_versions", [["id", "eq", rule.id]], {
      status: "approved",
      last_verified_on: input.lastVerifiedOn,
      approved_by: user.id,
      approved_at: new Date().toISOString(),
      approver_firm_id: membership.ca_firm_id,
      approver_membership_no: input.membershipNo.trim(),
      approval_note: input.note.trim() || null,
    });
  } else {
    if (input.note.trim().length < 3) throw new ServiceError("Explain what needs to change.");
    await db.update("tax_rule_versions", [["id", "eq", rule.id]], { status: "draft", approval_note: input.note.trim() });
  }
  await db.insert("audit_logs", {
    business_id: rule.scope_business_id,
    actor_id: user.id,
    actor_type: "user",
    action: decision === "approve" ? "tax_rule.approved" : "tax_rule.returned",
    entity_type: "tax_rule_version",
    entity_id: rule.id,
    summary: `Tax rule ${rule.rule_key} v${rule.version} ${decision === "approve" ? `approved (verified ${input.lastVerifiedOn})` : `returned: ${input.note.trim()}`}`,
    before: { status: rule.status },
    after: { status: decision === "approve" ? "approved" : "draft", membership_no: input.membershipNo },
    metadata: null,
  });
}

// ── Inputs gathered from records (Tax Preparation Agent's data layer) ─────────────────────

export async function recordedFigures(ctx: Pick<Ctx, "db" | "business" | "today">, taxYear: string) {
  const { from, to } = taxYearBounds(taxYear);
  const until = ctx.today < to ? ctx.today : to;
  const ledger = await loadLedger(ctx.db, ctx.business.id);
  const pnl = until >= from ? profitAndLoss(ledger.accounts, ledger.posted, from, until) : null;
  const monthsElapsed = until >= from ? monthsBetween(from, until).length : 0;
  const ytdProfit = pnl?.netProfit ?? 0;
  const annualised = monthsElapsed ? fromPaise(Math.round((toPaise(ytdProfit) * 12) / monthsElapsed)) : null;
  const [credits, payments] = await Promise.all([
    ctx.db.list("tds_credits", { where: [["business_id", "eq", ctx.business.id], ["tax_year", "eq", taxYear]] }),
    ctx.db.list("tax_payments", { where: [["business_id", "eq", ctx.business.id], ["tax_year", "eq", taxYear]], order: [["payment_date", "asc"]] }),
  ]);
  const verified = credits.filter((c) => c.status === "verified");
  const unverified = credits.filter((c) => c.status !== "verified");
  const advance = payments.filter((p) => p.tax_type === "advance_tax");
  return {
    from,
    to,
    until,
    monthsElapsed,
    ytdProfit,
    ytdRevenue: pnl?.totalRevenue ?? 0,
    annualisedProfit: annualised,
    verifiedCredits: fromPaise(verified.reduce((s, c) => s + toPaise(c.tax_amount), 0)),
    unverifiedCredits: fromPaise(unverified.reduce((s, c) => s + toPaise(c.tax_amount), 0)),
    advancePayments: advance.map((p) => ({ date: p.payment_date, amount: Number(p.amount) })),
    credits,
    payments,
  };
}

export const estimateInputSchema = z.object({
  entity_category: z.enum(["domestic_company", "firm_llp", "individual_huf"]),
  regime: z.string().trim().min(1).nullable(),
  profit_basis: z.enum(["operator_estimate", "annualised_books", "books_to_date"]),
  business_profit: z.number().nullable(),
  other_income: z.number().min(0).default(0),
  turnover: z.number().min(0).nullable(),
  prior_year_tax: z.number().min(0).nullable(),
  adjustments: z.array(z.object({ label: z.string().trim().min(1).max(120), kind: z.enum(["addition", "deduction"]), amount: z.number().min(0) })).max(20).default([]),
  notes: z.string().max(2000).nullable().default(null),
});
export type EstimateInput = z.infer<typeof estimateInputSchema>;

function inputsHash(inputs: unknown) {
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex").slice(0, 16);
}

/**
 * Tax Preparation Agent: assemble inputs from the business's records plus the operator's
 * answers, choose the rule version, and run the deterministic engine. No LLM is involved.
 */
async function compute(ctx: Ctx, taxYear: string, input: EstimateInput) {
  const started = Date.now();
  const figures = await recordedFigures(ctx, taxYear);
  const profit = input.profit_basis === "operator_estimate" ? input.business_profit : input.profit_basis === "annualised_books" ? figures.annualisedProfit : figures.ytdProfit;
  if (input.regime && !RULE_REGIMES[input.entity_category].some((r) => r.value === input.regime)) throw new ServiceError("That regime does not apply to this entity type.");
  const engineInputs: TaxInputs = {
    tax_year: taxYear,
    entity_category: input.entity_category,
    regime: input.regime,
    business_profit: profit,
    profit_basis: input.profit_basis,
    other_income: input.other_income,
    adjustments: input.adjustments,
    turnover: input.turnover,
    tds_tcs_credits: figures.verifiedCredits,
    unverified_credits: figures.unverifiedCredits,
    advance_tax_payments: figures.advancePayments,
    prior_year_tax: input.prior_year_tax,
    as_of: ctx.today,
  };
  await ensureRuleDrafts(taxYear);
  const rule = pickRule(await rulesFor(ctx.business.id, taxYear), input.entity_category, input.regime);
  const result: TaxResult = computeAdvanceTax(engineInputs, rule ? toEngineRule(rule) : null);
  await logAgentRun(ctx, {
    agent: "tax",
    status: "succeeded",
    model: null,
    input_summary: `Advance-tax estimate ${taxYear} (${input.entity_category}/${input.regime ?? "no regime"})`,
    output: { status: result.status, rule: rule ? `${rule.rule_key} v${rule.version} (${rule.status})` : null, missing: result.missing },
    confidence: null,
    error: null,
    duration_ms: Date.now() - started,
  });
  return { engineInputs, result, rule, figures };
}

export async function listEstimates(ctx: Pick<Ctx, "db" | "business">) {
  return ctx.db.list("tax_estimates", { where: [["business_id", "eq", ctx.business.id]], order: [["tax_year", "desc"], ["revision", "desc"]] });
}

export async function getEstimate(ctx: Pick<Ctx, "db" | "business">, id: string) {
  const e = await ctx.db.getById("tax_estimates", id);
  if (!e || e.business_id !== ctx.business.id) throw new ServiceError("Tax estimate not found.");
  return e;
}

export async function createEstimate(ctx: Ctx, taxYear: string, raw: unknown) {
  if (!ctx.can("edit") || ctx.via === "member") throw new PermissionError("Tax estimates are prepared by the FinanceOS team.");
  const input = estimateInputSchema.parse(raw);
  const { engineInputs, result, rule } = await compute(ctx, taxYear, input);
  const existing = await ctx.db.list("tax_estimates", { where: [["business_id", "eq", ctx.business.id], ["tax_year", "eq", taxYear]] });
  // Earlier drafts that never reached review are superseded by the new revision.
  for (const e of existing.filter((x) => x.status === "draft" || x.status === "changes_requested")) {
    await ctx.db.update("tax_estimates", [["id", "eq", e.id]], { status: "superseded" });
  }
  const [row] = await ctx.db.insert("tax_estimates", {
    business_id: ctx.business.id,
    tax_year: taxYear,
    revision: existing.reduce((m, e) => Math.max(m, e.revision), 0) + 1,
    status: "draft",
    entity_category: input.entity_category,
    regime: input.regime,
    inputs: { ...input, engine_inputs: engineInputs, inputs_hash: inputsHash(engineInputs) } as unknown as Record<string, unknown>,
    rule_version_id: rule?.id ?? null,
    result: result as unknown as Record<string, unknown>,
    engine_version: TAX_ENGINE_VERSION,
    computed_at: new Date().toISOString(),
    prepared_by: ctx.user.id,
    review_id: null,
    approved_by: null,
    approved_at: null,
    is_synthetic: ctx.business.is_demo,
  });
  await audit(ctx, {
    action: "tax_estimate.prepared",
    entityType: "tax_estimate",
    entityId: row.id,
    summary: `Advance-tax estimate ${taxYear} r${row.revision} prepared — ${result.status === "computed" ? `net liability ₹${result.net_liability.toFixed(2)} (draft)` : "professional review required"}`,
    after: { rule: rule ? `${rule.rule_key} v${rule.version}` : null, status: result.status },
    actorType: "user",
  });
  return row;
}

/** Re-run the computation on the latest records (e.g. after a payment is recorded). */
export async function recomputeEstimate(ctx: Ctx, id: string) {
  if (!ctx.can("edit") || ctx.via === "member") throw new PermissionError("Tax estimates are prepared by the FinanceOS team.");
  const est = await getEstimate(ctx, id);
  if (est.status !== "draft" && est.status !== "changes_requested") throw new ServiceError("Only drafts can be recomputed. Create a new revision instead.");
  const input = estimateInputSchema.parse(est.inputs);
  return createEstimate(ctx, est.tax_year, input);
}

export async function submitEstimate(ctx: Ctx, id: string) {
  if (!ctx.can("edit") || ctx.via === "member") throw new PermissionError("Tax estimates are submitted by the FinanceOS team.");
  const est = await getEstimate(ctx, id);
  if (est.status !== "draft" && est.status !== "changes_requested") throw new ServiceError("This estimate has already been submitted.");
  const engagement = await getEngagement(ctx.db, ctx.business.id);
  if (!engagement?.assigned_ca_firm_id) throw new ServiceError("Assign a CA partner to this client before submitting tax work for review.");
  const result = est.result as unknown as TaxResult;
  const { requestReview } = await import("./reviews");
  const review = await requestReview(ctx, {
    subjectType: "tax_estimate",
    subjectId: est.id,
    firmId: engagement.assigned_ca_firm_id,
    title: `Advance-tax estimate ${est.tax_year} (revision ${est.revision})`,
    periodLabel: `Tax year ${est.tax_year}`,
    snapshot: { inputs_hash: (est.inputs as { inputs_hash?: string }).inputs_hash ?? null, status: result.status, net_liability: result.status === "computed" ? result.net_liability : null, rule_version_id: est.rule_version_id },
  });
  await ctx.db.update("tax_estimates", [["id", "eq", est.id]], { status: "in_review", review_id: review.id });
  await audit(ctx, { action: "tax_estimate.submitted", entityType: "tax_estimate", entityId: est.id, summary: `Advance-tax estimate ${est.tax_year} r${est.revision} sent to the CA partner for review` });
  return review;
}

export async function applyTaxReviewDecision(ctx: Ctx, review: ReviewRequestRow, decision: "approved" | "rejected" | "changes_requested") {
  const est = await getEstimate(ctx, review.subject_id);
  if (est.status !== "in_review" || est.review_id !== review.id) throw new ServiceError("This estimate is no longer awaiting this review.");
  if (decision === "approved") {
    const result = est.result as unknown as TaxResult;
    if (result?.status !== "computed") throw new ServiceError("An estimate that requires professional review has no computed figures to approve. Request changes instead.");
    const rule = est.rule_version_id ? await getAdminStore().getById("tax_rule_versions", est.rule_version_id) : null;
    if (!rule || rule.status !== "approved") throw new ServiceError("The tax-rule version used is no longer approved. Request a recomputation.");
    const earlier = await ctx.db.list("tax_estimates", { where: [["business_id", "eq", ctx.business.id], ["tax_year", "eq", est.tax_year], ["status", "eq", "approved"]] });
    for (const e of earlier) await ctx.db.update("tax_estimates", [["id", "eq", e.id]], { status: "superseded" });
    await ctx.db.update("tax_estimates", [["id", "eq", est.id]], { status: "approved", approved_by: ctx.user.id, approved_at: new Date().toISOString() });
  } else {
    await ctx.db.update("tax_estimates", [["id", "eq", est.id]], { status: decision });
  }
}

// ── Tax payments and TDS/TCS credits (records only — FinanceOS never pays tax) ───────────

export const paymentSchema = z.object({
  tax_year: z.string().regex(/^\d{4}-\d{2}$/),
  tax_type: z.enum(["advance_tax", "self_assessment", "tds_deposit", "other"]),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.number().positive(),
  challan_reference: z.string().trim().max(60).nullable(),
  notes: z.string().trim().max(300).nullable(),
});

export async function recordTaxPayment(ctx: Ctx, raw: unknown) {
  if (!ctx.can("edit")) throw new PermissionError("Your role cannot record tax payments.");
  const p = paymentSchema.parse(raw);
  if (p.payment_date > ctx.today) throw new ServiceError("A payment can't be dated in the future — FinanceOS records payments already made.");
  const [row] = await ctx.db.insert("tax_payments", { ...p, business_id: ctx.business.id, amount: fromPaise(toPaise(p.amount)), document_id: null, recorded_by: ctx.user.id, verified_by: null, verified_at: null, is_synthetic: ctx.business.is_demo });
  await audit(ctx, { action: "tax_payment.recorded", entityType: "tax_payment", entityId: row.id, summary: `Tax payment recorded: ${p.tax_type.replace("_", " ")} ₹${row.amount.toFixed(2)} on ${p.payment_date} (challan ${p.challan_reference ?? "not given"})` });
  return row;
}

export async function verifyTaxPayment(ctx: Ctx, id: string) {
  if (!ctx.can("approve") || ctx.via === "member") throw new PermissionError("Payments are verified by the FinanceOS team or the CA.");
  const row = await ctx.db.getById("tax_payments", id);
  if (!row || row.business_id !== ctx.business.id) throw new ServiceError("Payment not found.");
  if (row.recorded_by === ctx.user.id) throw new PermissionError("Someone other than the person who recorded the payment must verify it.");
  await ctx.db.update("tax_payments", [["id", "eq", id]], { verified_by: ctx.user.id, verified_at: new Date().toISOString() });
  await audit(ctx, { action: "tax_payment.verified", entityType: "tax_payment", entityId: id, summary: `Tax payment of ₹${Number(row.amount).toFixed(2)} verified against the challan` });
}

export const creditSchema = z.object({
  tax_year: z.string().regex(/^\d{4}-\d{2}$/),
  kind: z.enum(["tds", "tcs"]),
  deductor_name: z.string().trim().min(2).max(160),
  deductor_tan: z.string().trim().toUpperCase().regex(/^[A-Z]{4}\d{5}[A-Z]$/, "TAN should look like BLRA12345B").nullable(),
  section: z.string().trim().max(20).nullable(),
  quarter: z.enum(["Q1", "Q2", "Q3", "Q4"]).nullable(),
  gross_amount: z.number().min(0),
  tax_amount: z.number().positive(),
  source: z.enum(["form_26as", "ais", "certificate", "client_provided"]),
});

export async function recordCredit(ctx: Ctx, raw: unknown) {
  if (!ctx.can("edit")) throw new PermissionError("Your role cannot record TDS/TCS credits.");
  const c = creditSchema.parse(raw);
  if (c.tax_amount > c.gross_amount && c.gross_amount > 0) throw new ServiceError("Tax deducted can't exceed the gross amount.");
  const [row] = await ctx.db.insert("tds_credits", { ...c, business_id: ctx.business.id, status: "unverified", document_id: null, recorded_by: ctx.user.id, verified_by: null, is_synthetic: ctx.business.is_demo });
  await audit(ctx, { action: "tds_credit.recorded", entityType: "tds_credit", entityId: row.id, summary: `${c.kind.toUpperCase()} credit recorded: ${c.deductor_name} ₹${c.tax_amount.toFixed(2)} (${c.source.replace("_", " ")})` });
  return row;
}

export async function setCreditStatus(ctx: Ctx, id: string, status: TdsCreditRow["status"]) {
  if (!ctx.can("approve") || ctx.via === "member") throw new PermissionError("Credits are verified by the FinanceOS team or the CA.");
  const row = await ctx.db.getById("tds_credits", id);
  if (!row || row.business_id !== ctx.business.id) throw new ServiceError("Credit not found.");
  await ctx.db.update("tds_credits", [["id", "eq", id]], { status, verified_by: status === "unverified" ? null : ctx.user.id });
  await audit(ctx, { action: "tds_credit.status", entityType: "tds_credit", entityId: id, summary: `${row.kind.toUpperCase()} credit from ${row.deductor_name} marked ${status}`, before: { status: row.status }, after: { status } });
}

// ── GST support (from the ledger) ───────────────────────────────────────────────────────

/** Monthly GST output and input tax from posted entries — the same lines the returns are prepared from. */
export async function gstSummary(ctx: Pick<Ctx, "db" | "business" | "today">) {
  const fy = financialYear(ctx.today, ctx.business.financial_year_start_month);
  const ledger = await loadLedger(ctx.db, ctx.business.id);
  const byCode = new Map(ledger.accounts.map((a) => [a.id, a.code]));
  const outputCodes = new Set<string>([SYSTEM_CODES.gstOutputCgst, SYSTEM_CODES.gstOutputSgst, SYSTEM_CODES.gstOutputIgst]);
  const inputCodes = new Set<string>([SYSTEM_CODES.gstInputCgst, SYSTEM_CODES.gstInputSgst, SYSTEM_CODES.gstInputIgst]);
  const months = monthsBetween(fy.from, ctx.today < fy.to ? ctx.today : fy.to);
  const rows = months.map((m) => ({ month: m, output: 0, input: 0 }));
  for (const l of ledger.posted) {
    if (l.entry_date < fy.from || l.entry_date > fy.to) continue;
    const code = byCode.get(l.account_id) ?? "";
    const row = rows.find((r) => r.month === monthKey(l.entry_date));
    if (!row) continue;
    if (outputCodes.has(code)) row.output = fromPaise(toPaise(row.output) + toPaise(l.credit) - toPaise(l.debit));
    if (inputCodes.has(code)) row.input = fromPaise(toPaise(row.input) + toPaise(l.debit) - toPaise(l.credit));
  }
  return { fy, rows: rows.map((r) => ({ ...r, net: fromPaise(toPaise(r.output) - toPaise(r.input)) })) };
}

export type { TaxEntityCategory };
