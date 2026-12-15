import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import type { AccountRow, EntrySource, EntryStatus, JournalEntryRow, JournalLineRow } from "@/lib/db/schema";
import type { Store } from "@/lib/db/store";
import { validateEntryLines, type PostedLine } from "@/lib/accounting/engine";
import type { PostingLine } from "@/lib/accounting/posting-rules";
import { SYSTEM_CODE_SET } from "@/lib/accounting/chart-of-accounts";
import { fromPaise, toPaise } from "@/lib/money";
import { assertPeriodOpen } from "./period-lock";
import { audit } from "./audit";

export class AccountingError extends Error {
  constructor(
    message: string,
    public readonly details: string[] = [],
  ) {
    super(message);
    this.name = "AccountingError";
  }
}

type Ctx = Pick<BusinessContext, "db" | "business" | "user" | "can" | "today">;

export async function listAccounts(db: Store, businessId: string, includeInactive = true): Promise<AccountRow[]> {
  const rows = await db.list("chart_of_accounts", {
    where: [["business_id", "eq", businessId]],
    order: [["code", "asc"]],
  });
  return includeInactive ? rows : rows.filter((a) => a.is_active);
}

export interface LedgerData {
  accounts: AccountRow[];
  entries: JournalEntryRow[];
  lines: JournalLineRow[];
  /** Lines of POSTED entries only, enriched with the entry date — what reports use. */
  posted: PostedLine[];
}

/** Load everything the reporting engine needs for one business. */
export async function loadLedger(db: Store, businessId: string): Promise<LedgerData> {
  const [accounts, entries, lines] = await Promise.all([
    listAccounts(db, businessId),
    db.list("journal_entries", { where: [["business_id", "eq", businessId]], order: [["entry_date", "asc"], ["entry_number", "asc"]] }),
    db.list("journal_entry_lines", { where: [["business_id", "eq", businessId]], order: [["line_order", "asc"]] }),
  ]);
  const postedEntries = new Map(entries.filter((e) => e.status === "posted").map((e) => [e.id, e]));
  const posted: PostedLine[] = [];
  for (const l of lines) {
    const e = postedEntries.get(l.journal_entry_id);
    if (!e) continue;
    posted.push({
      journal_entry_id: l.journal_entry_id,
      account_id: l.account_id,
      debit: Number(l.debit),
      credit: Number(l.credit),
      entry_date: e.entry_date,
      vendor_id: l.vendor_id,
      customer_id: l.customer_id,
      description: l.description,
      entry_description: e.description,
      entry_number: e.entry_number,
    });
  }
  return { accounts, entries, lines, posted };
}

async function nextEntryNumber(db: Store, businessId: string): Promise<number> {
  const last = await db.list("journal_entries", {
    where: [["business_id", "eq", businessId]],
    order: [["entry_number", "desc"]],
    limit: 1,
  });
  return (last[0]?.entry_number ?? 0) + 1;
}

export function formatEntryNumber(n: number) {
  return `JE-${String(n).padStart(4, "0")}`;
}

export interface CreateEntryInput {
  entryDate: string;
  description: string;
  lines: PostingLine[];
  status: Extract<EntryStatus, "draft" | "pending_approval" | "posted">;
  sourceType: EntrySource;
  sourceDocumentId?: string | null;
  sourceBankTransactionId?: string | null;
  reversalOfEntryId?: string | null;
  aiSuggested?: boolean;
  aiConfidence?: number | null;
  aiRationale?: string | null;
  isSynthetic?: boolean;
}

/**
 * Create a journal entry. Posting requires the 'approve' capability and a balanced set of
 * lines. The entry row and its lines are written first as a draft and only then flipped
 * to 'posted' — in Supabase a trigger re-checks the balance at that moment, so an
 * unbalanced entry can never reach 'posted' even if application code were bypassed.
 */
