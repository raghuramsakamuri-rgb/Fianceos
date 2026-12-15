import "server-only";
import { env, isOpenAIConfigured } from "@/lib/env";
import { extractPdfText, looksScanned } from "@/lib/parsing/pdf";
import { parseTabular } from "@/lib/parsing/tabular";
import { looksLikeBankStatement, parseBankStatementGrid, type BankStatementParse } from "@/lib/parsing/bank-statement";
import { extractInvoiceHeuristically } from "@/lib/parsing/invoice-heuristics";
import { toPaise } from "@/lib/money";
import { emptyExtraction, invoiceExtractionJsonSchema, invoiceExtractionSchema, type InvoiceExtraction } from "./extraction-schema";
import { structuredCompletion } from "./openai";
import { validateExtraction, type ValidationOutcome } from "./validate-extraction";

/**
 * DOCUMENT AGENT
 * Input:  file bytes + MIME type + the business's identity (name, GSTIN) + today's date.
 * Output: either an invoice-like extraction (every field with a confidence score, validated
 *         deterministically) or a parsed bank statement, plus how it was produced.
 * Never:  writes to the ledger. Approval of the extraction is always a human action.
 */
export type DocumentAgentResult =
  | {
      kind: "invoice";
      extraction: InvoiceExtraction;
      validation: ValidationOutcome;
      method: "openai" | "heuristic" | "manual";
      model: string | null;
      rawTextExcerpt: string | null;
      notes: string[];
    }
  | { kind: "bank_statement"; parse: BankStatementParse; method: "parser"; notes: string[] }
  | { kind: "other"; method: "parser"; notes: string[] };

export interface DocumentAgentInput {
  buf: Buffer;
  mime: string;
  fileName: string;
  hintedType: string | null;
  business: { name: string; gstin: string | null };
  today: string;
}

const SYSTEM_PROMPT = `You extract structured data from Indian GST financial documents (tax invoices, bills of supply, receipts, credit notes, debit notes).
Rules:
- Only report values that are printed on the document. If a value is not present or not legible, return null with confidence 0. Never infer, estimate, add up or otherwise compute a value. Report total_tax only if a total tax figure is printed; FinanceOS computes totals itself.
- Dates must be YYYY-MM-DD. Amounts are plain numbers in rupees (no commas, no currency symbols). Credit/debit note amounts are positive.
- seller = the party issuing the document (supplier). buyer = the recipient ("Bill to").
- doc_type: "sales_invoice" if the seller is the user's business, "purchase_invoice" if the buyer is the user's business, "receipt" for payment receipts/cash memos, "credit_note"/"debit_note" when titled so, "other" if not a financial document.
- confidence is your certainty (0–1) that the value is exactly what is printed. Use < 0.8 for anything partially legible or ambiguous.
- payment_status: "paid" only if the document states it was paid; "unpaid" if it shows a balance due; otherwise "unknown".
- line_items: one entry per printed line item; use null for columns that are not printed.
- notes: short remarks about legibility problems or anything a reviewer should check.`;

function businessLine(b: DocumentAgentInput["business"]) {
  return `The user's business is "${b.name}"${b.gstin ? ` with GSTIN ${b.gstin}` : " (no GSTIN on file)"}.`;
}

/**
 * Totals are never taken from a model's arithmetic: total GST is recomputed here from the
 * tax heads that were READ from the document. A printed total that disagrees is kept out
 * and flagged, so a human checks it.
 */
export function deriveTaxTotal(ex: InvoiceExtraction, notes: string[]) {
  const heads = [ex.cgst, ex.sgst, ex.igst].filter((f) => f.value !== null);
  if (!heads.length) return;
  const sumP = heads.reduce((s, f) => s + toPaise(f.value!), 0);
  const printed = ex.total_tax.value;
  if (printed !== null && toPaise(printed) !== sumP) {
    notes.push(`Printed total GST (${printed.toFixed(2)}) differs from CGST + SGST + IGST (${(sumP / 100).toFixed(2)}); the computed figure is used — please verify.`);
  }
  ex.total_tax = { value: sumP / 100, confidence: Math.min(...heads.map((f) => f.confidence), printed !== null && toPaise(printed) !== sumP ? 0.5 : 1) };
}

