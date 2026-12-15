/**
 * Deterministic advance-tax engine. Pure functions, integer paise, no I/O and no AI.
 *
 * It never decides which rule applies on its own: the caller passes one rule version, and
 * the engine refuses to compute (status "professional_review_required") when that rule is
 * missing, unapproved, for a different tax year, or for a different entity/regime. Every
 * figure in the result carries the steps that produced it.
 */
import { fromPaise, toPaise } from "@/lib/money";

export const TAX_ENGINE_VERSION = "tax-engine/1.0.0";

export interface Slab {
  /** Upper bound of the slab in rupees; null for the top slab. */
  up_to: number | null;
  /** Rate in percent, e.g. 22 for 22%. */
  rate: number;
}

export interface SurchargeBand {
  /** Surcharge applies when taxable income exceeds this amount (rupees). */
  above: number;
  rate: number;
}

export interface Instalment {
  label: string;
  /** Due date as MM-DD within the tax year (the year is resolved from the tax year). */
  due: string;
  cumulative_pct: number;
}

export interface TaxRuleConfig {
  /** Optional turnover-based base rate (e.g. lower company rate up to a turnover limit). */
  base_rate_by_turnover?: { turnover_up_to: number; rate: number; else_rate: number; reference_year_note: string };
  slabs: Slab[];
  surcharge: SurchargeBand[];
  cess_rate: number;
  round_income_to: number;
  round_tax_to: number;
  advance_tax_threshold: number;
  instalments: Instalment[];
  interest_rules: string[];
  not_modelled: string[];
}

export interface RuleForEngine {
  id: string;
  rule_key: string;
  version: number;
  label: string;
  tax_year: string;
  entity_category: string;
  regime: string;
  status: string;
  last_verified_on: string | null;
  config: TaxRuleConfig;
  source_references: string[];
}

export interface Adjustment {
  label: string;
  kind: "addition" | "deduction";
  amount: number;
}

export interface TaxInputs {
  tax_year: string;
  entity_category: string;
  regime: string | null;
  /** Business profit estimate for the full tax year (rupees). */
  business_profit: number | null;
  profit_basis: "operator_estimate" | "annualised_books" | "books_to_date" | null;
  other_income: number;
  adjustments: Adjustment[];
  turnover: number | null;
  tds_tcs_credits: number;
  unverified_credits: number;
  advance_tax_payments: { date: string; amount: number }[];
  prior_year_tax: number | null;
  as_of: string;
}

export interface Step {
  label: string;
  amount: number;
  note?: string;
}

export interface InstalmentPosition {
  label: string;
  due_date: string;
  cumulative_pct: number;
  required_cumulative: number;
  paid_by_due: number;
  shortfall: number;
  state: "past" | "upcoming";
}

export type TaxResult =
  | {
      status: "professional_review_required";
      reasons: string[];
      missing: string[];
      engine_version: string;
    }
  | {
      status: "computed";
      engine_version: string;
      rule: { id: string; key: string; version: number; label: string; last_verified_on: string | null; sources: string[] };
      taxable_income: number;
      base_rate: number;
      tax_before_surcharge: number;
      surcharge_rate: number;
      surcharge: number;
      cess: number;
      gross_liability: number;
      credits: number;
      net_liability: number;
      advance_tax_applicable: boolean;
      advance_tax_paid: number;
      remaining: number;
      /** Advance tax paid beyond the estimated liability (absent on results saved before it existed). */
      excess_paid?: number;
      instalments: InstalmentPosition[];
      current_shortfall: number;
      next_instalment: InstalmentPosition | null;
      steps: Step[];
      missing: string[];
      assumptions: string[];
      flags: string[];
    };

/** `ratePct`% of an amount in paise, rounded half-up, exact for any size (BigInt). */
const pct = (p: number, ratePct: number) => {
  const r = BigInt(Math.round(ratePct * 10000));
  return Number((BigInt(Math.round(p)) * r + BigInt(500000)) / BigInt(1000000));
};
const roundTo = (p: number, rupees: number) => (rupees > 0 ? Math.round(p / (rupees * 100)) * rupees * 100 : p);

/** "2026-27" → first and last calendar years of the tax year (April–March). */
export function taxYearBounds(taxYear: string) {
  const m = /^(\d{4})-(\d{2})$/.exec(taxYear);
  if (!m) throw new Error(`Invalid tax year ${taxYear}`);
  const start = Number(m[1]);
  return { start, from: `${start}-04-01`, to: `${start + 1}-03-31` };
}

export function instalmentDate(taxYear: string, mmdd: string) {
  const { start } = taxYearBounds(taxYear);
  const month = Number(mmdd.slice(0, 2));
  return `${month >= 4 ? start : start + 1}-${mmdd}`;
}

