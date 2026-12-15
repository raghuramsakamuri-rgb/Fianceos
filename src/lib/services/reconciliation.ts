import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import type { BankAccountRow, BankTransactionRow, JournalEntryRow, ReconciliationMatchRow } from "@/lib/db/schema";
import { fromPaise, toPaise } from "@/lib/money";
import { addDays } from "@/lib/dates";
import { bankAmount, findDiscrepancies, suggestMatches, type LedgerItem } from "@/lib/reconciliation/engine";
import { buildBankPosting } from "@/lib/accounting/posting-rules";
import { AccountingError, createJournalEntry, formatEntryNumber, listAccounts } from "./accounting";
import { audit, logAgentRun } from "./audit";
import { listBankAccounts } from "./bank";
import { recordPayment } from "./invoices";

type Ctx = BusinessContext;

export interface ReconciliationView {
  bankAccounts: BankAccountRow[];
  bankAccount: BankAccountRow | null;
  period: { from: string; to: string } | null;
  transactions: (BankTransactionRow & { match: ReconciliationMatchRow | null; entry: JournalEntryRow | null })[];
  unmatchedLedger: (LedgerItem & { entry: JournalEntryRow })[];
  suggestions: (ReconciliationMatchRow & { entry: JournalEntryRow | null })[];
  discrepancies: ReturnType<typeof findDiscrepancies>;
  stats: { total: number; matched: number; unmatched: number; excluded: number; duplicates: number; progress: number };
  balances: { statementClosing: number | null; ledgerBalance: number };
}

/** Bank-ledger movements per journal entry (posted only), for one bank account. */
async function ledgerItems(ctx: Ctx, bank: BankAccountRow) {
  const lines = await ctx.db.list("journal_entry_lines", {
    where: [
      ["business_id", "eq", ctx.business.id],
      ["account_id", "eq", bank.ledger_account_id],
    ],
  });
  const entryIds = [...new Set(lines.map((l) => l.journal_entry_id))];
  const entries = entryIds.length ? await ctx.db.list("journal_entries", { where: [["id", "in", entryIds]] }) : [];
  const posted = new Map(entries.filter((e) => e.status === "posted").map((e) => [e.id, e]));
  const net = new Map<string, number>();
  for (const l of lines) {
    if (!posted.has(l.journal_entry_id)) continue;
    net.set(l.journal_entry_id, (net.get(l.journal_entry_id) ?? 0) + toPaise(l.debit) - toPaise(l.credit));
  }
  return [...net.entries()]
    .filter(([, p]) => p !== 0)
    .map(([id, p]) => {
      const e = posted.get(id)!;
      return { journal_entry_id: id, entry_date: e.entry_date, amount: fromPaise(p), text: `${e.description} ${formatEntryNumber(e.entry_number)}`, entry: e };
    });
}