export async function createJournalEntry(ctx: Ctx, input: CreateEntryInput): Promise<JournalEntryRow> {
  if (input.status === "posted" && !ctx.can("approve")) {
    throw new PermissionError("Only users who can approve entries may post them.");
  }
  if (!ctx.can("edit") && !(input.status === "posted" && ctx.can("approve"))) {
    throw new PermissionError("You cannot create journal entries.");
  }
  const accounts = await listAccounts(ctx.db, ctx.business.id);
  const active = new Set(accounts.filter((a) => a.is_active).map((a) => a.id));
  const v = validateEntryLines(input.lines, active, { allowUnbalanced: input.status === "draft" });
  if (!v.ok) throw new AccountingError("This journal entry cannot be saved.", v.errors);
  if (!input.description.trim()) throw new AccountingError("A description is required.");
  if (input.status === "posted") await assertPeriodOpen(ctx.db, ctx.business.id, input.entryDate);

  let entry: JournalEntryRow | undefined;
  for (let attempt = 0; attempt < 3 && !entry; attempt++) {
    try {
      [entry] = await ctx.db.insert("journal_entries", {
        business_id: ctx.business.id,
        entry_number: await nextEntryNumber(ctx.db, ctx.business.id),
        entry_date: input.entryDate,
        description: input.description.trim(),
        status: "draft",
        source_type: input.sourceType,
        source_document_id: input.sourceDocumentId ?? null,
        source_bank_transaction_id: input.sourceBankTransactionId ?? null,
        reversal_of_entry_id: input.reversalOfEntryId ?? null,
        reversed_by_entry_id: null,
        ai_suggested: input.aiSuggested ?? false,
        ai_confidence: input.aiConfidence ?? null,
        ai_rationale: input.aiRationale ?? null,
        created_by: ctx.user.id,
        approved_by: null,
        posted_at: null,
        rejected_reason: null,
        is_synthetic: input.isSynthetic ?? false,
      });
    } catch (err) {
      // Concurrent numbering clash → retry with the next number.
      if (!String((err as Error).message).includes("duplicate")) throw err;
    }
  }
  if (!entry) throw new AccountingError("Could not allocate an entry number. Please retry.");

  const meaningful = input.lines.filter((l) => toPaise(l.debit) !== 0 || toPaise(l.credit) !== 0);
  await ctx.db.insert(
    "journal_entry_lines",
    meaningful.map((l, i) => ({
      business_id: ctx.business.id,
      journal_entry_id: entry!.id,
      account_id: l.account_id,
      debit: fromPaise(toPaise(l.debit)),
      credit: fromPaise(toPaise(l.credit)),
      description: l.description ?? null,
      vendor_id: l.vendor_id ?? null,
      customer_id: l.customer_id ?? null,
      line_order: i,
    })),
  );

  if (input.status !== "draft") {
    const patch: Partial<JournalEntryRow> =
      input.status === "posted"
        ? { status: "posted", approved_by: ctx.user.id, posted_at: new Date().toISOString() }
        : { status: "pending_approval" };
    [entry] = await ctx.db.update("journal_entries", [["id", "eq", entry.id]], patch);
  }

  await audit(ctx, {
    action: input.status === "posted" ? "journal_entry.posted" : "journal_entry.created",
    entityType: "journal_entry",
    entityId: entry.id,
    summary: `${formatEntryNumber(entry.entry_number)} ${input.status === "posted" ? "posted" : `saved as ${input.status.replace("_", " ")}`}: ${entry.description} (₹${v.totalDebit.toFixed(2)})`,
    after: { status: entry.status, total: v.totalDebit, lines: meaningful.length, source: input.sourceType },
    actorType: "user",
  });
  return entry;
}

async function getEntryOrThrow(ctx: Ctx, entryId: string) {
  const entry = await ctx.db.getById("journal_entries", entryId);
  if (!entry || entry.business_id !== ctx.business.id) throw new AccountingError("Journal entry not found.");
  return entry;
}

/** Approve and post a draft or pending entry (re-validates the balance first). */
export async function postEntry(ctx: Ctx, entryId: string) {
  if (!ctx.can("approve")) throw new PermissionError("You cannot approve journal entries.");
  const entry = await getEntryOrThrow(ctx, entryId);
  if (entry.status === "posted") throw new AccountingError("This entry is already posted.");
  if (entry.status === "rejected") throw new AccountingError("Rejected entries cannot be posted. Create a new entry instead.");
  const lines = await ctx.db.list("journal_entry_lines", { where: [["journal_entry_id", "eq", entry.id]] });
  const v = validateEntryLines(lines.map((l) => ({ account_id: l.account_id, debit: Number(l.debit), credit: Number(l.credit) })));
  if (!v.ok) throw new AccountingError("This entry is not balanced and cannot be posted.", v.errors);
  await assertPeriodOpen(ctx.db, ctx.business.id, entry.entry_date);
  const [updated] = await ctx.db.update("journal_entries", [["id", "eq", entry.id]], {
    status: "posted",
    approved_by: ctx.user.id,
    posted_at: new Date().toISOString(),
  });
  await audit(ctx, {
    action: "journal_entry.posted",
    entityType: "journal_entry",
    entityId: entry.id,
    summary: `${formatEntryNumber(entry.entry_number)} approved and posted (₹${v.totalDebit.toFixed(2)})`,
    before: { status: entry.status },
    after: { status: "posted" },
  });
  return updated;
}

