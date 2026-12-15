import { describe, expect, test } from "vitest";
import { makeGstin, validateGstin, validatePan, gstinCheckChar } from "@/lib/gst";
import { parseMoney } from "@/lib/money";
import { financialYear, parseFlexibleDate, previousPeriod, resolvePeriod } from "@/lib/dates";
import { parseBankStatementGrid } from "@/lib/parsing/bank-statement";
import { bankTxnFingerprint, findPossibleDuplicates, suggestMatches, findDiscrepancies } from "@/lib/reconciliation/engine";
import { validateExtraction } from "@/lib/agents/validate-extraction";
import { emptyExtraction } from "@/lib/agents/extraction-schema";
import { extractInvoiceHeuristically } from "@/lib/parsing/invoice-heuristics";
import { renderInvoicePdf } from "@/lib/pdf-writer";
import { extractPdfText } from "@/lib/parsing/pdf";
import { expandRules } from "@/lib/services/compliance";
import { COMPLIANCE_RULES } from "@/config/compliance-rules";

describe("GST identifiers", () => {
  test("GSTIN checksum validation", () => {
    const g = makeGstin("29", "AACCA1234F");
    expect(validateGstin(g).valid).toBe(true);
    const wrong = g.slice(0, 14) + (g[14] === "A" ? "B" : "A");
    expect(validateGstin(wrong).valid).toBe(false);
    expect(validateGstin("99AACCA1234F1Z5").valid).toBe(false);
    // Published example GSTIN with known check digit
    expect(gstinCheckChar("27AAPFU0939F1Z")).toBe("V");
  });
  test("PAN format", () => {
    expect(validatePan("ABCDE1234F")).toBe(true);
    expect(validatePan("ABCD1234F")).toBe(false);
  });
});

describe("money and dates", () => {
  test("parses Indian money formats without guessing", () => {
    expect(parseMoney("₹1,23,456.78")).toBe(123456.78);
    expect(parseMoney("(500.00)")).toBe(-500);
    expect(parseMoney("1,000 Dr")).toBe(1000);
    expect(parseMoney("abc")).toBeNull();
    expect(parseMoney("")).toBeNull();
  });
  test("parses Indian date formats and rejects invalid ones", () => {
    expect(parseFlexibleDate("05/12/2026")).toBe("2026-12-05");
    expect(parseFlexibleDate("05-Dec-26")).toBe("2026-12-05");
    expect(parseFlexibleDate("5 December 2026")).toBe("2026-12-05");
    expect(parseFlexibleDate("2026-12-05")).toBe("2026-12-05");
    expect(parseFlexibleDate("31/02/2026")).toBeNull();
    expect(parseFlexibleDate("hello")).toBeNull();
  });
  test("Indian financial year and periods", () => {
    expect(financialYear("2026-12-15").from).toBe("2026-04-01");
    expect(financialYear("2026-02-01").label).toBe("FY 2025-26");
    expect(resolvePeriod("last_month", { today: "2026-01-10" }).from).toBe("2025-12-01");
    expect(previousPeriod({ from: "2026-10-01", to: "2026-12-31" })).toEqual({ from: "2026-07-01", to: "2026-09-30" });
  });
});

describe("bank statement parser", () => {
  test("reads an HDFC-style export and skips footer rows", () => {
    const grid = [
      ["HDFC BANK Ltd.", null, null],
      ["Statement of account"],
      ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"],
      ["01/12/26", "NEFT CR-ACME", "UTR1", "01/12/26", "", "1,18,000.00", "2,18,000.00"],
      ["02/12/26", "POS AMAZON", "POS2", "02/12/26", "2,360.00", "", "2,15,640.00"],
      ["", "*** End of statement ***", "", "", "", "", ""],
    ];
    const r = parseBankStatementGrid(grid);
    expect(r.transactions).toHaveLength(2);
    expect(r.transactions[0]).toMatchObject({ txn_date: "2026-12-01", credit: 118000, debit: 0, balance: 218000 });
    expect(r.transactions[1]).toMatchObject({ debit: 2360, credit: 0 });
  });
  test("handles single amount column with Dr/Cr", () => {
    const r = parseBankStatementGrid([
      ["Transaction Date", "Description", "Amount", "Dr/Cr"],
      ["2026-12-01", "Salary", "50000", "DR"],
      ["2026-12-02", "Refund", "100", "CR"],
    ]);
    expect(r.transactions.map((t) => [t.debit, t.credit])).toEqual([
      [50000, 0],
      [0, 100],
    ]);
  });
  test("reports an unrecognised file instead of guessing", () => {
    expect(parseBankStatementGrid([["foo", "bar"], ["1", "2"]]).transactions).toHaveLength(0);
  });
});