export async function getReconciliationView(ctx: Ctx, bankAccountId?: string): Promise<ReconciliationView> {
  const bankAccounts = await listBankAccounts(ctx);
  const bank = bankAccounts.find((b) => b.id === bankAccountId) ?? bankAccounts[0] ?? null;
  const empty: ReconciliationView = {
    bankAccounts,
    bankAccount: bank,
    period: null,
    transactions: [],
    unmatchedLedger: [],
    suggestions: [],
    discrepancies: [],
    stats: { total: 0, matched: 0, unmatched: 0, excluded: 0, duplicates: 0, progress: 0 },
    balances: { statementClosing: null, ledgerBalance: 0 },
  };
  if (!bank) return empty;
  const [txns, matches, ledger] = await Promise.all([
    ctx.db.list("bank_transactions", { where: [["bank_account_id", "eq", bank.id]], order: [["txn_date", "asc"]] }),
    ctx.db.list("reconciliation_matches", { where: [["business_id", "eq", ctx.business.id]] }),
    ledgerItems(ctx, bank),
  ]);
  const txnIds = new Set(txns.map((t) => t.id));
  const myMatches = matches.filter((m) => txnIds.has(m.bank_transaction_id));
  const confirmed = myMatches.filter((m) => m.status === "confirmed");
  const confirmedEntryIds = new Set(confirmed.map((m) => m.journal_entry_id));
  const entryById = new Map(ledger.map((l) => [l.journal_entry_id, l.entry]));
  // Opening balances are posted as journal entries, so the ledger sum is the full balance.
  const ledgerBalance = fromPaise(ledger.reduce((s, l) => s + toPaise(l.amount), 0));
  const lastWithBalance = [...txns].reverse().find((t) => t.balance !== null);
  if (!txns.length) return { ...empty, unmatchedLedger: ledger.filter((l) => !confirmedEntryIds.has(l.journal_entry_id)), balances: { statementClosing: null, ledgerBalance } };

  const from = txns[0].txn_date;
  const to = txns[txns.length - 1].txn_date;
  // Accounting entries are "unmatched" only within the statement period (± a few days).
  const unmatchedLedger = ledger.filter(
    (l) => !confirmedEntryIds.has(l.journal_entry_id) && l.entry_date >= addDays(from, -5) && l.entry_date <= addDays(to, 5),
  );
  const suggestions = myMatches
    .filter((m) => m.status === "suggested")
    .map((m) => ({ ...m, entry: entryById.get(m.journal_entry_id) ?? null }));
  // A duplicate pair should be flagged on whichever member is still unreconciled.
  const dupOf = new Map<string, string>();
  for (const t of txns) {
    if (!t.possible_duplicate_of) continue;
    const partner = txns.find((x) => x.id === t.possible_duplicate_of);
    if (t.status === "unmatched") dupOf.set(t.id, t.possible_duplicate_of);
    else if (partner && partner.status === "unmatched") dupOf.set(partner.id, t.id);
  }
  const transactions = txns.map((t) => {
    const match = confirmed.find((m) => m.bank_transaction_id === t.id) ?? myMatches.find((m) => m.bank_transaction_id === t.id && m.status === "suggested") ?? null;
    return { ...t, possible_duplicate_of: dupOf.get(t.id) ?? null, match, entry: match ? (entryById.get(match.journal_entry_id) ?? null) : null };
  });
  const unmatchedBank = txns.filter((t) => t.status === "unmatched");
  const matched = txns.filter((t) => t.status === "matched").length;
  const excluded = txns.filter((t) => t.status === "excluded").length;
  const discrepancies = findDiscrepancies(
    unmatchedBank.filter((t) => !suggestions.some((s) => s.bank_transaction_id === t.id)),
    unmatchedLedger,
  );
  return {
    bankAccounts,
    bankAccount: bank,
    period: { from, to },
    transactions,
    unmatchedLedger,
    suggestions,
    discrepancies,
    stats: {
      total: txns.length,
      matched,
      unmatched: unmatchedBank.length,
      excluded,
      duplicates: dupOf.size,
      progress: txns.length ? Math.round(((matched + excluded) / txns.length) * 100) : 0,
    },
    balances: { statementClosing: lastWithBalance?.balance ?? null, ledgerBalance },
  };
}

/**
 * RECONCILIATION AGENT — run the deterministic matcher and store SUGGESTIONS.
 * Nothing is confirmed automatically; a human confirms each match (or bulk-confirms the
 * high-confidence ones explicitly).
 */
export async function runMatching(ctx: Ctx, bankAccountId: string) {
  if (!ctx.can("edit") && !ctx.can("approve")) throw new PermissionError();
  const started = Date.now();
  const view = await getReconciliationView(ctx, bankAccountId);
  if (!view.bankAccount) throw new AccountingError("No bank account found.");
  const rejected = await ctx.db.list("reconciliation_matches", {
    where: [
      ["business_id", "eq", ctx.business.id],
      ["status", "eq", "rejected"],
    ],
  });
  const rejectedPairs = new Set(rejected.map((r) => `${r.bank_transaction_id}:${r.journal_entry_id}`));
  const pending = new Set(view.suggestions.map((s) => s.bank_transaction_id));
  const pendingEntries = new Set(view.suggestions.map((s) => s.journal_entry_id));
  const bank = view.transactions.filter((t) => t.status === "unmatched" && !pending.has(t.id));
  const ledger = view.unmatchedLedger.filter((l) => !pendingEntries.has(l.journal_entry_id));
  const suggestions = suggestMatches(bank, ledger).filter((s) => !rejectedPairs.has(`${s.bankTransactionId}:${s.journalEntryId}`));
  if (suggestions.length) {
    await ctx.db.insert(
      "reconciliation_matches",
      suggestions.map((s) => ({
        business_id: ctx.business.id,
        bank_transaction_id: s.bankTransactionId,
        journal_entry_id: s.journalEntryId,
        match_type: "rule" as const,
        score: s.score,
        status: "suggested" as const,
        reasons: s.highConfidence ? ["High confidence", ...s.reasons] : s.reasons,
        created_by: ctx.user.id,
        confirmed_by: null,
        confirmed_at: null,
      })),
    );
  }
  await logAgentRun(ctx, {
    agent: "reconciliation",
    status: "succeeded",
    model: null,
    input_summary: `${bank.length} unmatched bank txns vs ${ledger.length} ledger items`,
    output: { suggestions: suggestions.length },
    confidence: null,
    error: null,
    duration_ms: Date.now() - started,
  });
  await audit(ctx, {
    action: "reconciliation.matching_run",
    entityType: "bank_account",
    entityId: bankAccountId,
    summary: `Matching engine suggested ${suggestions.length} match(es)`,
    actorType: "agent",
  });
  return suggestions.length;
}

