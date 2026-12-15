/**
 * Deterministic posting rules: how a source transaction becomes a balanced journal entry.
 * AI may *suggest* the expense/revenue account; these rules decide everything else.
 */
import type { AccountRow, InvoiceDirection } from "@/lib/db/schema";
import { fromPaise, toPaise } from "@/lib/money";
import { SYSTEM_CODES } from "./chart-of-accounts";
import type { LineInput } from "./engine";

export interface PostingLine extends LineInput {
  vendor_id?: string | null;
  customer_id?: string | null;
}

export interface InvoicePostingInput {
  direction: InvoiceDirection;
  kind: "invoice" | "credit_note" | "debit_note";
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  /** Expense account (purchases) or revenue account (sales) chosen for the subtotal. */
  mainAccountId: string;
  /** For paid-at-source receipts: credit cash/bank instead of payables. */
  settlementAccountId?: string | null;
  vendorId?: string | null;
  customerId?: string | null;
  label: string;
  /**
   * Purchases only: whether GST paid can be claimed as input tax credit. ITC needs a
   * GST-registered buyer and a supplier GSTIN on the invoice; when it isn't available the
   * tax is part of the cost and is debited to the expense/asset account instead.
   */
  inputTaxCredit?: boolean;
}

export interface PostingResult {
  ok: boolean;
  lines: PostingLine[];
  errors: string[];
  notes: string[];
}

/** Largest rounding difference (₹) we will book automatically as round-off. */
export const MAX_ROUND_OFF = 1;

export function accountByCode(accounts: AccountRow[], code: string): AccountRow {
  const a = accounts.find((x) => x.code === code);
  if (!a) throw new Error(`System account ${code} is missing from the chart of accounts.`);
  return a;
}

/**
 * Build the journal lines for a sales/purchase invoice, credit note or debit note.
 * - Sales invoice:    Dr Receivable (total)  | Cr Revenue (subtotal), Cr GST output
 * - Purchase invoice: Dr Expense (subtotal), Dr GST input | Cr Payable (total)
 * - Credit notes, and debit notes on purchases, reverse the original direction.
 * Any rounding difference up to ₹1 is booked to Other Income / Other Expenses;
 * anything larger is an error that sends the document back for human review.
 */
/**
 * Input tax credit needs a GST-registered business and the supplier's GSTIN on the document.
 * Shared by the posting service and the review screen's live preview so they never disagree.
 */
export function inputTaxCreditAvailable(direction: "sales" | "purchase", businessGstin: string | null | undefined, sellerGstin: string | null | undefined): boolean | undefined {
  if (direction === "sales") return undefined;
  return !!businessGstin && !!sellerGstin;
}

