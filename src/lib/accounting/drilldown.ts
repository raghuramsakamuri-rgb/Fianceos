/**
 * TRANSACTIONS DRILL-DOWN — pure and deterministic. Every aggregate number in FinanceOS links
 * to the Transactions view with the filter that produced it; this function returns the exact
 * posted lines (or cash-flow allocations) behind that number. Their total equals the figure.
 *   account=<id>              one account's movement in the period
 *   type=revenue|expense|…    all accounts of a type (optionally category=<cat>)
 *   party=<id>|none           lines tagged to a vendor/customer (or untagged)
 *   cash=1                    all cash & bank lines up to `to` (cash balance)
 *   cashflow=<accountId>      cash-flow allocations attributed to that account
 */
import type { AccountRow, JournalEntryRow } from "@/lib/db/schema";
import { addMonths, isISODate, startOfMonth, type ISODate } from "@/lib/dates";
import { fromPaise, toPaise } from "@/lib/money";
import { cashFlowContributions, isDebitNormal, type PostedLine } from "./engine";
import { CATEGORY_LABELS } from "./chart-of-accounts";

export interface DrillDownParams {
  account?: string;
  type?: string;
  category?: string;
  /** Account subtype, e.g. tax_output / tax_input for GST figures. */
  subtype?: string;
  party?: string;
  cash?: string;
  cashflow?: string;
  from?: string;
  to?: string;
}

export interface DrillDownRow {
  key: string;
  entryId: string;
  date: ISODate;
  number: number;
  description: string;
  account: string;
  party: string | null;
  amount: number;
}

export function drillDown(
  L: { accounts: AccountRow[]; entries: JournalEntryRow[]; posted: PostedLine[] },
  p: DrillDownParams,
  today: ISODate,
): { rows: DrillDownRow[]; total: number; filters: string[]; signNote: string; from: ISODate; to: ISODate } {
  const to = isISODate(p.to) ? p.to : today;
  const from = isISODate(p.from) ? p.from : p.cash ? "1900-01-01" : addMonths(startOfMonth(today), -2);
  const byId = new Map(L.accounts.map((a) => [a.id, a]));
  const entries = new Map(L.entries.map((e) => [e.id, e]));
  const filters: string[] = [];
  let rows: DrillDownRow[] = [];
  let signNote: string;

  if (p.cashflow) {
    const acc = byId.get(p.cashflow);
    filters.push(`cash flow attributed to ${acc ? `${acc.code} ${acc.name}` : "account"}`);
    signNote = "Positive = cash in, negative = cash out.";
    rows = cashFlowContributions(L.accounts, L.posted, from, to)
      .filter((c) => c.account_id === p.cashflow)
      .map((c, i) => {
        const e = entries.get(c.journal_entry_id)!;
        return { key: `${c.journal_entry_id}-${i}`, entryId: e.id, date: e.entry_date, number: e.entry_number, description: e.description, account: acc ? `${acc.code} ${acc.name}` : "", party: null, amount: c.amount };
      });
  } else {
    let posted = L.posted.filter((l) => l.entry_date >= from && l.entry_date <= to);
    if (p.account) {
      posted = posted.filter((l) => l.account_id === p.account);
      const a = byId.get(p.account);
      filters.push(a ? `account ${a.code} ${a.name}` : "account");
    }
    if (p.cash) {
      posted = posted.filter((l) => ["cash", "bank"].includes(byId.get(l.account_id)?.subtype ?? ""));
      filters.push("all cash & bank accounts");
    }
    if (p.type) {
      posted = posted.filter((l) => byId.get(l.account_id)?.type === p.type);
      filters.push(`${p.type} accounts`);
    }
    if (p.subtype) {
      posted = posted.filter((l) => byId.get(l.account_id)?.subtype === p.subtype);
      filters.push(p.subtype === "tax_output" ? "GST output tax accounts" : p.subtype === "tax_input" ? "GST input credit accounts" : `subtype: ${p.subtype}`);
    }
    if (p.category) {
      posted = posted.filter((l) => (byId.get(l.account_id)?.category ?? "other") === p.category);
      filters.push(`category: ${CATEGORY_LABELS[p.category as keyof typeof CATEGORY_LABELS] ?? p.category}`);
    }
    if (p.party) {
      // "none" mirrors the reports exactly: expense reports group by vendor, revenue reports by customer.
      const untagged = (l: PostedLine) => (p.type === "expense" ? !l.vendor_id : p.type === "revenue" ? !l.customer_id : !l.vendor_id && !l.customer_id);
      posted = posted.filter((l) => (p.party === "none" ? untagged(l) : l.vendor_id === p.party || l.customer_id === p.party));
      filters.push(p.party === "none" ? "lines without a vendor or customer" : "one vendor/customer");
    }
    signNote = "Amounts are on each account's normal side: positive increases the balance shown in reports.";
    rows = posted.map((l, i) => {
      const a = byId.get(l.account_id)!;
      const natural = isDebitNormal(a.type) ? toPaise(l.debit) - toPaise(l.credit) : toPaise(l.credit) - toPaise(l.debit);
      return { key: `${l.journal_entry_id}-${i}`, entryId: l.journal_entry_id, date: l.entry_date, number: l.entry_number ?? 0, description: l.entry_description ?? "", account: `${a.code} ${a.name}`, party: l.vendor_id ?? l.customer_id ?? null, amount: fromPaise(natural) };
    });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.number - b.number);
  return { rows, total: fromPaise(rows.reduce((s, r) => s + toPaise(r.amount), 0)), filters, signNote, from, to };
}
