/** Display labels shared by server and client components (no server-only imports). */
import type { DocType } from "@/lib/db/schema";

export const DOC_TYPE_LABELS: Record<DocType, string> = {
  purchase_invoice: "Purchase invoice",
  sales_invoice: "Sales invoice",
  receipt: "Receipt",
  credit_note: "Credit note",
  debit_note: "Debit note",
  bank_statement: "Bank statement",
  other: "Other",
};

export const METHOD_LABELS: Record<string, string> = {
  openai: "AI extraction (OpenAI)",
  heuristic: "Rule-based parser",
  parser: "Statement parser",
  manual: "Manual entry",
};