describe("reconciliation engine", () => {
  const bank = [
    { id: "t1", txn_date: "2026-12-05", description: "NEFT CR-URBAN NEST RETAIL-ACME S 0107", reference: "HDFCN53390475", debit: 0, credit: 312700 },
    { id: "t2", txn_date: "2026-12-04", description: "BANK CHARGES", reference: null, debit: 590, credit: 0 },
    { id: "t3", txn_date: "2026-12-09", description: "NEFT DR-NORTHWIND PACKAGING", reference: null, debit: 50000, credit: 0 },
  ];
  const ledger = [
    { journal_entry_id: "e1", entry_date: "2026-12-04", amount: 312700, text: "Receipt from Urban Nest Retail Pvt Ltd against ACME/S/0107 (ref UTR HDFCN53390475)" },
    { journal_entry_id: "e2", entry_date: "2026-12-08", amount: -49500, text: "Payment to Northwind Packaging Pvt Ltd" },
  ];
  test("suggests exact-amount matches with reasons; never matches different amounts", () => {
    const s = suggestMatches(bank, ledger);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ bankTransactionId: "t1", journalEntryId: "e1", highConfidence: true });
    expect(s[0].reasons).toContain("Reference number matches");
  });
  test("flags near-miss amounts as discrepancies", () => {
    const d = findDiscrepancies(bank, ledger);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ bankTransactionId: "t3", journalEntryId: "e2", difference: -500 });
  });
  test("duplicate detection and stable fingerprints", () => {
    const dupes = findPossibleDuplicates([...bank, { ...bank[1], id: "t4" }]);
    expect(dupes.get("t4")).toBe("t2");
    const f = { txn_date: "2026-12-01", description: " NEFT  CR ", debit: 0, credit: 10, reference: "a-1", balance: 5 };
    expect(bankTxnFingerprint(f)).toBe(bankTxnFingerprint({ ...f, description: "neft cr" }));
  });
});

describe("document extraction & validation", () => {
  test("rule-based extraction reads a generated GST invoice end to end", async () => {
    const buyerGstin = makeGstin("29", "AACCA1234F");
    const { pdf, total } = renderInvoicePdf({
      seller: { name: "Kaveri Office Supplies Pvt Ltd", address: "Bengaluru", gstin: makeGstin("29", "AAICK7788L") },
      buyer: { name: "Acme Commerce Pvt. Ltd.", address: "Bengaluru", gstin: buyerGstin },
      number: "KOS/26-27/1234",
      date: "10/12/2026",
      dueDate: "09/01/2027",
      placeOfSupply: "Karnataka",
      items: [{ description: "Copier paper", hsn: "4802", qty: 10, rate: 1450 }],
      taxMode: "intra",
      taxRate: 18,
    });
    const { text } = await extractPdfText(pdf);
    const ex = extractInvoiceHeuristically(text, { businessName: "Acme Commerce Pvt. Ltd.", businessGstin: buyerGstin });
    const v = validateExtraction(ex, { today: "2026-12-15", businessGstin: buyerGstin });
    expect(v.extraction.doc_type.value).toBe("purchase_invoice");
    expect(v.extraction.seller_name.value).toBe("Kaveri Office Supplies Pvt Ltd");
    expect(v.extraction.invoice_number.value).toBe("KOS/26-27/1234");
    expect(v.extraction.invoice_date.value).toBe("2026-12-10");
    expect(v.extraction.subtotal.value).toBe(14500);
    expect(v.extraction.cgst.value).toBe(1305);
    expect(v.extraction.grand_total.value).toBe(total);
    expect(v.blocking).toEqual([]);
  });
  test("missing or inconsistent data is flagged, never filled in", () => {
    const ex = emptyExtraction("purchase_invoice");
    ex.subtotal = { value: 1000, confidence: 0.9 };
    ex.cgst = { value: 90, confidence: 0.9 };
    ex.sgst = { value: 90, confidence: 0.9 };
    ex.grand_total = { value: 1500, confidence: 0.9 };
    const v = validateExtraction(ex, { today: "2026-12-15" });
    expect(v.blocking.some((b) => b.includes("does not match grand total"))).toBe(true);
    expect(v.blocking.some((b) => b.includes("invoice number"))).toBe(true);
    expect(v.extraction.invoice_number.value).toBeNull();
    expect(v.overallConfidence).toBe(0);
  });
  test("future dates and invalid GSTINs lower confidence", () => {
    const ex = emptyExtraction("purchase_invoice");
    ex.invoice_date = { value: "2027-05-01", confidence: 0.95 };
    ex.seller_gstin = { value: "29ABCDE1234F1Z9", confidence: 0.95 };
    const v = validateExtraction(ex, { today: "2026-12-15" });
    expect(v.extraction.invoice_date.confidence).toBeLessThan(0.8);
    expect(v.extraction.seller_gstin.confidence).toBeLessThan(0.8);
  });
});

