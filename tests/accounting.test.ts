import { describe, expect, test } from "vitest";
import { balanceSheet, cashFlowStatement, profitAndLoss, trialBalance, validateEntryLines, accountLedger, type PostedLine } from "@/lib/accounting/engine";
import { buildInvoicePosting, buildPaymentPosting } from "@/lib/accounting/posting-rules";
import { DEFAULT_CHART_OF_ACCOUNTS } from "@/lib/accounting/chart-of-accounts";
import type { AccountRow } from "@/lib/db/schema";

const accounts: AccountRow[] = DEFAULT_CHART_OF_ACCOUNTS.map((a, i) => ({
  ...a,
  id: `acc-${a.code}`,
  business_id: "b1",
  description: null,
  is_system: true,
  is_active: true,
  created_at: "",
  updated_at: "",
  ...(i < 0 ? {} : {}),
}));
const id = (code: string) => `acc-${code}`;

let entrySeq = 0;
function post(date: string, lines: { code: string; dr?: number; cr?: number }[]): PostedLine[] {
  const je = `je-${++entrySeq}`;
  return lines.map((l) => ({ journal_entry_id: je, account_id: id(l.code), debit: l.dr ?? 0, credit: l.cr ?? 0, entry_date: date, entry_number: entrySeq }));
}

describe("validateEntryLines", () => {
  test("accepts a balanced entry", () => {
    const v = validateEntryLines([
      { account_id: "a", debit: 100.1, credit: 0 },
      { account_id: "b", debit: 0, credit: 100.1 },
    ]);
    expect(v.ok).toBe(true);
  });
  test("rejects unbalanced, single-line, negative, both-sided and 3-decimal lines", () => {
    expect(validateEntryLines([{ account_id: "a", debit: 100, credit: 0 }, { account_id: "b", debit: 0, credit: 99.99 }]).ok).toBe(false);
    expect(validateEntryLines([{ account_id: "a", debit: 100, credit: 0 }]).ok).toBe(false);
    expect(validateEntryLines([{ account_id: "a", debit: -5, credit: 0 }, { account_id: "b", debit: 0, credit: -5 }]).ok).toBe(false);
    expect(validateEntryLines([{ account_id: "a", debit: 5, credit: 5 }, { account_id: "b", debit: 0, credit: 0 }]).ok).toBe(false);
    expect(validateEntryLines([{ account_id: "a", debit: 1.005, credit: 0 }, { account_id: "b", debit: 0, credit: 1.005 }]).ok).toBe(false);
  });
  test("rejects accounts outside the business", () => {
    const v = validateEntryLines([{ account_id: "x", debit: 1, credit: 0 }, { account_id: "y", debit: 0, credit: 1 }], new Set(["x"]));
    expect(v.ok).toBe(false);
  });
  test("drafts may be unbalanced only when allowed", () => {
    const lines = [{ account_id: "a", debit: 10, credit: 0 }, { account_id: "b", debit: 0, credit: 5 }];
    expect(validateEntryLines(lines, undefined, { allowUnbalanced: true }).ok).toBe(true);
    expect(validateEntryLines(lines).ok).toBe(false);
  });
  test("float drift does not break balance (0.1 + 0.2)", () => {
    const v = validateEntryLines([
      { account_id: "a", debit: 0.1, credit: 0 },
      { account_id: "b", debit: 0.2, credit: 0 },
      { account_id: "c", debit: 0, credit: 0.3 },
    ]);
    expect(v.ok).toBe(true);
  });
});