async function loadMatch(ctx: Ctx, matchId: string) {
  const m = await ctx.db.getById("reconciliation_matches", matchId);
  if (!m || m.business_id !== ctx.business.id) throw new AccountingError("Match not found.");
  return m;
}

export async function confirmMatch(ctx: Ctx, matchId: string) {
  if (!ctx.can("approve")) throw new PermissionError("Confirming matches needs approval rights.");
  const m = await loadMatch(ctx, matchId);
  if (m.status !== "suggested") throw new AccountingError("This suggestion is no longer pending.");
  const txn = await ctx.db.getById("bank_transactions", m.bank_transaction_id);
  if (!txn || txn.status !== "unmatched") throw new AccountingError("The bank transaction is already reconciled.");
  const taken = await ctx.db.findOne("reconciliation_matches", [
    ["journal_entry_id", "eq", m.journal_entry_id],
    ["status", "eq", "confirmed"],
  ]);
  if (taken) throw new AccountingError("That journal entry is already matched to another bank transaction.");
  await ctx.db.update("reconciliation_matches", [["id", "eq", m.id]], { status: "confirmed", confirmed_by: ctx.user.id, confirmed_at: new Date().toISOString() });
  await ctx.db.update("bank_transactions", [["id", "eq", txn.id]], { status: "matched" });
  // Other suggestions for the same txn/entry become obsolete.
  const others = await ctx.db.list("reconciliation_matches", { where: [["status", "eq", "suggested"], ["business_id", "eq", ctx.business.id]] });
  for (const o of others) {
    if (o.id !== m.id && (o.bank_transaction_id === m.bank_transaction_id || o.journal_entry_id === m.journal_entry_id)) {
      await ctx.db.remove("reconciliation_matches", [["id", "eq", o.id]]);
    }
  }
  await audit(ctx, {
    action: "reconciliation.match_confirmed",
    entityType: "bank_transaction",
    entityId: txn.id,
    summary: `Matched bank txn "${txn.description}" (₹${Math.abs(bankAmount(txn)).toFixed(2)}) to entry (score ${m.score})`,
    after: { journal_entry_id: m.journal_entry_id },
  });
}

export async function confirmHighConfidence(ctx: Ctx, bankAccountId: string) {
  const view = await getReconciliationView(ctx, bankAccountId);
  let n = 0;
  for (const s of view.suggestions.filter((x) => x.reasons.includes("High confidence"))) {
    await confirmMatch(ctx, s.id);
    n++;
  }
  return n;
}

export async function rejectMatch(ctx: Ctx, matchId: string) {
  if (!ctx.can("approve") && !ctx.can("edit")) throw new PermissionError();
  const m = await loadMatch(ctx, matchId);
  const wasConfirmed = m.status === "confirmed";
  await ctx.db.update("reconciliation_matches", [["id", "eq", m.id]], { status: "rejected" });
  if (wasConfirmed) await ctx.db.update("bank_transactions", [["id", "eq", m.bank_transaction_id]], { status: "unmatched" });
  await audit(ctx, {
    action: wasConfirmed ? "reconciliation.match_undone" : "reconciliation.match_rejected",
    entityType: "bank_transaction",
    entityId: m.bank_transaction_id,
    summary: wasConfirmed ? "Confirmed match undone" : "Suggested match rejected",
  });
}

/** Manually reconcile a bank transaction with a specific posted journal entry. */
export async function manualMatch(ctx: Ctx, bankTxnId: string, entryId: string) {
  if (!ctx.can("approve")) throw new PermissionError("Manual reconciliation needs approval rights.");
  const txn = await ctx.db.getById("bank_transactions", bankTxnId);
  if (!txn || txn.business_id !== ctx.business.id) throw new AccountingError("Bank transaction not found.");
  if (txn.status !== "unmatched") throw new AccountingError("This bank transaction is already reconciled.");
  const bank = await ctx.db.getById("bank_accounts", txn.bank_account_id);
  const items = await ledgerItems(ctx, bank!);
  const item = items.find((i) => i.journal_entry_id === entryId);
  if (!item) throw new AccountingError("That entry does not move this bank account.");
  if (toPaise(item.amount) !== toPaise(bankAmount(txn))) {
    throw new AccountingError(
      `Amounts differ (bank ₹${bankAmount(txn).toFixed(2)} vs ledger ₹${item.amount.toFixed(2)}). Post an adjusting entry for the difference first.`,
    );
  }
  const taken = await ctx.db.findOne("reconciliation_matches", [
    ["journal_entry_id", "eq", entryId],
    ["status", "eq", "confirmed"],
  ]);
  if (taken) throw new AccountingError("That journal entry is already matched.");
  await ctx.db.insert("reconciliation_matches", {
    business_id: ctx.business.id,
    bank_transaction_id: txn.id,
    journal_entry_id: entryId,
    match_type: "manual",
    score: 100,
    status: "confirmed",
    reasons: ["Matched manually"],
    created_by: ctx.user.id,
    confirmed_by: ctx.user.id,
    confirmed_at: new Date().toISOString(),
  });
  await ctx.db.update("bank_transactions", [["id", "eq", txn.id]], { status: "matched" });
  await audit(ctx, {
    action: "reconciliation.manual_match",
    entityType: "bank_transaction",
    entityId: txn.id,
    summary: `Manually matched "${txn.description}" to ${formatEntryNumber(item.entry.entry_number)}`,
  });
}