/**
 * Keep sub-ledgers consistent when an entry leaves the books (rejected or reversed):
 * invoices created by it are cancelled (their document goes back for review), payments made
 * by it are removed from their invoice, and any bank line reconciled to it is un-matched.
 */
async function unwindLinkedRecords(ctx: Ctx, entry: JournalEntryRow, why: string) {
  const invoices = await ctx.db.list("invoices", { where: [["business_id", "eq", ctx.business.id], ["journal_entry_id", "eq", entry.id]] });
  for (const inv of invoices) {
    if (inv.status === "cancelled") continue;
    await ctx.db.update("invoices", [["id", "eq", inv.id]], { status: "cancelled" });
    if (inv.document_id) await ctx.db.update("documents", [["id", "eq", inv.document_id]], { status: "needs_review" });
    await audit(ctx, { action: "invoice.cancelled", entityType: "invoice", entityId: inv.id, summary: `Invoice ${inv.invoice_number} cancelled — ${why}` });
  }
  const payments = await ctx.db.list("payments", { where: [["business_id", "eq", ctx.business.id], ["journal_entry_id", "eq", entry.id]] });
  for (const p of payments) {
    const inv = await ctx.db.getById("invoices", p.invoice_id);
    if (inv) {
      const paid = fromPaise(Math.max(0, toPaise(inv.amount_paid) - toPaise(p.amount)));
      const status = toPaise(paid) <= 0 ? "unpaid" : toPaise(paid) >= toPaise(inv.total) ? "paid" : "partially_paid";
      await ctx.db.update("invoices", [["id", "eq", inv.id]], { amount_paid: paid, status: inv.status === "cancelled" ? "cancelled" : status });
    }
    await ctx.db.remove("payments", [["id", "eq", p.id]]);
    await audit(ctx, { action: "payment.voided", entityType: "invoice", entityId: p.invoice_id, summary: `Payment of ₹${Number(p.amount).toFixed(2)} voided — ${why}` });
  }
  const matches = await ctx.db.list("reconciliation_matches", { where: [["business_id", "eq", ctx.business.id], ["journal_entry_id", "eq", entry.id]] });
  for (const m of matches) {
    if (m.status === "confirmed") await ctx.db.update("bank_transactions", [["id", "eq", m.bank_transaction_id]], { status: "unmatched" });
    if (m.status !== "rejected") {
      await ctx.db.update("reconciliation_matches", [["id", "eq", m.id]], { status: "rejected" });
      await audit(ctx, { action: "reconciliation.match_undone", entityType: "bank_transaction", entityId: m.bank_transaction_id, summary: `Bank line un-matched — ${why}` });
    }
  }
}

export async function rejectEntry(ctx: Ctx, entryId: string, reason: string) {
  if (!ctx.can("approve")) throw new PermissionError("You cannot reject journal entries.");
  const entry = await getEntryOrThrow(ctx, entryId);
  if (entry.status === "posted") throw new AccountingError("Posted entries cannot be rejected — reverse them instead.");
  const [updated] = await ctx.db.update("journal_entries", [["id", "eq", entry.id]], {
    status: "rejected",
    rejected_reason: reason.trim() || "Rejected by reviewer",
  });
  await unwindLinkedRecords(ctx, entry, `${formatEntryNumber(entry.entry_number)} was rejected`);
  await audit(ctx, {
    action: "journal_entry.rejected",
    entityType: "journal_entry",
    entityId: entry.id,
    summary: `${formatEntryNumber(entry.entry_number)} rejected: ${reason || "no reason given"}`,
    before: { status: entry.status },
    after: { status: "rejected" },
  });
  return updated;
}

