/**
 * File-based import adapters for Tally and Zoho Books exports (CSV or XLSX). These are NOT
 * live integrations: the user exports a report from Tally / Zoho Books and uploads it. Each
 * adapter maps the export's columns, validates every row deterministically (amounts in
 * integer paise) and returns a preview. Nothing is written to the books by an adapter.
 */
import { fromPaise, toPaise } from "@/lib/money";

export type ImportSource = "tally" | "zoho_books";
export type Cell = string | number | boolean | Date | null;

export interface AdapterResult {
  rowCount: number;
  errors: string[];
  preview: Record<string, unknown>[];
  summary: Record<string, number | string | boolean>;
}

interface Adapter {
  source: ImportSource;
  kind: string;
  label: string;
  howToExport: string;
  /** Accepted header names per field (case-insensitive). */
  columns: Record<string, string[]>;
  required: string[];
  validate(rows: Record<string, Cell>[]): AdapterResult;
}

const num = (c: Cell): number | null => {
  if (c === null || c === "") return 0;
  if (typeof c === "number") return c;
  const s = String(c).replace(/[₹,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  if (/(dr|cr)$/i.test(s)) return Number(s.replace(/(dr|cr)$/i, "")) * (/cr$/i.test(s) ? -1 : 1);
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const text = (c: Cell) => (c === null ? "" : String(c).trim());

function trialBalance(rows: Record<string, Cell>[], nameField: string): AdapterResult {
  const errors: string[] = [];
  let dr = 0;
  let cr = 0;
  const preview: Record<string, unknown>[] = [];
  rows.forEach((r, i) => {
    const line = i + 2;
    const name = text(r[nameField]);
    if (!name) return errors.push(`Row ${line}: missing ledger/account name`);
    if (/^(grand )?total$/i.test(name)) return; // export footer
    const d = num(r.debit);
    const c = num(r.credit);
    if (d === null || c === null) return errors.push(`Row ${line} (${name}): amount is not a number`);
    if (d < 0 || c < 0) return errors.push(`Row ${line} (${name}): negative amount — use the other column instead`);
    if (d && c) return errors.push(`Row ${line} (${name}): both debit and credit have a value`);
    dr += toPaise(d);
    cr += toPaise(c);
    preview.push({ name, debit: fromPaise(toPaise(d)), credit: fromPaise(toPaise(c)) });
  });
  if (!preview.length) errors.push("No balances found in the file.");
  const balanced = dr === cr;
  if (preview.length && !balanced) errors.push(`Trial balance does not balance: debits ₹${fromPaise(dr).toFixed(2)} vs credits ₹${fromPaise(cr).toFixed(2)}`);
  return { rowCount: preview.length, errors, preview: preview.slice(0, 200), summary: { totalDebit: fromPaise(dr), totalCredit: fromPaise(cr), balanced } };
}

export const ADAPTERS: Adapter[] = [
  {
    source: "tally",
    kind: "trial_balance",
    label: "Tally — Trial Balance",
    howToExport: "Gateway of Tally → Display More Reports → Trial Balance → (set period) → Export → Excel or CSV, with 'Closing balance' shown in separate Debit and Credit columns.",
    columns: { name: ["particulars", "ledger", "ledger name", "name"], debit: ["debit", "closing debit", "closing balance debit", "dr"], credit: ["credit", "closing credit", "closing balance credit", "cr"] },
    required: ["name", "debit", "credit"],
    validate: (rows) => trialBalance(rows, "name"),
  },
  {
    source: "tally",
    kind: "ledger_masters",
    label: "Tally — Ledger list",
    howToExport: "Gateway of Tally → Display More Reports → List of Accounts → Export (Excel/CSV) with Name, Under (group) and Opening Balance.",
    columns: { name: ["name", "ledger", "ledger name", "particulars"], group: ["under", "group", "parent"], opening: ["opening balance", "opening", "op. balance"] },
    required: ["name", "group"],
    validate: (rows) => {
      const errors: string[] = [];
      const seen = new Set<string>();
      const preview: Record<string, unknown>[] = [];
      rows.forEach((r, i) => {
        const name = text(r.name);
        if (!name) return errors.push(`Row ${i + 2}: missing ledger name`);
        if (seen.has(name.toLowerCase())) return errors.push(`Row ${i + 2}: duplicate ledger "${name}"`);
        seen.add(name.toLowerCase());
        const opening = num(r.opening ?? null);
        if (opening === null) return errors.push(`Row ${i + 2} (${name}): opening balance is not a number`);
        if (!text(r.group)) errors.push(`Row ${i + 2} (${name}): missing group (Under)`);
        preview.push({ name, group: text(r.group), opening: fromPaise(toPaise(opening)) });
      });
      return { rowCount: preview.length, errors, preview: preview.slice(0, 200), summary: { ledgers: preview.length } };
    },
  },
  {
    source: "zoho_books",
    kind: "trial_balance",
    label: "Zoho Books — Trial Balance",
    howToExport: "Reports → Accountant → Trial Balance → (set date) → Export → CSV or XLSX.",
    columns: { name: ["account", "account name", "name"], debit: ["debit", "net debit"], credit: ["credit", "net credit"] },
    required: ["name", "debit", "credit"],
    validate: (rows) => trialBalance(rows, "name"),
  },
  {
    source: "zoho_books",
    kind: "chart_of_accounts",
    label: "Zoho Books — Chart of Accounts",
    howToExport: "Accountant → Chart of Accounts → ⋯ → Export → CSV or XLSX.",
    columns: { name: ["account name", "name"], code: ["account code", "code"], type: ["account type", "type"] },
    required: ["name", "type"],
    validate: (rows) => {
      const errors: string[] = [];
      const preview: Record<string, unknown>[] = [];
      const codes = new Set<string>();
      rows.forEach((r, i) => {
        const name = text(r.name);
        if (!name) return errors.push(`Row ${i + 2}: missing account name`);
        const code = text(r.code ?? null);
        if (code && codes.has(code)) errors.push(`Row ${i + 2}: duplicate account code ${code}`);
        if (code) codes.add(code);
        if (!text(r.type)) errors.push(`Row ${i + 2} (${name}): missing account type`);
        preview.push({ name, code: code || null, type: text(r.type) });
      });
      return { rowCount: preview.length, errors, preview: preview.slice(0, 200), summary: { accounts: preview.length } };
    },
  },
];

export function findAdapter(source: string, kind: string) {
  return ADAPTERS.find((a) => a.source === source && a.kind === kind) ?? null;
}

/** Map a grid (first row = headers, possibly after title rows) to adapter fields and validate. */
export function runAdapter(adapter: Adapter, grid: Cell[][]): AdapterResult {
  // Exports often start with company-name/title rows: use the first row that has the required headers.
  const norm = (c: Cell) => text(c).toLowerCase().replace(/\s+/g, " ");
  const headerIdx = grid.findIndex((row) => adapter.required.every((f) => row.some((c) => adapter.columns[f].includes(norm(c)))));
  if (headerIdx < 0) {
    return { rowCount: 0, errors: [`Could not find the expected columns. Required: ${adapter.required.map((f) => adapter.columns[f][0]).join(", ")}. ${adapter.howToExport}`], preview: [], summary: {} };
  }
  const header = grid[headerIdx].map(norm);
  const index: Record<string, number> = {};
  for (const [field, names] of Object.entries(adapter.columns)) {
    const i = header.findIndex((h) => names.includes(h));
    if (i >= 0) index[field] = i;
  }
  const rows = grid
    .slice(headerIdx + 1)
    .filter((r) => r.some((c) => text(c) !== ""))
    .map((r) => Object.fromEntries(Object.entries(index).map(([f, i]) => [f, r[i] ?? null])) as Record<string, Cell>);
  return adapter.validate(rows);
}