/** Why a rule may not be used for these inputs; empty when it may. */
export function ruleProblems(rule: RuleForEngine | null, inputs: Pick<TaxInputs, "tax_year" | "entity_category" | "regime">): string[] {
  if (!rule) return ["No tax-rule version exists for this tax year, entity type and regime."];
  const out: string[] = [];
  if (rule.status !== "approved") out.push(`Rule "${rule.label}" v${rule.version} has not been approved by an authorised tax professional.`);
  if (rule.tax_year !== inputs.tax_year) out.push(`Rule is for tax year ${rule.tax_year}, not ${inputs.tax_year}.`);
  if (rule.entity_category !== inputs.entity_category) out.push("Rule is for a different entity type.");
  if (inputs.regime && rule.regime !== inputs.regime) out.push("Rule is for a different tax regime.");
  if (!rule.last_verified_on) out.push("Rule has no last-verified date.");
  return out;
}

export function missingInformation(inputs: TaxInputs): string[] {
  const out: string[] = [];
  if (!inputs.regime) out.push("Tax regime / treatment has not been selected.");
  if (inputs.business_profit === null) out.push("Estimated business profit for the year has not been provided.");
  if (inputs.profit_basis === "books_to_date") out.push("Profit is based on books to date only — an estimate for the full year is still needed.");
  if (inputs.prior_year_tax === null) out.push("Previous year's tax information has not been provided.");
  if (inputs.unverified_credits > 0) out.push(`TDS/TCS credits of ₹${inputs.unverified_credits.toFixed(2)} are not yet verified against Form 26AS/AIS and are excluded.`);
  return out;
}

function slabTax(incomeP: number, slabs: Slab[]) {
  let remaining = incomeP;
  let lower = 0;
  let tax = 0;
  const parts: string[] = [];
  for (const s of slabs) {
    if (remaining <= 0) break;
    const upper = s.up_to === null ? Infinity : toPaise(s.up_to);
    const width = Math.min(remaining, upper - lower);
    if (width > 0) {
      const t = pct(width, s.rate);
      tax += t;
      parts.push(`${s.rate}% on ₹${fromPaise(width).toFixed(2)}`);
      remaining -= width;
    }
    lower = upper;
  }
  return { tax, parts };
}

