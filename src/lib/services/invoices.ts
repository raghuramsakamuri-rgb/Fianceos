import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import type { InvoiceDirection, InvoiceRow, InvoiceStatus } from "@/lib/db/schema";
import { fromPaise, toPaise } from "@/lib/money";
import { diffDays } from "@/lib/dates";
import { agingBucket } from "@/lib/accounting/engine";
import { buildPaymentPosting } from "@/lib/accounting/posting-rules";
import { AccountingError, createJournalEntry, listAccounts } from "./accounting";
import { audit } from "./audit";

export function outstanding(inv: Pick<InvoiceRow, "total" | "amount_paid" | "status">) {
  if (inv.status === "cancelled") return 0;
  return fromPaise(Math.max(0, toPaise(inv.total) - toPaise(inv.amount_paid)));
}

export function statusFor(total: number, paid: number): InvoiceStatus {
  if (toPaise(paid) <= 0) return "unpaid";
  if (toPaise(paid) >= toPaise(total)) return "paid";
  return "partially_paid";
}

export interface InvoiceWithAging extends InvoiceRow {
  outstanding: number;
  daysOverdue: number;
  bucket: string;
  overdue: boolean;
}

/** Credit notes, and debit notes on purchases, reduce what is owed. */
export function noteSign(inv: Pick<InvoiceRow, "kind" | "direction">) {
  return inv.kind === "credit_note" || (inv.kind === "debit_note" && inv.direction === "purchase") ? -1 : 1;
}

/**
 * Open items with aging. Only invoices whose journal entry is POSTED are included — an
 * invoice awaiting approval (or rejected) is not in the books, so it must not appear in
 * receivables/payables. Credit/debit notes are included with their sign, so the total of
 * open items always equals the receivable/payable control account in the ledger.
 */
export async function openInvoices(ctx: Pick<BusinessContext, "db" | "business" | "today">, direction: InvoiceDirection): Promise<InvoiceWithAging[]> {
  const rows = await ctx.db.list("invoices", {
    where: [
      ["business_id", "eq", ctx.business.id],
      ["direction", "eq", direction],
      ["status", "in", ["unpaid", "partially_paid"]],
    ],
    order: [["due_date", "asc"]],
  });
  const entryIds = rows.map((r) => r.journal_entry_id).filter(Boolean) as string[];
  const entries = entryIds.length ? await ctx.db.list("journal_entries", { where: [["id", "in", entryIds]] }) : [];
  const posted = new Set(entries.filter((e) => e.status === "posted").map((e) => e.id));
  return rows
    .filter((r) => r.journal_entry_id && posted.has(r.journal_entry_id))
    .map((r) => {
      const due = r.due_date ?? r.invoice_date;
      const days = r.kind === "invoice" ? diffDays(ctx.today, due) : 0;
      return { ...r, outstanding: fromPaise(noteSign(r) * toPaise(outstanding(r))), daysOverdue: days, bucket: agingBucket(days), overdue: r.kind === "invoice" && days > 0 };
    })
    .filter((r) => r.outstanding !== 0);
}

export async function listInvoices(ctx: Pick<BusinessContext, "db" | "business">, direction?: InvoiceDirection) {
  return ctx.db.list("invoices", {
    where: direction ? [["business_id", "eq", ctx.business.id], ["direction", "eq", direction]] : [["business_id", "eq", ctx.business.id]],
    order: [["invoice_date", "desc"]],
  });
}

/**
 * Record a payment against an invoice: posts Dr Bank / Cr Receivable (sales) or
 * Dr Payable / Cr Bank (purchases), and updates the invoice's paid amount and status.
 */
export async function recordPayment(
  ctx: BusinessContext,
  input: { invoiceId: string; amount: number; paymentDate: string; bankAccountId: string; reference?: string | null; bankTransactionId?: string | null },
) {
  if (!ctx.can("approve")) throw new PermissionError("Recording payments posts to the ledger and needs approval rights.");
  const inv = await ctx.db.getById("invoices", input.invoiceId);
  if (!inv || inv.business_id !== ctx.business.id) throw new AccountingError("Invoice not found.");
  if (inv.kind !== "invoice") throw new AccountingError("Payments are recorded against invoices, not credit or debit notes.");
  if (inv.status === "cancelled") throw new AccountingError("This invoice was cancelled.");
  const invEntry = inv.journal_entry_id ? await ctx.db.getById("journal_entries", inv.journal_entry_id) : null;
  if (!invEntry || invEntry.status !== "posted") throw new AccountingError("The invoice's journal entry must be approved and posted before payments can be recorded.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.paymentDate)) throw new AccountingError("Enter a valid payment date.");
  if (input.paymentDate < inv.invoice_date) {
    throw new AccountingError(`The payment date is before the invoice date (${inv.invoice_date}). Record an advance against the party's account instead.`);
  }
  if (input.paymentDate > ctx.today) throw new AccountingError("Payments cannot be dated in the future.");
  const due = outstanding(inv);
  if (toPaise(input.amount) <= 0) throw new AccountingError("Payment amount must be positive.");
  if (toPaise(input.amount) > toPaise(due)) throw new AccountingError(`Payment exceeds the outstanding amount (₹${due.toFixed(2)}).`);
  const bank = await ctx.db.getById("bank_accounts", input.bankAccountId);
  if (!bank || bank.business_id !== ctx.business.id) throw new AccountingError("Bank account not found.");
  const accounts = await listAccounts(ctx.db, ctx.business.id);
  const label = `${inv.direction === "sales" ? "Receipt from" : "Payment to"} ${inv.counterparty_name} against ${inv.invoice_number}${input.reference ? ` (ref ${input.reference})` : ""}`;
  const entry = await createJournalEntry(ctx, {
    entryDate: input.paymentDate,
    description: label,
    lines: buildPaymentPosting(inv.direction, input.amount, bank.ledger_account_id, accounts, { vendorId: inv.vendor_id, customerId: inv.customer_id }, label),
    status: "posted",
    sourceType: "payment",
    sourceBankTransactionId: input.bankTransactionId ?? null,
  });
  const [payment] = await ctx.db.insert("payments", {
    business_id: ctx.business.id,
    invoice_id: inv.id,
    payment_date: input.paymentDate,
    amount: fromPaise(toPaise(input.amount)),
    method: "bank",
    reference: input.reference ?? null,
    bank_transaction_id: input.bankTransactionId ?? null,
    journal_entry_id: entry.id,
    created_by: ctx.user.id,
  });
  const paid = fromPaise(toPaise(inv.amount_paid) + toPaise(input.amount));
  await ctx.db.update("invoices", [["id", "eq", inv.id]], { amount_paid: paid, status: statusFor(inv.total, paid) });
  await audit(ctx, {
    action: "payment.recorded",
    entityType: "invoice",
    entityId: inv.id,
    summary: `${label}: ₹${input.amount.toFixed(2)}`,
    after: { amount_paid: paid, payment_id: payment.id, entry_id: entry.id },
  });
  return { payment, entry };
}