export function buildInvoicePosting(inv: InvoicePostingInput, accounts: AccountRow[]): PostingResult {
  const errors: string[] = [];
  const notes: string[] = [];
  const sub = toPaise(inv.subtotal);
  const cg = toPaise(inv.cgst);
  const sg = toPaise(inv.sgst);
  const ig = toPaise(inv.igst);
  const total = toPaise(inv.total);
  if (sub <= 0) errors.push("Subtotal must be greater than zero.");
  if (total <= 0) errors.push("Grand total must be greater than zero.");
  if ([cg, sg, ig].some((x) => x < 0)) errors.push("Tax amounts cannot be negative.");
  if (cg !== sg) notes.push("CGST and SGST differ — please verify the tax split.");
  if (ig > 0 && (cg > 0 || sg > 0)) errors.push("An invoice cannot carry both IGST and CGST/SGST.");
  const roundOff = total - (sub + cg + sg + ig);
  if (Math.abs(roundOff) > toPaise(MAX_ROUND_OFF)) {
    errors.push(
      `Subtotal + taxes (${fromPaise(sub + cg + sg + ig).toFixed(2)}) does not match the grand total (${fromPaise(total).toFixed(2)}).`,
    );
  } else if (roundOff !== 0) {
    notes.push(`Round-off of ₹${fromPaise(roundOff).toFixed(2)} booked automatically.`);
  }
  if (errors.length) return { ok: false, lines: [], errors, notes };

  const isSales = inv.direction === "sales";
  const reversed = inv.kind === "credit_note" || (inv.kind === "debit_note" && inv.direction === "purchase");
  const party = { vendor_id: inv.vendorId ?? null, customer_id: inv.customerId ?? null };
  const lines: PostingLine[] = [];
  /** push a line on its "natural" side for an un-reversed invoice */
  const push = (accountId: string, amountP: number, naturalSide: "dr" | "cr", description: string) => {
    if (amountP === 0) return;
    let side = naturalSide;
    let amt = amountP;
    if (amt < 0) {
      amt = -amt;
      side = side === "dr" ? "cr" : "dr";
    }
    if (reversed) side = side === "dr" ? "cr" : "dr";
    lines.push({
      account_id: accountId,
      debit: side === "dr" ? fromPaise(amt) : 0,
      credit: side === "cr" ? fromPaise(amt) : 0,
      description,
      ...party,
    });
  };

  const code = (c: string) => accountByCode(accounts, c).id;
  if (isSales) {
    const counter = inv.settlementAccountId ?? code(SYSTEM_CODES.receivable);
    push(counter, total, "dr", inv.label);
    push(inv.mainAccountId, sub, "cr", inv.label);
    push(code(SYSTEM_CODES.gstOutputCgst), cg, "cr", "CGST output");
    push(code(SYSTEM_CODES.gstOutputSgst), sg, "cr", "SGST output");
    push(code(SYSTEM_CODES.gstOutputIgst), ig, "cr", "IGST output");
    // Positive round-off on a sale = extra income; negative = expense.
    if (roundOff > 0) push(code(SYSTEM_CODES.otherIncome), roundOff, "cr", "Round off");
    if (roundOff < 0) push(code(SYSTEM_CODES.otherExpenses), -roundOff, "dr", "Round off");
  } else {
    const counter = inv.settlementAccountId ?? code(SYSTEM_CODES.payable);
    if (inv.inputTaxCredit === false && cg + sg + ig > 0) {
      push(inv.mainAccountId, sub + cg + sg + ig, "dr", `${inv.label} (incl. GST — input tax credit not available)`);
      notes.push("GST is included in the cost because input tax credit is not available for this invoice.");
    } else {
      push(inv.mainAccountId, sub, "dr", inv.label);
      push(code(SYSTEM_CODES.gstInputCgst), cg, "dr", "CGST input credit");
      push(code(SYSTEM_CODES.gstInputSgst), sg, "dr", "SGST input credit");
      push(code(SYSTEM_CODES.gstInputIgst), ig, "dr", "IGST input credit");
    }
    if (roundOff > 0) push(code(SYSTEM_CODES.otherExpenses), roundOff, "dr", "Round off");
    if (roundOff < 0) push(code(SYSTEM_CODES.otherIncome), -roundOff, "cr", "Round off");
    push(counter, total, "cr", inv.label);
  }
  return { ok: true, lines, errors, notes };
}

/** Payment received from a customer or made to a vendor. */
export function buildPaymentPosting(
  direction: InvoiceDirection,
  amount: number,
  bankAccountLedgerId: string,
  accounts: AccountRow[],
  party: { vendorId?: string | null; customerId?: string | null },
  label: string,
): PostingLine[] {
  const amt = fromPaise(toPaise(amount));
  const ids = { vendor_id: party.vendorId ?? null, customer_id: party.customerId ?? null };
  if (direction === "sales") {
    return [
      { account_id: bankAccountLedgerId, debit: amt, credit: 0, description: label, ...ids },
      { account_id: accountByCode(accounts, SYSTEM_CODES.receivable).id, debit: 0, credit: amt, description: label, ...ids },
    ];
  }
  return [
    { account_id: accountByCode(accounts, SYSTEM_CODES.payable).id, debit: amt, credit: 0, description: label, ...ids },
    { account_id: bankAccountLedgerId, debit: 0, credit: amt, description: label, ...ids },
  ];
}

/** A bank movement booked straight against an account (e.g. bank charges, ad spend). */
export function buildBankPosting(
  bankLedgerId: string,
  counterAccountId: string,
  debit: number,
  credit: number,
  label: string,
): PostingLine[] {
  // Bank statement "debit" = money out = credit to the bank ledger account.
  if (toPaise(debit) > 0) {
    const amt = fromPaise(toPaise(debit));
    return [
      { account_id: counterAccountId, debit: amt, credit: 0, description: label },
      { account_id: bankLedgerId, debit: 0, credit: amt, description: label },
    ];
  }
  const amt = fromPaise(toPaise(credit));
  return [
    { account_id: bankLedgerId, debit: amt, credit: 0, description: label },
    { account_id: counterAccountId, debit: 0, credit: amt, description: label },
  ];
}