describe("compliance rules", () => {
  test("expands monthly, quarterly and instalment rules into concrete due dates", () => {
    const occ = expandRules(COMPLIANCE_RULES, "2026-12-01", "2027-01-31");
    const ids = occ.map((o) => `${o.rule.id}:${o.dueDate}`);
    expect(ids).toContain("gstr3b-monthly:2026-12-20");
    expect(ids).toContain("advance-tax:2026-12-15");
    expect(ids).toContain("tds-return-quarterly:2027-01-31");
    expect(occ.find((o) => o.rule.id === "tds-return-quarterly")?.periodLabel).toBe("Q3 FY 2026-27");
  });
  test("TDS for March is due 30 April", () => {
    const occ = expandRules(COMPLIANCE_RULES.filter((r) => r.id === "tds-payment"), "2027-04-01", "2027-04-30");
    // March's deposit moves to 30 April, so nothing falls on 7 April.
    expect(occ.map((o) => o.dueDate)).toEqual(["2027-04-30"]);
  });
});

describe("regression: seller without GSTIN", () => {
  test("a purchase from an unregistered supplier is not mistaken for a sale", async () => {
    const acme = makeGstin("29", "AACCA1234F");
    const { pdf } = renderInvoicePdf({
      seller: { name: "Kaveri Electricals", address: "Jayanagar, Bengaluru", gstin: null },
      buyer: { name: "Acme Commerce Pvt. Ltd.", address: "Indiranagar, Bengaluru", gstin: acme },
      number: "KE-7781",
      date: "11/12/2026",
      placeOfSupply: "Karnataka",
      items: [{ description: "Warehouse lighting repair", hsn: "995461", qty: 1, rate: 14500 }],
      taxMode: "intra",
      taxRate: 18,
    });
    const { text } = await extractPdfText(pdf);
    const ex = extractInvoiceHeuristically(text, { businessName: "Acme Commerce Pvt. Ltd.", businessGstin: acme });
    expect(ex.seller_gstin.value).toBeNull();
    expect(ex.buyer_gstin.value).toBe(acme);
    expect(ex.doc_type.value).toBe("purchase_invoice");
  });
  test("business GSTIN paired with a different company name is flagged", () => {
    const acme = makeGstin("29", "AACCA1234F");
    const ex = emptyExtraction("sales_invoice");
    ex.seller_name = { value: "Kaveri Electricals", confidence: 0.9 };
    ex.seller_gstin = { value: acme, confidence: 0.9 };
    const v = validateExtraction(ex, { today: "2026-12-15", businessGstin: acme, businessName: "Acme Commerce Pvt. Ltd." });
    expect(v.warnings.some((w) => w.includes("check who issued"))).toBe(true);
    expect(v.extraction.doc_type.confidence).toBeLessThan(0.8);
  });
});
