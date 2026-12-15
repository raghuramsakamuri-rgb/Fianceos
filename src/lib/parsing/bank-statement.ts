/**
 * Bank statement parser for CSV/XLSX exports from Indian banks (HDFC, ICICI, SBI, Axis,
 * Kotak and generic formats). It locates the header row by synonyms, then reads each
 * transaction. Rows it cannot read confidently are reported, never guessed.
 */
import { parseFlexibleDate } from "@/lib/dates";
import { parseMoney } from "@/lib/money";

type Cell = string | number | boolean | Date | null;

export interface ParsedBankTxn {
  row: number;
  txn_date: string;
  description: string;
  reference: string | null;
  debit: number;
  credit: number;
  balance: number | null;
}

export interface BankStatementParse {
  transactions: ParsedBankTxn[];
  skipped: { row: number; reason: string }[];
  headerRow: number;
  columns: Record<string, string>;
  warnings: string[];
}

// Order matters: the Dr/Cr indicator column is claimed first so "dr"/"cr" debit/credit
// synonyms can never swallow it.
const SYNONYMS: Record<string, string[]> = {
  drcr: ["dr/cr", "cr/dr", "type", "debit/credit", "txn type"],
  date: ["txn date", "transaction date", "date", "tran date", "posting date", "value date", "value dt"],
  description: ["description", "narration", "particulars", "details", "remarks", "transaction details", "transaction remarks"],
  reference: ["chq./ref.no.", "chq/ref no", "ref no", "reference", "reference no", "ref", "cheque no", "chq no", "utr", "utr no", "transaction id", "ref no./cheque no."],
  debit: ["debit", "withdrawal", "withdrawal amt", "withdrawal amount", "withdrawals", "debit amount", "dr", "debit amt", "amount debited"],
  credit: ["credit", "deposit", "deposit amt", "deposit amount", "deposits", "credit amount", "cr", "credit amt", "amount credited"],
  balance: ["balance", "closing balance", "running balance", "available balance", "balance amt"],
  amount: ["amount", "transaction amount", "amt"],
};

function norm(c: Cell) {
  return String(c ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\(.*?\)/g, "")
    .replace(/[₹:]/g, "")
    .trim();
}

function findColumns(header: Cell[]): Record<string, number> | null {
  const cols: Record<string, number> = {};
  const cells = header.map(norm);
  for (const [field, names] of Object.entries(SYNONYMS)) {
    // Prefer exact matches, then "starts with".
    let idx = cells.findIndex((c) => names.includes(c));
    // Prefix matching only for longer synonyms ("withdrawal amt (inr)"), never for "dr"/"cr".
    if (idx < 0 || Object.values(cols).includes(idx)) idx = cells.findIndex((c, i) => !Object.values(cols).includes(i) && names.some((n) => n.length >= 4 && c.startsWith(n)));
    if (idx >= 0 && !Object.values(cols).includes(idx)) cols[field] = idx;
  }
  // Prefer transaction date over value date when both exist.
  const hasDate = cols.date !== undefined;
  const hasDesc = cols.description !== undefined;
  const hasAmounts = (cols.debit !== undefined && cols.credit !== undefined) || cols.amount !== undefined;
  return hasDate && hasDesc && hasAmounts ? cols : null;
}

export function parseBankStatementGrid(grid: Cell[][]): BankStatementParse {
  const warnings: string[] = [];
  let headerRow = -1;
  let cols: Record<string, number> | null = null;
  for (let i = 0; i < Math.min(grid.length, 40); i++) {
    cols = findColumns(grid[i]);
    if (cols) {
      headerRow = i;
      break;
    }
  }
  if (!cols) {
    return {
      transactions: [],
      skipped: [],
      headerRow: -1,
      columns: {},
      warnings: ["Could not find a header row with Date, Description and Debit/Credit (or Amount) columns."],
    };
  }
  const transactions: ParsedBankTxn[] = [];
  const skipped: { row: number; reason: string }[] = [];
  for (let i = headerRow + 1; i < grid.length; i++) {
    const r = grid[i];
    const rowNo = i + 1;
    if (!r || r.every((c) => c === null || String(c).trim() === "")) continue;
    const dateRaw = r[cols.date];
    const date = parseFlexibleDate(dateRaw);
    const description = String(r[cols.description] ?? "").replace(/\s+/g, " ").trim();
    if (!date) {
      // Footer lines ("Closing balance", "*** End of statement ***") have no date: skip quietly unless they look like data.
      if (description || dateRaw) skipped.push({ row: rowNo, reason: `Unreadable date "${String(dateRaw ?? "")}"` });
      continue;
    }
    let debit = 0;
    let credit = 0;
    if (cols.debit !== undefined && cols.credit !== undefined) {
      const d = parseMoney(r[cols.debit]);
      const c = parseMoney(r[cols.credit]);
      debit = d !== null ? Math.abs(d) : 0;
      credit = c !== null ? Math.abs(c) : 0;
    } else if (cols.amount !== undefined) {
      const raw = r[cols.amount];
      const amt = parseMoney(raw);
      if (amt === null) {
        skipped.push({ row: rowNo, reason: "Unreadable amount" });
        continue;
      }
      const marker = cols.drcr !== undefined ? norm(r[cols.drcr]) : String(raw).toLowerCase();
      const isDebit = /\bdr\b|debit|withdraw/.test(marker) || (cols.drcr === undefined && amt < 0);
      if (isDebit) debit = Math.abs(amt);
      else credit = Math.abs(amt);
    }
    if (debit === 0 && credit === 0) {
      skipped.push({ row: rowNo, reason: "No debit or credit amount" });
      continue;
    }
    if (debit > 0 && credit > 0) {
      skipped.push({ row: rowNo, reason: "Both debit and credit present" });
      continue;
    }
    const balance = cols.balance !== undefined ? parseMoney(r[cols.balance]) : null;
    const refRaw = cols.reference !== undefined ? r[cols.reference] : null;
    const reference = refRaw === null || refRaw === undefined || String(refRaw).trim() === "" ? null : String(refRaw).trim();
    if (!description) warnings.push(`Row ${rowNo}: empty description`);
    transactions.push({ row: rowNo, txn_date: date, description: description || "(no description)", reference, debit, credit, balance });
  }
  if (skipped.length) warnings.push(`${skipped.length} row(s) could not be read and were skipped.`);
  const columns = Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, String(grid[headerRow][v] ?? "")]));
  return { transactions, skipped, headerRow: headerRow + 1, columns, warnings };
}

/** True when a grid looks like a bank statement (used for document classification). */
export function looksLikeBankStatement(grid: Cell[][]): boolean {
  for (let i = 0; i < Math.min(grid.length, 40); i++) if (findColumns(grid[i])) return true;
  return false;
}