/** Replace the lines of a draft/pending entry. Posted entries are immutable. */
export async function updateDraftEntry(ctx: Ctx, entryId: string, input: { entryDate: string; description: string; lines: PostingLine[] }) {
  if (!ctx.can("edit")) throw new PermissionError();
  const entry = await getEntryOrThrow(ctx, entryId);
  if (entry.status === "posted") throw new AccountingError("Posted entries cannot be edited. Reverse or reclassify instead.");
  const accounts = await listAccounts(ctx.db, ctx.business.id);
  const v = validateEntryLines(input.lines, new Set(accounts.filter((a) => a.is_active).map((a) => a.id)), { allowUnbalanced: entry.status === "draft" || entry.status === "rejected" });
  if (!v.ok) throw new AccountingError("This journal entry cannot be saved.", v.errors);
  await ctx.db.remove("journal_entry_lines", [["journal_entry_id", "eq", entry.id]]);
  await ctx.db.insert(
    "journal_entry_lines",
    input.lines
      .filter((l) => toPaise(l.debit) !== 0 || toPaise(l.credit) !== 0)
      .map((l, i) => ({
        business_id: ctx.business.id,
        journal_entry_id: entry.id,
        account_id: l.account_id,
        debit: fromPaise(toPaise(l.debit)),
        credit: fromPaise(toPaise(l.credit)),
        description: l.description ?? null,
        vendor_id: l.vendor_id ?? null,
        customer_id: l.customer_id ?? null,
        line_order: i,
      })),
  );
  const [updated] = await ctx.db.update("journal_entries", [["id", "eq", entry.id]], {
    entry_date: input.entryDate,
    description: input.description.trim(),
    status: entry.status === "rejected" ? "draft" : entry.status,
  });
  await audit(ctx, {
    action: "journal_entry.edited",
    entityType: "journal_entry",
    entityId: entry.id,
    summary: `${formatEntryNumber(entry.entry_number)} edited before posting`,
    after: { total: v.totalDebit },
  });
  return updated;
}

export async function deleteDraftEntry(ctx: Ctx, entryId: string) {
  if (!ctx.can("edit")) throw new PermissionError();
  const entry = await getEntryOrThrow(ctx, entryId);
  if (entry.status === "posted") throw new AccountingError("Posted entries can never be deleted.");
  await ctx.db.remove("journal_entry_lines", [["journal_entry_id", "eq", entry.id]]);
  await ctx.db.remove("journal_entries", [["id", "eq", entry.id]]);
  await audit(ctx, {
    action: "journal_entry.deleted",
    entityType: "journal_entry",
    entityId: entry.id,
    summary: `${formatEntryNumber(entry.entry_number)} (${entry.status}) deleted: ${entry.description}`,
    before: { status: entry.status, description: entry.description },
  });
}

/** Reverse a posted entry with an equal and opposite posted entry. */
export async function reverseEntry(ctx: Ctx, entryId: string, reversalDate: string, reason: string) {
  if (!ctx.can("approve")) throw new PermissionError("You cannot reverse posted entries.");
  const entry = await getEntryOrThrow(ctx, entryId);
  if (entry.status !== "posted") throw new AccountingError("Only posted entries can be reversed.");
  if (entry.reversed_by_entry_id) throw new AccountingError("This entry has already been reversed.");
  // An invoice can't leave the books while payments still reference it.
  const linkedInvoices = await ctx.db.list("invoices", { where: [["business_id", "eq", ctx.business.id], ["journal_entry_id", "eq", entry.id]] });
  for (const inv of linkedInvoices) {
    const pays = await ctx.db.count("payments", [["invoice_id", "eq", inv.id]]);
    if (pays) throw new AccountingError(`Invoice ${inv.invoice_number} has ${pays} payment${pays === 1 ? "" : "s"} recorded against it. Reverse the payment entr${pays === 1 ? "y" : "ies"} first.`);
  }
  const lines = await ctx.db.list("journal_entry_lines", { where: [["journal_entry_id", "eq", entry.id]] });
  const reversal = await createJournalEntry(ctx, {
    entryDate: reversalDate,
    description: `Reversal of ${formatEntryNumber(entry.entry_number)}: ${reason || entry.description}`,
    lines: lines.map((l) => ({
      account_id: l.account_id,
      debit: Number(l.credit),
      credit: Number(l.debit),
      description: l.description,
      vendor_id: l.vendor_id,
      customer_id: l.customer_id,
    })),
    status: "posted",
    sourceType: "reversal",
    reversalOfEntryId: entry.id,
  });
  await ctx.db.update("journal_entries", [["id", "eq", entry.id]], { reversed_by_entry_id: reversal.id });
  await unwindLinkedRecords(ctx, entry, `${formatEntryNumber(entry.entry_number)} was reversed`);
  return reversal;
}