describe("GST posting rules", () => {
  test("intra-state purchase invoice: Dr expense + CGST + SGST, Cr payable", () => {
    const r = buildInvoicePosting({ direction: "purchase", kind: "invoice", subtotal: 1000, cgst: 90, sgst: 90, igst: 0, total: 1180, mainAccountId: id("6000"), label: "x" }, accounts);
    expect(r.ok).toBe(true);
    expect(validateEntryLines(r.lines).ok).toBe(true);
    expect(r.lines.find((l) => l.account_id === id("2000"))?.credit).toBe(1180);
    expect(r.lines.find((l) => l.account_id === id("1200"))?.debit).toBe(90);
  });
  test("inter-state sales invoice: Dr receivable, Cr revenue + IGST output", () => {
    const r = buildInvoicePosting({ direction: "sales", kind: "invoice", subtotal: 50000, cgst: 0, sgst: 0, igst: 9000, total: 59000, mainAccountId: id("4000"), label: "x" }, accounts);
    expect(r.ok).toBe(true);
    expect(r.lines.find((l) => l.account_id === id("1100"))?.debit).toBe(59000);
    expect(r.lines.find((l) => l.account_id === id("2102"))?.credit).toBe(9000);
  });
  test("sales credit note reverses the sale", () => {
    const r = buildInvoicePosting({ direction: "sales", kind: "credit_note", subtotal: 100, cgst: 9, sgst: 9, igst: 0, total: 118, mainAccountId: id("4000"), label: "x" }, accounts);
    expect(r.lines.find((l) => l.account_id === id("1100"))?.credit).toBe(118);
    expect(r.lines.find((l) => l.account_id === id("4000"))?.debit).toBe(100);
  });
  test("rounding up to ₹1 is booked as round-off; larger mismatch is refused", () => {
    const ok = buildInvoicePosting({ direction: "purchase", kind: "invoice", subtotal: 999.6, cgst: 89.96, sgst: 89.96, igst: 0, total: 1180, mainAccountId: id("6000"), label: "x" }, accounts);
    expect(ok.ok).toBe(true);
    expect(validateEntryLines(ok.lines).ok).toBe(true);
    const bad = buildInvoicePosting({ direction: "purchase", kind: "invoice", subtotal: 1000, cgst: 90, sgst: 90, igst: 0, total: 1250, mainAccountId: id("6000"), label: "x" }, accounts);
    expect(bad.ok).toBe(false);
  });
  test("IGST together with CGST/SGST is refused", () => {
    const r = buildInvoicePosting({ direction: "purchase", kind: "invoice", subtotal: 100, cgst: 9, sgst: 9, igst: 18, total: 136, mainAccountId: id("6000"), label: "x" }, accounts);
    expect(r.ok).toBe(false);
  });
  test("payment postings balance", () => {
    expect(validateEntryLines(buildPaymentPosting("sales", 500, id("1010"), accounts, {}, "r")).ok).toBe(true);
    expect(validateEntryLines(buildPaymentPosting("purchase", 500, id("1010"), accounts, {}, "p")).ok).toBe(true);
  });
});

describe("financial statements", () => {
  const lines = [
    ...post("2025-04-01", [{ code: "1010", dr: 100000 }, { code: "3000", cr: 100000 }]),
    ...post("2025-06-10", [{ code: "1100", dr: 11800 }, { code: "4000", cr: 10000 }, { code: "2100", cr: 900 }, { code: "2101", cr: 900 }]),
    ...post("2025-06-20", [{ code: "6200", dr: 5000 }, { code: "1010", cr: 5000 }]),
    ...post("2025-07-05", [{ code: "1010", dr: 11800 }, { code: "1100", cr: 11800 }]),
    ...post("2025-07-10", [{ code: "1610", dr: 40000 }, { code: "1010", cr: 40000 }]),
    // prior financial year profit
    ...post("2025-03-15", [{ code: "1010", dr: 2000 }, { code: "4900", cr: 2000 }]),
  ];
  test("P&L excludes GST and computes net profit", () => {
    const p = profitAndLoss(accounts, lines, "2025-04-01", "2026-03-31");
    expect(p.totalRevenue).toBe(10000);
    expect(p.totalExpenses).toBe(5000);
    expect(p.netProfit).toBe(5000);
  });
  test("balance sheet satisfies Assets = Liabilities + Equity", () => {
    const b = balanceSheet(accounts, lines, "2025-07-31", "2025-04-01");
    expect(b.balanced).toBe(true);
    expect(b.difference).toBe(0);
    expect(b.currentYearEarnings).toBe(5000);
    expect(b.retainedEarningsFromPriorYears).toBe(2000);
    expect(b.totalAssets).toBe(b.totalLiabilities + b.totalEquity);
  });
  test("trial balance balances", () => {
    expect(trialBalance(accounts, lines).balanced).toBe(true);
  });
  test("cash flow ties opening + change = closing and classifies investing/financing", () => {
    const cf = cashFlowStatement(accounts, lines, "2025-04-01", "2025-07-31");
    expect(cf.openingCash).toBe(2000);
    expect(cf.closingCash).toBe(2000 + 100000 - 5000 + 11800 - 40000);
    expect(cf.difference).toBe(0);
    expect(cf.sections.find((s) => s.activity === "investing")?.total).toBe(-40000);
    expect(cf.sections.find((s) => s.activity === "financing")?.total).toBe(100000);
  });
  test("ledger running balance", () => {
    const bank = accounts.find((a) => a.code === "1010")!;
    const l = accountLedger(bank, lines, "2025-04-01", "2025-07-31");
    expect(l.opening).toBe(2000);
    expect(l.closing).toBe(68800);
  });
});
