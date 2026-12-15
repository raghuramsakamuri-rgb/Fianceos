/**
 * Statutory compliance calendar — CONFIGURABLE RULES, not hardcoded dates.
 *
 * Each rule describes how the *standard* due date is derived under the governing law
 * (e.g. "GSTR-3B: 20th of the following month for monthly filers"). FinanceOS turns rules
 * into tasks for a chosen period. It deliberately does NOT know about government
 * extensions, QRMP state-wise staggering or one-off notifications: every generated task
 * says so and must be verified against the official CBIC / CBDT / MCA notifications.
 *
 * `lastReviewed` records when a human last checked the rule text. Update rules here (or
 * move them to a database table) as the law changes.
 */
import type { ComplianceCategory } from "@/lib/db/schema";

export type RuleSchedule =
  | { kind: "monthly"; dayOfNextMonth: number; marchOverride?: { month: number; day: number } }
  | { kind: "quarterly"; dates: { quarterEndMonth: number; dueMonth: number; dueDay: number; dueYearOffset: number }[] }
  | { kind: "annual_fy"; dueMonth: number; dueDay: number; /** months after FY end */ fyOffsetYears: number }
  | { kind: "installments"; dates: { month: number; day: number; label: string }[] };

export interface ComplianceRule {
  id: string;
  title: string;
  form: string;
  category: ComplianceCategory;
  description: string;
  appliesTo: string;
  schedule: RuleSchedule;
  authority: string;
  lastReviewed: string;
}

export const COMPLIANCE_RULES: ComplianceRule[] = [
  {
    id: "gstr1-monthly",
    title: "GSTR-1 (outward supplies)",
    form: "GSTR-1",
    category: "gst",
    description: "Statement of outward supplies for the month.",
    appliesTo: "GST-registered businesses filing monthly (not opted into QRMP).",
    schedule: { kind: "monthly", dayOfNextMonth: 11 },
    authority: "CBIC / GST Council",
    lastReviewed: "2026-12-01",
  },
  {
    id: "gstr3b-monthly",
    title: "GSTR-3B (summary return & tax payment)",
    form: "GSTR-3B",
    category: "gst",
    description: "Summary return with payment of GST for the month.",
    appliesTo: "GST-registered businesses filing monthly (not opted into QRMP).",
    schedule: { kind: "monthly", dayOfNextMonth: 20 },
    authority: "CBIC / GST Council",
    lastReviewed: "2026-12-01",
  },
  {
    id: "tds-payment",
    title: "TDS / TCS deposit",
    form: "Challan ITNS 281",
    category: "tds",
    description: "Deposit tax deducted at source during the month. Tax deducted in March is due by 30 April.",
    appliesTo: "Businesses that deduct TDS (salaries, contractors, rent, professional fees…).",
    schedule: { kind: "monthly", dayOfNextMonth: 7, marchOverride: { month: 4, day: 30 } },
    authority: "CBDT / Income Tax Department",
    lastReviewed: "2026-12-01",
  },
  {
    id: "tds-return-quarterly",
    title: "Quarterly TDS return",
    form: "Form 24Q / 26Q",
    category: "tds",
    description: "Quarterly statement of TDS deducted and deposited.",
    appliesTo: "Businesses that deduct TDS.",
    schedule: {
      kind: "quarterly",
      dates: [
        { quarterEndMonth: 6, dueMonth: 7, dueDay: 31, dueYearOffset: 0 },
        { quarterEndMonth: 9, dueMonth: 10, dueDay: 31, dueYearOffset: 0 },
        { quarterEndMonth: 12, dueMonth: 1, dueDay: 31, dueYearOffset: 1 },
        { quarterEndMonth: 3, dueMonth: 5, dueDay: 31, dueYearOffset: 0 },
      ],
    },
    authority: "CBDT / Income Tax Department",
    lastReviewed: "2026-12-01",
  },
  {
    id: "advance-tax",
    title: "Advance tax instalment",
    form: "Challan ITNS 280",
    category: "advance_tax",
    description: "Advance tax instalments: 15% by 15 June, 45% by 15 September, 75% by 15 December, 100% by 15 March (cumulative).",
    appliesTo: "Taxpayers whose estimated tax liability for the year is ₹10,000 or more.",
    schedule: {
      kind: "installments",
      dates: [
        { month: 6, day: 15, label: "1st instalment (15%)" },
        { month: 9, day: 15, label: "2nd instalment (45%)" },
        { month: 12, day: 15, label: "3rd instalment (75%)" },
        { month: 3, day: 15, label: "4th instalment (100%)" },
      ],
    },
    authority: "CBDT / Income Tax Department",
    lastReviewed: "2026-12-01",
  },
  {
    id: "tax-audit-report",
    title: "Tax audit report",
    form: "Form 3CA/3CB-3CD",
    category: "income_tax",
    description: "Tax audit report for the financial year.",
    appliesTo: "Businesses liable to tax audit under section 44AB.",
    schedule: { kind: "annual_fy", dueMonth: 9, dueDay: 30, fyOffsetYears: 0 },
    authority: "CBDT / Income Tax Department",
    lastReviewed: "2026-12-01",
  },
  {
    id: "itr-audit",
    title: "Income tax return (audit cases)",
    form: "ITR-6 / ITR-3",
    category: "income_tax",
    description: "Income tax return for the financial year for companies and businesses requiring audit.",
    appliesTo: "Companies and assessees liable to audit.",
    schedule: { kind: "annual_fy", dueMonth: 10, dueDay: 31, fyOffsetYears: 0 },
    authority: "CBDT / Income Tax Department",
    lastReviewed: "2026-12-01",
  },
  {
    id: "gstr9-annual",
    title: "GST annual return",
    form: "GSTR-9",
    category: "gst",
    description: "Annual GST return for the financial year.",
    appliesTo: "GST-registered businesses above the notified turnover threshold.",
    schedule: { kind: "annual_fy", dueMonth: 12, dueDay: 31, fyOffsetYears: 0 },
    authority: "CBIC / GST Council",
    lastReviewed: "2026-12-01",
  },
  {
    id: "roc-aoc4",
    title: "Financial statements filing with ROC",
    form: "AOC-4",
    category: "roc",
    description: "Filing of financial statements within 30 days of the AGM. Due date shown assumes the AGM is held on 30 September.",
    appliesTo: "Private and public limited companies.",
    schedule: { kind: "annual_fy", dueMonth: 10, dueDay: 30, fyOffsetYears: 0 },
    authority: "Ministry of Corporate Affairs",
    lastReviewed: "2026-12-01",
  },
  {
    id: "roc-mgt7",
    title: "Annual return with ROC",
    form: "MGT-7 / MGT-7A",
    category: "roc",
    description: "Annual return within 60 days of the AGM. Due date shown assumes the AGM is held on 30 September.",
    appliesTo: "Private and public limited companies.",
    schedule: { kind: "annual_fy", dueMonth: 11, dueDay: 29, fyOffsetYears: 0 },
    authority: "Ministry of Corporate Affairs",
    lastReviewed: "2026-12-01",
  },
];

export const STATUTORY_DISCLAIMER =
  "Standard due date derived from the statutory rule. Government extensions and special notifications are not tracked automatically — verify on the official portal before filing.";