async function aiExtract(input: DocumentAgentInput, text: string | null): Promise<{ extraction: InvoiceExtraction; model: string }> {
  const parts: ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string; detail: "high" } } | { type: "file"; file: { filename: string; file_data: string } })[] = [
    { type: "text", text: `${businessLine(input.business)}\nFile name: ${input.fileName}\n${input.hintedType ? `The uploader classified it as: ${input.hintedType}.` : ""}` },
  ];
  let model = env.openaiModel;
  if (text) {
    parts.push({ type: "text", text: `Document text (from the PDF text layer):\n"""\n${text.slice(0, 24_000)}\n"""` });
  } else if (input.mime.startsWith("image/")) {
    model = env.openaiVisionModel;
    parts.push({ type: "image_url", image_url: { url: `data:${input.mime};base64,${input.buf.toString("base64")}`, detail: "high" } });
  } else {
    model = env.openaiVisionModel;
    parts.push({ type: "file", file: { filename: input.fileName, file_data: `data:application/pdf;base64,${input.buf.toString("base64")}` } });
  }
  const { data, model: used } = await structuredCompletion({
    model,
    system: SYSTEM_PROMPT,
    user: parts,
    schemaName: "invoice_extraction",
    jsonSchema: invoiceExtractionJsonSchema as unknown as Record<string, unknown>,
    zod: invoiceExtractionSchema,
  });
  return { extraction: data, model: used };
}

/** When both the AI and the rule parser read a value, disagreement lowers confidence. */
function crossCheck(ai: InvoiceExtraction, rules: InvoiceExtraction, notes: string[]) {
  for (const key of ["subtotal", "grand_total", "cgst", "sgst", "igst"] as const) {
    const a = ai[key].value;
    const r = rules[key].value;
    if (a !== null && r !== null && toPaise(a) !== toPaise(r)) {
      ai[key].confidence = Math.min(ai[key].confidence, 0.6);
      notes.push(`AI and rule-based parser disagree on ${key.replace("_", " ")} (${a} vs ${r}).`);
    }
  }
  if (ai.invoice_number.value && rules.invoice_number.value && ai.invoice_number.value !== rules.invoice_number.value) {
    ai.invoice_number.confidence = Math.min(ai.invoice_number.confidence, 0.6);
    notes.push("AI and rule-based parser read different invoice numbers.");
  }
}

export async function runDocumentAgent(input: DocumentAgentInput): Promise<DocumentAgentResult> {
  const notes: string[] = [];
  const isSheet = input.mime === "text/csv" || input.mime.includes("spreadsheet") || input.mime === "application/vnd.ms-excel";

  if (isSheet) {
    const grid = await parseTabular(input.buf, input.mime);
    if (looksLikeBankStatement(grid) || input.hintedType === "bank_statement") {
      const parse = parseBankStatementGrid(grid);
      return { kind: "bank_statement", parse, method: "parser", notes: parse.warnings };
    }
    return { kind: "other", method: "parser", notes: ["Spreadsheet does not look like a bank statement. Stored for reference."] };
  }

  let text: string | null = null;
  if (input.mime === "application/pdf") {
    try {
      const pdf = await extractPdfText(input.buf);
      if (!looksScanned(pdf.text, pdf.pages)) text = pdf.text;
      else notes.push("PDF has no text layer (scanned). OCR is required.");
    } catch (err) {
      notes.push(`Could not read PDF text: ${(err as Error).message}`);
    }
  }

  const heuristic = text ? extractInvoiceHeuristically(text, { businessName: input.business.name, businessGstin: input.business.gstin }) : null;
  if (heuristic && input.hintedType && input.hintedType !== "auto" && input.hintedType !== "bank_statement") {
    heuristic.doc_type = { value: input.hintedType as InvoiceExtraction["doc_type"]["value"], confidence: 0.9 };
  }

  if (isOpenAIConfigured()) {
    try {
      const { extraction, model } = await aiExtract(input, text);
      deriveTaxTotal(extraction, notes);
      if (heuristic) crossCheck(extraction, heuristic, notes);
      const validation = validateExtraction(extraction, { today: input.today, businessGstin: input.business.gstin, businessName: input.business.name });
      return { kind: "invoice", extraction: validation.extraction, validation, method: "openai", model, rawTextExcerpt: text?.slice(0, 4000) ?? null, notes: [...notes, ...extraction.notes] };
    } catch (err) {
      notes.push(`AI extraction failed (${(err as Error).message}); fell back to rule-based parsing.`);
    }
  }

  if (heuristic) {
    const validation = validateExtraction(heuristic, { today: input.today, businessGstin: input.business.gstin, businessName: input.business.name });
    return { kind: "invoice", extraction: validation.extraction, validation, method: "heuristic", model: null, rawTextExcerpt: text?.slice(0, 4000) ?? null, notes: [...notes, ...heuristic.notes] };
  }

  // Image or scanned PDF with no OCR provider: create an empty extraction for manual entry.
  const empty = emptyExtraction((input.hintedType as InvoiceExtraction["doc_type"]["value"]) ?? "purchase_invoice");
  if (!isOpenAIConfigured()) notes.push("OCR for images/scanned PDFs needs OPENAI_API_KEY. Enter the details manually from the preview.");
  const validation = validateExtraction(empty, { today: input.today, businessGstin: input.business.gstin, businessName: input.business.name });
  return { kind: "invoice", extraction: validation.extraction, validation, method: "manual", model: null, rawTextExcerpt: null, notes };
}