/**
 * Re-categorise a posted line: posts a reclassification entry moving the line's amount
 * from the old account to the new one. The original entry stays untouched (audit-safe).
 */
export async function reclassifyLine(ctx: Ctx, lineId: string, newAccountId: string, entryDate: string) {
  if (!ctx.can("approve")) throw new PermissionError("Reclassifying posted entries needs approval rights.");
  const line = await ctx.db.getById("journal_entry_lines", lineId);
  if (!line || line.business_id !== ctx.business.id) throw new AccountingError("Line not found.");
  if (line.account_id === newAccountId) throw new AccountingError("The line is already in that account.");
  const entry = await getEntryOrThrow(ctx, line.journal_entry_id);
  const accounts = await listAccounts(ctx.db, ctx.business.id);
  const from = accounts.find((a) => a.id === line.account_id);
  const to = accounts.find((a) => a.id === newAccountId && a.is_active);
  if (!from || !to) throw new AccountingError("Account not found.");
  if (from.type !== to.type) throw new AccountingError(`Can only reclassify between accounts of the same type (${from.type}).`);
  const debit = Number(line.debit);
  const credit = Number(line.credit);
  if (entry.status !== "posted") {
    await ctx.db.update("journal_entry_lines", [["id", "eq", line.id]], { account_id: newAccountId });
    await audit(ctx, {
      action: "journal_line.recategorised",
      entityType: "journal_entry",
      entityId: entry.id,
      summary: `${formatEntryNumber(entry.entry_number)}: ${from.name} → ${to.name}`,
      before: { account: from.code },
      after: { account: to.code },
    });
    return entry;
  }
  return createJournalEntry(ctx, {
    entryDate,
    description: `Reclassification of ${formatEntryNumber(entry.entry_number)}: ${from.name} → ${to.name}`,
    lines: [
      { account_id: to.id, debit, credit, description: line.description, vendor_id: line.vendor_id, customer_id: line.customer_id },
      { account_id: from.id, debit: credit, credit: debit, description: line.description, vendor_id: line.vendor_id, customer_id: line.customer_id },
    ],
    status: "posted",
    sourceType: "reclassification",
    reversalOfEntryId: null,
  });
}

export async function createAccount(
  ctx: Ctx,
  input: Pick<AccountRow, "code" | "name" | "type" | "subtype" | "category" | "description">,
) {
  if (!ctx.can("edit")) throw new PermissionError();
  const existing = await ctx.db.findOne("chart_of_accounts", [
    ["business_id", "eq", ctx.business.id],
    ["code", "eq", input.code],
  ]);
  if (existing) throw new AccountingError(`Account code ${input.code} already exists.`);
  const [row] = await ctx.db.insert("chart_of_accounts", {
    ...input,
    business_id: ctx.business.id,
    is_system: false,
    is_active: true,
  });
  await audit(ctx, {
    action: "account.created",
    entityType: "account",
    entityId: row.id,
    summary: `Account ${row.code} ${row.name} created`,
    after: { ...input },
  });
  return row;
}

export async function setAccountActive(ctx: Ctx, accountId: string, active: boolean) {
  if (!ctx.can("edit")) throw new PermissionError();
  const acc = await ctx.db.getById("chart_of_accounts", accountId);
  if (!acc || acc.business_id !== ctx.business.id) throw new AccountingError("Account not found.");
  if (!active && (acc.is_system || SYSTEM_CODE_SET.has(acc.code))) {
    throw new AccountingError("System accounts are required by posting rules and cannot be deactivated.");
  }
  await ctx.db.update("chart_of_accounts", [["id", "eq", acc.id]], { is_active: active });
  await audit(ctx, {
    action: active ? "account.activated" : "account.deactivated",
    entityType: "account",
    entityId: acc.id,
    summary: `Account ${acc.code} ${acc.name} ${active ? "activated" : "deactivated"}`,
  });
}

/** Net movement of one account inside one entry (+ = debit). */
export function entryNetForAccount(lines: Pick<JournalLineRow, "account_id" | "debit" | "credit">[], accountId: string) {
  return fromPaise(
    lines.filter((l) => l.account_id === accountId).reduce((s, l) => s + toPaise(l.debit) - toPaise(l.credit), 0),
  );
}
