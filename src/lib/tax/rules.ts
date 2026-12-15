import type { TaxEntityCategory } from "@/lib/db/schema";
import type { TaxRuleConfig } from "./engine";

/**
 * Draft tax-rule configurations shipped with FinanceOS.
 *
 * THESE ARE UNVERIFIED DRAFTS. They are loaded with status "pending_review" and no
 * last-verified date, so the engine refuses to use them until an authorised tax professional
 * (a reviewer at a FinanceOS partner CA firm) checks every value against the law in force
 * for the tax year, records the verification date and approves the version. Values reflect
 * the structure of Indian company/firm taxation as commonly applied; section references for
 * the Income-tax Act, 2025 must be confirmed by the reviewer.
 */

export interface RuleDraft {
  rule_key: string;
  label: string;
  entity_category: TaxEntityCategory;
  regime: string;
  config: TaxRuleConfig;
  source_references: string[];
}

const INSTALMENTS = [
  { label: "1st instalment", due: "06-15", cumulative_pct: 15 },
  { label: "2nd instalment", due: "09-15", cumulative_pct: 45 },
  { label: "3rd instalment", due: "12-15", cumulative_pct: 75 },
  { label: "4th instalment", due: "03-15", cumulative_pct: 100 },
];

const INTEREST = [
  "Interest for deferment of advance-tax instalments (1% per month on the shortfall, as under the former section 234C) — reviewer to assess.",
  "Interest for default in payment of advance tax (1% per month where less than 90% of assessed tax is paid, as under the former section 234B) — reviewer to assess.",
];

const SOURCES = [
  "Income-tax Act, 2025 and the Finance Act for the tax year — confirm the rate, surcharge and advance-tax provisions",
  "https://www.incometax.gov.in/ (Income Tax Department e-filing portal)",
  "https://incometaxindia.gov.in/ (Acts, rules and rate charts)",
];

export const RULE_REGIMES: Record<TaxEntityCategory, { value: string; label: string }[]> = {
  domestic_company: [
    { value: "company_concessional", label: "Concessional regime (no exemptions/incentives; formerly s.115BAA)" },
    { value: "company_normal", label: "Normal provisions" },
  ],
  firm_llp: [{ value: "firm_standard", label: "Partnership firm / LLP" }],
  individual_huf: [{ value: "individual", label: "Individual / HUF (not modelled — professional review)" }],
};

export const ENTITY_LABELS: Record<TaxEntityCategory, string> = {
  domestic_company: "Domestic company",
  firm_llp: "Partnership firm / LLP",
  individual_huf: "Individual / HUF (proprietorship)",
};

export const DEFAULT_RULE_DRAFTS: RuleDraft[] = [
  {
    rule_key: "in-company-concessional",
    label: "Domestic company — concessional regime",
    entity_category: "domestic_company",
    regime: "company_concessional",
    source_references: SOURCES,
    config: {
      slabs: [{ up_to: null, rate: 22 }],
      surcharge: [{ above: 0, rate: 10 }],
      cess_rate: 4,
      round_income_to: 10,
      round_tax_to: 10,
      advance_tax_threshold: 10000,
      instalments: INSTALMENTS,
      interest_rules: INTEREST,
      not_modelled: ["Conditions for opting into the concessional regime", "Set-off of brought-forward losses and unabsorbed depreciation"],
    },
  },
  {
    rule_key: "in-company-normal",
    label: "Domestic company — normal provisions",
    entity_category: "domestic_company",
    regime: "company_normal",
    source_references: SOURCES,
    config: {
      base_rate_by_turnover: { turnover_up_to: 4_000_000_000, rate: 25, else_rate: 30, reference_year_note: "turnover limit applies to a specified earlier year — reviewer to confirm" },
      slabs: [{ up_to: null, rate: 25 }],
      surcharge: [
        { above: 10_000_000, rate: 7 },
        { above: 100_000_000, rate: 12 },
      ],
      cess_rate: 4,
      round_income_to: 10,
      round_tax_to: 10,
      advance_tax_threshold: 10000,
      instalments: INSTALMENTS,
      interest_rules: INTEREST,
      not_modelled: ["Minimum alternate tax", "Marginal relief on surcharge", "Set-off of brought-forward losses and unabsorbed depreciation"],
    },
  },
  {
    rule_key: "in-firm-llp",
    label: "Partnership firm / LLP",
    entity_category: "firm_llp",
    regime: "firm_standard",
    source_references: SOURCES,
    config: {
      slabs: [{ up_to: null, rate: 30 }],
      surcharge: [{ above: 10_000_000, rate: 12 }],
      cess_rate: 4,
      round_income_to: 10,
      round_tax_to: 10,
      advance_tax_threshold: 10000,
      instalments: INSTALMENTS,
      interest_rules: INTEREST,
      not_modelled: ["Alternate minimum tax", "Partner remuneration and interest limits", "Marginal relief on surcharge"],
    },
  },
];