/**
 * "Create missing transaction": book an unmatched bank line, either as a payment against an
 * open invoice or directly against an account, and reconcile it in one step.
 */
export async function createFromBankTxn(ctx: Ctx, input: { txnId: string; mode: "account"; accountId: string; description?: string } | { txnId: string; mode: "invoice"; invoiceId: string }) {
  if (!ctx.can("approve")) throw new PermissionError("Creating posted transactions needs approval rights.");
  const txn = await ctx.db.getById("bank_transactions", input.txnId);
  if (!txn || txn.business_id !== ctx.business.id) throw new AccountingError("Bank transaction not found.");
  if (txn.status !== "unmatched") throw new AccountingError("This bank transaction is already reconciled.");
  const bank = await ctx.db.getById("bank_accounts", txn.bank_account_id);
  if (!bank) throw new AccountingError("Bank account not found.");
  let entryId: string;
  if (input.mode === "invoice") {
    const inv = await ctx.db.getById("invoices", input.invoiceId);
    if (!inv || inv.business_id !== ctx.business.id) throw new AccountingError("Invoice not found.");
    const expectedSign = inv.direction === "sales" ? 1 : -1;
    if (Math.sign(bankAmount(txn)) !== expectedSign) {
      throw new AccountingError(inv.direction === "sales" ? "Customer receipts must be money coming in." : "Vendor payments must be money going out.");
    }
    const { entry } = await recordPayment(ctx, {
      invoiceId: inv.id,
      amount: Math.abs(bankAmount(txn)),
      paymentDate: txn.txn_date,
      bankAccountId: bank.id,
      reference: txn.reference,
      bankTransactionId: txn.id,
    });
    entryId = entry.id;
  } else {
    const accounts = await listAccounts(ctx.db, ctx.business.id);
    const acc = accounts.find((a) => a.id === input.accountId && a.is_active);
    if (!acc) throw new AccountingError("Choose a valid account.");
    if (acc.id === bank.ledger_account_id) throw new AccountingError("Choose an account other than the bank account itself.");
    const label = input.description?.trim() || txn.description;
    const entry = await createJournalEntry(ctx, {
      entryDate: txn.txn_date,
      description: label,
      lines: buildBankPosting(bank.ledger_account_id, acc.id, txn.debit, txn.credit, label),
      status: "posted",
      sourceType: "bank",
      sourceBankTransactionId: txn.id,
    });
    entryId = entry.id;
  }
  await ctx.db.insert("reconciliation_matches", {
    business_id: ctx.business.id,
    bank_transaction_id: txn.id,
    journal_entry_id: entryId,
    match_type: "created",
    score: 100,
    status: "confirmed",
    reasons: ["Entry created from bank transaction"],
    created_by: ctx.user.id,
    confirmed_by: ctx.user.id,
    confirmed_at: new Date().toISOString(),
  });
  await ctx.db.update("bank_transactions", [["id", "eq", txn.id]], { status: "matched" });
  await audit(ctx, {
    action: "reconciliation.entry_created",
    entityType: "bank_transaction",
    entityId: txn.id,
    summary: `Created and matched entry for "${txn.description}"`,
    after: { journal_entry_id: entryId },
  });
}

export async function setExcluded(ctx: Ctx, txnId: string, excluded: boolean, reason?: string) {
  if (!ctx.can("approve")) throw new PermissionError();
  const txn = await ctx.db.getById("bank_transactions", txnId);
  if (!txn || txn.business_id !== ctx.business.id) throw new AccountingError("Bank transaction not found.");
  if (txn.status === "matched") throw new AccountingError("Undo the match before excluding this transaction.");
  await ctx.db.update("bank_transactions", [["id", "eq", txn.id]], { status: excluded ? "excluded" : "unmatched" });
  await audit(ctx, {
    action: excluded ? "bank_transaction.excluded" : "bank_transaction.included",
    entityType: "bank_transaction",
    entityId: txn.id,
    summary: `${excluded ? "Excluded" : "Re-included"} "${txn.description}"${reason ? `: ${reason}` : ""}`,
  });
}
