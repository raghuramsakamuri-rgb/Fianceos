/**
 * Deterministic bank reconciliation engine.
 *
 * Candidate accounting items are journal entries that move the bank account's ledger
 * account. Each (bank transaction, candidate) pair gets a 0–100 score:
 *   amount       50 pts  exact to the paisa (required — no partial amount matching)
 *   date         25 pts  same day = 25, decays linearly to 0 at MAX_DATE_GAP days
 *   reference    15 pts  bank reference/UTR found in the entry text (or vice-versa)
 *   description  10 pts  token similarity between narration and entry/party names
 * Matches are only ever SUGGESTED. A human confirms them; nothing is auto-approved.
 * "High confidence" (≥ 85 and the only candidate at that amount) is a UI hint for bulk
 * confirmation, not an automatic action.
 */
import { toPaise } from "@/lib/money";
import { diffDays, type ISODate } from "@/lib/dates";

export const MAX_DATE_GAP = 10;
export const HIGH_CONFIDENCE = 85;
export const MIN_SUGGEST_SCORE = 55;

export interface BankItem {
  id: string;
  txn_date: ISODate;
  description: string;
  reference: string | null;
  debit: number;
  credit: number;
}

export interface LedgerItem {
  journal_entry_id: string;
  entry_date: ISODate;
  /** Net movement of the bank ledger account in this entry: + money in, − money out. */
  amount: number;
  text: string;
}

export interface MatchSuggestion {
  bankTransactionId: string;
  journalEntryId: string;
  score: number;
  reasons: string[];
  highConfidence: boolean;
}

const STOP = new Set([
  "the", "and", "for", "to", "from", "by", "of", "pvt", "ltd", "private", "limited", "llp", "inc",
  "neft", "rtgs", "imps", "upi", "transfer", "payment", "paid", "received", "txn", "ref", "no", "cr", "dr",
  "inb", "ach", "nach", "ecs", "chq", "cheque", "a/c", "ac", "bank", "india", "invoice", "inv",
]);

export function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 2 && !STOP.has(t) && !/^\d+$/.test(t)),
  );
}

export function similarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / Math.min(ta.size, tb.size);
}

function normRef(s: string | null | undefined) {
  return (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function bankAmount(b: BankItem): number {
  return (toPaise(b.credit) - toPaise(b.debit)) / 100;
}

export function scorePair(b: BankItem, l: LedgerItem): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  if (toPaise(bankAmount(b)) !== toPaise(l.amount)) return { score: 0, reasons: ["Amount differs"] };
  let score = 50;
  reasons.push("Exact amount match");
  const gap = Math.abs(diffDays(b.txn_date, l.entry_date));
  if (gap > MAX_DATE_GAP) {
    reasons.push(`Dates ${gap} days apart`);
  } else {
    const pts = Math.round(25 * (1 - gap / MAX_DATE_GAP));
    score += pts;
    reasons.push(gap === 0 ? "Same date" : `Dates ${gap} day${gap === 1 ? "" : "s"} apart`);
  }
  const ref = normRef(b.reference);
  const text = normRef(l.text);
  if (ref.length >= 5 && text.includes(ref)) {
    score += 15;
    reasons.push("Reference number matches");
  } else {
    // Look for any long alphanumeric token of the narration inside the entry text.
    const longTokens = (b.description.toUpperCase().match(/[A-Z0-9-/]{6,}/g) ?? []).map(normRef).filter((t) => t.length >= 6);
    if (longTokens.some((t) => text.includes(t))) {
      score += 15;
      reasons.push("Invoice/reference number found in narration");
    }
  }
  const sim = similarity(b.description, l.text);
  if (sim > 0) {
    const pts = Math.round(10 * Math.min(1, sim));
    score += pts;
    reasons.push(`Description similarity ${Math.round(sim * 100)}%`);
  }
  return { score: Math.min(100, score), reasons };
}

/**
 * Greedy one-to-one assignment: best-scoring pairs first, each bank transaction and
 * each journal entry used at most once.
 */
export function suggestMatches(bank: BankItem[], ledger: LedgerItem[]): MatchSuggestion[] {
  const pairs: MatchSuggestion[] = [];
  for (const b of bank) {
    const sameAmount = ledger.filter((l) => toPaise(l.amount) === toPaise(bankAmount(b)));
    for (const l of sameAmount) {
      const { score, reasons } = scorePair(b, l);
      if (score >= MIN_SUGGEST_SCORE) {
        pairs.push({
          bankTransactionId: b.id,
          journalEntryId: l.journal_entry_id,
          score,
          reasons,
          highConfidence: score >= HIGH_CONFIDENCE && sameAmount.length === 1,
        });
      }
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const usedBank = new Set<string>();
  const usedLedger = new Set<string>();
  const out: MatchSuggestion[] = [];
  for (const p of pairs) {
    if (usedBank.has(p.bankTransactionId) || usedLedger.has(p.journalEntryId)) continue;
    usedBank.add(p.bankTransactionId);
    usedLedger.add(p.journalEntryId);
    out.push(p);
  }
  return out;
}

export interface Discrepancy {
  bankTransactionId: string;
  journalEntryId: string;
  bankAmount: number;
  ledgerAmount: number;
  difference: number;
  reason: string;
}

/**
 * Near-misses worth a human look: same reference or strong description match, close
 * dates, but amounts that differ by up to 10% (short payments, bank charges deducted…).
 */
export function findDiscrepancies(bank: BankItem[], ledger: LedgerItem[]): Discrepancy[] {
  const out: Discrepancy[] = [];
  for (const b of bank) {
    const ba = bankAmount(b);
    for (const l of ledger) {
      if (Math.sign(ba) !== Math.sign(l.amount)) continue;
      const diff = toPaise(ba) - toPaise(l.amount);
      if (diff === 0) continue;
      if (Math.abs(diff) > Math.abs(toPaise(l.amount)) * 0.1) continue;
      if (Math.abs(diffDays(b.txn_date, l.entry_date)) > MAX_DATE_GAP) continue;
      const ref = normRef(b.reference);
      const refHit = ref.length >= 5 && normRef(l.text).includes(ref);
      const sim = similarity(b.description, l.text);
      if (!refHit && sim < 0.5) continue;
      out.push({
        bankTransactionId: b.id,
        journalEntryId: l.journal_entry_id,
        bankAmount: ba,
        ledgerAmount: l.amount,
        difference: diff / 100,
        reason: refHit ? "Same reference, different amount" : "Similar description, different amount",
      });
    }
  }
  return out;
}

/** Stable fingerprint used to de-duplicate statement imports. */
export function bankTxnFingerprint(t: { txn_date: string; description: string; debit: number; credit: number; reference: string | null; balance: number | null }) {
  return [
    t.txn_date,
    t.description.trim().toLowerCase().replace(/\s+/g, " "),
    toPaise(t.debit),
    toPaise(t.credit),
    normRef(t.reference),
    t.balance === null ? "" : toPaise(t.balance),
  ].join("|");
}

/** Same date, amount and narration within one account → likely duplicate. */
export function findPossibleDuplicates<T extends BankItem>(txns: T[]): Map<string, string> {
  const seen = new Map<string, string>();
  const dupes = new Map<string, string>();
  for (const t of [...txns].sort((a, b) => a.txn_date.localeCompare(b.txn_date) || a.id.localeCompare(b.id))) {
    const key = `${t.txn_date}|${toPaise(t.debit)}|${toPaise(t.credit)}|${t.description.trim().toLowerCase()}`;
    const first = seen.get(key);
    if (first) dupes.set(t.id, first);
    else seen.set(key, t.id);
  }
  return dupes;
}
