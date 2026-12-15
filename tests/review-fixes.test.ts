import { describe, expect, test } from "vitest";
import { buildInvoicePosting, inputTaxCreditAvailable } from "@/lib/accounting/posting-rules";
import { DEFAULT_CHART_OF_ACCOUNTS } from "@/lib/accounting/chart-of-accounts";
import { nextInQueue } from "@/lib/documents/queue";
import { auditHref, auditLabel } from "@/lib/audit/labels";
import type { AccountRow } from "@/lib/db/schema";

const accounts = DEFAULT_CHART_OF_ACCOUNTS.map((a) => ({ ...a, id: `acc-${a.code}`, business_id: "b1", description: null, is_system: true, is_active: true, created_at: "" })) as unknown as AccountRow[];

describe("input tax credit rule (shared by review preview and posting)", () => {
  test("needs both the business GSTIN and the supplier GSTIN", () => {
    expect(inputTaxCreditAvailable("purchase", "29AACCA1234F1Z4", "29ABCDE1234F1Z5")).toBe(true);
    expect(inputTaxCreditAvailable("purchase", "29AACCA1234F1Z4", null)).toBe(false);
    expect(inputTaxCreditAvailable("purchase", null, "29ABCDE1234F1Z5")).toBe(false);
    expect(inputTaxCreditAvailable("sales", "29AACCA1234F1Z4", null)).toBeUndefined();
  });

  test("a purchase without the supplier's GSTIN books GST into the cost, with no input credit lines", () => {
    const itc = inputTaxCreditAvailable("purchase", "29AACCA1234F1Z4", null);
    const r = buildInvoicePosting({ direction: "purchase", inputTaxCredit: itc, kind: "invoice", subtotal: 14500, cgst: 1305, sgst: 1305, igst: 0, total: 17110, mainAccountId: "acc-6900", label: "x" }, accounts);
    expect(r.ok).toBe(true);
    expect(r.lines.map((l) => [l.account_id, l.debit, l.credit])).toEqual([
      ["acc-6900", 17110, 0],
      ["acc-2000", 0, 17110],
    ]);
  });
});

describe("review queue", () => {
  test("moves to the next document, wrapping from the last back to the first", () => {
    expect(nextInQueue(["a", "b", "c"], "a")).toBe("b");
    expect(nextInQueue(["a", "b", "c"], "b")).toBe("c");
    expect(nextInQueue(["a", "b"], "b")).toBe("a");
    expect(nextInQueue(["a"], "a")).toBeNull();
    expect(nextInQueue(["a", "b"], "x")).toBe("a");
  });
});

import { computeAdvanceTax, type RuleForEngine } from "@/lib/tax/engine";
import { DEFAULT_RULE_DRAFTS } from "@/lib/tax/rules";

describe("advance tax paid in excess", () => {
  const draft = DEFAULT_RULE_DRAFTS[0];
  const rule: RuleForEngine = { id: "r1", rule_key: draft.rule_key, version: 1, label: draft.label, tax_year: "2026-27", entity_category: draft.entity_category, regime: draft.regime, status: "approved", last_verified_on: "2026-12-01", config: draft.config, source_references: draft.source_references };
  const inputs = (paid: number) => ({
    tax_year: "2026-27",
    entity_category: draft.entity_category,
    regime: draft.regime,
    business_profit: 212666.67,
    profit_basis: "operator_estimate" as const,
    other_income: 0,
    adjustments: [],
    turnover: null,
    tds_tcs_credits: 0,
    unverified_credits: 0,
    advance_tax_payments: paid ? [{ date: "2026-09-10", amount: paid }] : [],
    prior_year_tax: null,
    as_of: "2026-12-15",
  });

  test("is reported, not hidden behind a zero remaining liability", () => {
    const r = computeAdvanceTax(inputs(85000), rule);
    if (r.status !== "computed") throw new Error(r.status);
    expect(r.remaining).toBe(0);
    expect(r.excess_paid).toBeCloseTo(85000 - r.net_liability, 2);
    expect(r.excess_paid).toBeGreaterThan(0);
    expect(r.steps.at(-1)?.label).toBe("Advance tax paid in excess of the estimate");
  });

  test("is zero when nothing is overpaid", () => {
    const r = computeAdvanceTax(inputs(0), rule);
    if (r.status !== "computed") throw new Error(r.status);
    expect(r.excess_paid).toBe(0);
    expect(r.remaining).toBe(r.net_liability);
  });
});

describe("audit log labels", () => {
  test("turns event codes into plain English with an area", () => {
    expect(auditLabel("journal_entry.posted")).toEqual({ label: "Journal entry posted", category: "Accounting" });
    expect(auditLabel("reconciliation.match_undone")).toEqual({ label: "Reconciliation match undone", category: "Bank & reconciliation" });
    expect(auditLabel("document.extraction_edited")).toEqual({ label: "Document fields corrected", category: "Documents" });
    expect(auditLabel("something_new.happened")).toEqual({ label: "Something new happened", category: "Other" });
  });
  test("links records that have a page", () => {
    expect(auditHref("journal_entry", "e1")).toBe("/accounting/entries/e1");
    expect(auditHref("ca_firm", "f1")).toBeNull();
    expect(auditHref("document", null)).toBeNull();
  });
});

describe("greeting name", () => {
  test("skips professional titles", async () => {
    const { firstNameOf } = await import("@/lib/names");
    expect(firstNameOf("CA Kavya Iyer (demo reviewer)")).toBe("Kavya");
    expect(firstNameOf("Dr. Anil Rao")).toBe("Anil");
    expect(firstNameOf("Priya Nair")).toBe("Priya");
    expect(firstNameOf("CA")).toBe("CA");
    expect(firstNameOf(null)).toBe("");
  });
});
