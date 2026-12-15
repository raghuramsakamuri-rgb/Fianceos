import "server-only";
import { randomUUID } from "node:crypto";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import type { ParsedBankTxn } from "@/lib/parsing/bank-statement";
import { bankTxnFingerprint, findPossibleDuplicates } from "@/lib/reconciliation/engine";
import { sha256Hex } from "@/lib/auth/password";
import { SYSTEM_CODES } from "@/lib/accounting/chart-of-accounts";
import { audit } from "./audit";
import { createJournalEntry, listAccounts } from "./accounting";

export async function listBankAccounts(ctx: Pick<BusinessContext, "db" | "business">) {
  return ctx.db.list("bank_accounts", { where: [["business_id", "eq", ctx.business.id]], order: [["created_at", "asc"]] });
}

/**
 * Import parsed statement rows. Re-importing the same statement is safe: each row's
 * fingerprint (date, narration, amounts, reference, balance) is unique per bank account,
 * so already-imported rows are skipped rather than duplicated. Genuine duplicates inside
 * the bank data (same date/amount/narration) are flagged for review, not dropped.
 */
export async function importBankStatement(
  ctx: BusinessContext,
  input: { documentId: string | null; bankAccountId: string | null; transactions: ParsedBankTxn[] },
) {
  if (!ctx.can("upload")) throw new PermissionError();
  const accounts = await listBankAccounts(ctx);
  const bank = accounts.find((a) => a.id === input.bankAccountId) ?? accounts[0];
  if (!bank) throw new PermissionError("Create a bank account first.");
  const existing = await ctx.db.list("bank_transactions", { where: [["bank_account_id", "eq", bank.id]] });
  const seen = new Set(existing.map((t) => t.dedupe_hash));
  const batchId = randomUUID();
  const occurrences = new Map<string, number>();
  const rows = [];
  let skipped = 0;
  for (const t of input.transactions) {
    const base = bankTxnFingerprint(t);
    const n = (occurrences.get(base) ?? 0) + 1;
    occurrences.set(base, n);
    const hash = sha256Hex(`${base}#${n}`);
    if (seen.has(hash)) {
      skipped++;
      continue;
    }
    seen.add(hash);
    rows.push({
      business_id: ctx.business.id,
      bank_account_id: bank.id,
      document_id: input.documentId,
      import_batch_id: batchId,
      txn_date: t.txn_date,
      description: t.description,
      reference: t.reference,
      debit: t.debit,
      credit: t.credit,
      balance: t.balance,
      status: "unmatched" as const,
      dedupe_hash: hash,
      possible_duplicate_of: null,
      is_synthetic: false,
    });
  }
  const inserted = rows.length ? await ctx.db.insert("bank_transactions", rows) : [];
  // Flag possible duplicates across the whole account.
  const all = [...existing, ...inserted];
  const dupes = findPossibleDuplicates(all);
  for (const [id, firstId] of dupes) {
    const row = all.find((r) => r.id === id);
    if (row && row.possible_duplicate_of !== firstId) {
      await ctx.db.update("bank_transactions", [["id", "eq", id]], { possible_duplicate_of: firstId });
    }
  }
  await audit(ctx, {
    action: "bank_statement.imported",
    entityType: "bank_account",
    entityId: bank.id,
    summary: `Imported ${inserted.length} bank transaction(s) into ${bank.name}${skipped ? `, ${skipped} already imported` : ""}`,
    metadata: { document_id: input.documentId, batch_id: batchId, skipped },
  });
  return { imported: inserted.length, skipped, bankAccountId: bank.id };
}

export async function createBankAccount(
  ctx: BusinessContext,
  input: { name: string; bankName: string | null; last4: string | null; ifsc: string | null; openingBalance: number; openingDate: string },
) {
  if (!ctx.can("manage") && !ctx.can("edit")) throw new PermissionError();
  const coa = await listAccounts(ctx.db, ctx.business.id);
  // Each additional bank account gets its own ledger account (1011, 1012, …).
  const used = new Set(coa.map((a) => a.code));
  const existingBanks = await listBankAccounts(ctx);
  let ledgerId: string;
  const primaryLedger = coa.find((a) => a.code === SYSTEM_CODES.bank)!;
  if (!existingBanks.some((b) => b.ledger_account_id === primaryLedger.id)) {
    ledgerId = primaryLedger.id;
  } else {
    let code = 1011;
    while (used.has(String(code))) code++;
    const [ledger] = await ctx.db.insert("chart_of_accounts", {
      business_id: ctx.business.id,
      code: String(code),
      name: `Bank - ${input.name}`,
      type: "asset",
      subtype: "bank",
      category: null,
      description: input.bankName,
      is_system: false,
      is_active: true,
    });
    ledgerId = ledger.id;
  }
  const [bank] = await ctx.db.insert("bank_accounts", {
    business_id: ctx.business.id,
    name: input.name,
    bank_name: input.bankName,
    account_number_masked: input.last4 ? `XXXX${input.last4.slice(-4)}` : null,
    ifsc: input.ifsc,
    ledger_account_id: ledgerId,
    opening_balance: input.openingBalance,
    opening_balance_date: input.openingDate,
    currency: ctx.business.currency,
  });
  await audit(ctx, { action: "bank_account.created", entityType: "bank_account", entityId: bank.id, summary: `Bank account ${bank.name} added` });
  // Opening balance is booked as a proper double-entry opening entry (Dr Bank / Cr Retained earnings).
  if (input.openingBalance !== 0 && ctx.can("approve")) {
    const re = coa.find((a) => a.code === SYSTEM_CODES.retainedEarnings)!;
    const amt = Math.abs(input.openingBalance);
    const positive = input.openingBalance > 0;
    await createJournalEntry(ctx, {
      entryDate: input.openingDate,
      description: `Opening balance — ${bank.name}`,
      lines: [
        { account_id: ledgerId, debit: positive ? amt : 0, credit: positive ? 0 : amt, description: "Opening balance" },
        { account_id: re.id, debit: positive ? 0 : amt, credit: positive ? amt : 0, description: "Opening balance" },
      ],
      status: "posted",
      sourceType: "opening",
    });
  }
  return bank;
}