export function computeAdvanceTax(inputs: TaxInputs, rule: RuleForEngine | null): TaxResult {
  const missing = missingInformation(inputs);
  const problems = ruleProblems(rule, inputs);
  if (inputs.entity_category === "individual_huf") problems.push("Individual and HUF computations depend on slabs, rebates and regime choices that this MVP does not model.");
  const blocking = [...problems, ...(inputs.business_profit === null ? ["An estimate of business profit is required."] : []), ...(!inputs.regime ? ["A tax regime must be selected."] : [])];
  if (blocking.length || !rule) {
    return { status: "professional_review_required", reasons: blocking, missing, engine_version: TAX_ENGINE_VERSION };
  }
  const c = rule.config;
  const steps: Step[] = [];
  const flags: string[] = [];
  const assumptions: string[] = [
    `Rule "${rule.label}" (v${rule.version}, last verified ${rule.last_verified_on}) is applied as configured.`,
    inputs.profit_basis === "annualised_books"
      ? "Business profit is the books' profit to date scaled to twelve months — a forecast, not an actual."
      : inputs.profit_basis === "operator_estimate"
        ? "Business profit is the estimate entered by the FinanceOS operator."
        : "Business profit is the profit in the books to date (actuals only).",
    "Only TDS/TCS credits marked verified are deducted.",
    "Advance tax paid is taken from recorded challans; no payment is assumed that is not recorded.",
    ...c.not_modelled.map((n) => `Not modelled: ${n}`),
  ];

  const profitP = toPaise(inputs.business_profit ?? 0);
  const otherP = toPaise(inputs.other_income);
  const BASIS_NOTES = { operator_estimate: "Estimate entered by the preparer", annualised_books: "Books to date, annualised", books_to_date: "Books to date" } as const;
  steps.push({ label: "Estimated business profit", amount: fromPaise(profitP), note: inputs.profit_basis ? BASIS_NOTES[inputs.profit_basis] : undefined });
  if (otherP) steps.push({ label: "Other income", amount: fromPaise(otherP) });
  let incomeP = profitP + otherP;
  for (const a of inputs.adjustments) {
    const p = toPaise(a.amount);
    incomeP += a.kind === "addition" ? p : -p;
    steps.push({ label: `${a.kind === "addition" ? "Add" : "Less"}: ${a.label}`, amount: fromPaise(a.kind === "addition" ? p : -p) });
  }
  const grossIncomeP = Math.max(0, incomeP);
  const taxableP = roundTo(grossIncomeP, c.round_income_to);
  steps.push({ label: `Taxable income (rounded to nearest ₹${c.round_income_to})`, amount: fromPaise(taxableP) });

  let slabs = c.slabs;
  let baseRate = c.slabs[0]?.rate ?? 0;
  if (c.base_rate_by_turnover) {
    const t = c.base_rate_by_turnover;
    if (inputs.turnover === null) {
      return { status: "professional_review_required", reasons: [`The rate depends on turnover (${t.reference_year_note}); turnover has not been provided.`], missing, engine_version: TAX_ENGINE_VERSION };
    }
    baseRate = inputs.turnover <= t.turnover_up_to ? t.rate : t.else_rate;
    slabs = [{ up_to: null, rate: baseRate }];
    assumptions.push(`Base rate ${baseRate}% chosen because turnover of ₹${inputs.turnover.toFixed(2)} is ${inputs.turnover <= t.turnover_up_to ? "within" : "above"} ₹${t.turnover_up_to.toFixed(2)} (${t.reference_year_note}).`);
  }
  const { tax: taxP, parts } = slabTax(taxableP, slabs);
  steps.push({ label: "Income tax", amount: fromPaise(taxP), note: parts.join(" + ") });

  const band = [...c.surcharge].sort((a, b) => b.above - a.above).find((b) => taxableP > toPaise(b.above));
  const surchargeRate = band?.rate ?? 0;
  const surchargeP = pct(taxP, surchargeRate);
  if (surchargeP) steps.push({ label: `Surcharge at ${surchargeRate}%`, amount: fromPaise(surchargeP) });
  for (const b of c.surcharge) {
    const edge = toPaise(b.above);
    if (taxableP > edge && taxableP <= edge + edge / 10) flags.push(`Taxable income is just above the ₹${b.above} surcharge threshold — marginal relief may apply and is not computed. Professional review required.`);
  }
  const cessP = pct(taxP + surchargeP, c.cess_rate);
  steps.push({ label: `Health & education cess at ${c.cess_rate}%`, amount: fromPaise(cessP) });
  const grossP = roundTo(taxP + surchargeP + cessP, c.round_tax_to);
  steps.push({ label: `Estimated tax liability (rounded to nearest ₹${c.round_tax_to})`, amount: fromPaise(grossP) });
  const creditsP = toPaise(inputs.tds_tcs_credits);
  if (creditsP) steps.push({ label: "Less: verified TDS/TCS credits", amount: -fromPaise(creditsP) });
  const netP = Math.max(0, grossP - creditsP);
  steps.push({ label: "Net tax payable for the year", amount: fromPaise(netP) });

  const applicable = netP >= toPaise(c.advance_tax_threshold);
  if (!applicable) flags.push(`Net liability is below ₹${c.advance_tax_threshold} — advance tax may not be required. Professional review required.`);
  const payments = [...inputs.advance_tax_payments].sort((a, b) => a.date.localeCompare(b.date));
  const paidP = payments.reduce((s, p) => s + toPaise(p.amount), 0);
  const instalments: InstalmentPosition[] = c.instalments.map((i) => {
    const due = instalmentDate(inputs.tax_year, i.due);
    const required = applicable ? pct(netP, i.cumulative_pct) : 0;
    const paidBy = payments.filter((p) => p.date <= due).reduce((s, p) => s + toPaise(p.amount), 0);
    return {
      label: i.label,
      due_date: due,
      cumulative_pct: i.cumulative_pct,
      required_cumulative: fromPaise(required),
      paid_by_due: fromPaise(paidBy),
      shortfall: fromPaise(Math.max(0, required - paidBy)),
      state: due < inputs.as_of ? "past" : "upcoming",
    };
  });
  const past = instalments.filter((i) => i.state === "past");
  const currentShortfall = past.length ? past[past.length - 1].shortfall : 0;
  if (currentShortfall > 0) flags.push(`Instalments due so far are short by ₹${currentShortfall.toFixed(2)}. Interest may apply — see the interest rules; it is not computed here.`);
  steps.push({ label: "Less: advance tax paid (recorded challans)", amount: -fromPaise(paidP) });
  const remainingP = Math.max(0, netP - paidP);
  const excessP = Math.max(0, paidP - netP);
  steps.push({ label: "Remaining estimated liability", amount: fromPaise(remainingP) });
  if (excessP > 0) {
    steps.push({ label: "Advance tax paid in excess of the estimate", amount: fromPaise(excessP), note: "Adjusted or refunded when the return is filed." });
    flags.push(`Advance tax paid exceeds the estimated liability by ₹${fromPaise(excessP).toFixed(2)}. Check the estimate, or expect it to be adjusted or refunded on filing.`);
  }

  return {
    status: "computed",
    engine_version: TAX_ENGINE_VERSION,
    rule: { id: rule.id, key: rule.rule_key, version: rule.version, label: rule.label, last_verified_on: rule.last_verified_on, sources: rule.source_references },
    taxable_income: fromPaise(taxableP),
    base_rate: baseRate,
    tax_before_surcharge: fromPaise(taxP),
    surcharge_rate: surchargeRate,
    surcharge: fromPaise(surchargeP),
    cess: fromPaise(cessP),
    gross_liability: fromPaise(grossP),
    credits: fromPaise(creditsP),
    net_liability: fromPaise(netP),
    advance_tax_applicable: applicable,
    advance_tax_paid: fromPaise(paidP),
    remaining: fromPaise(remainingP),
    excess_paid: fromPaise(excessP),
    instalments,
    current_shortfall: currentShortfall,
    next_instalment: instalments.find((i) => i.state === "upcoming") ?? null,
    steps,
    missing,
    assumptions,
    flags,
  };
}
