import { z } from "zod";

/**
 * The structured output contract of the Document Agent. Every field carries its own
 * confidence (0–1). A null value means "not found in the document" — the agent must never
 * invent a value, and a missing required field forces human review.
 */
export const DOC_TYPES = ["purchase_invoice", "sales_invoice", "receipt", "credit_note", "debit_note", "bank_statement", "other"] as const;
export const PAYMENT_STATUSES = ["paid", "unpaid", "partially_paid", "unknown"] as const;

const conf = z.number().min(0).max(1);
const strField = z.object({ value: z.string().nullable(), confidence: conf });
const numField = z.object({ value: z.number().nullable(), confidence: conf });

export const lineItemSchema = z.object({
  description: z.string(),
  hsn_sac: z.string().nullable(),
  quantity: z.number().nullable(),
  rate: z.number().nullable(),
  amount: z.number().nullable(),
  tax_rate: z.number().nullable(),
});

export const invoiceExtractionSchema = z.object({
  doc_type: z.object({ value: z.enum(DOC_TYPES), confidence: conf }),
  seller_name: strField,
  seller_gstin: strField,
  buyer_name: strField,
  buyer_gstin: strField,
  invoice_number: strField,
  invoice_date: strField,
  due_date: strField,
  place_of_supply: strField,
  subtotal: numField,
  cgst: numField,
  sgst: numField,
  igst: numField,
  total_tax: numField,
  grand_total: numField,
  payment_status: z.object({ value: z.enum(PAYMENT_STATUSES), confidence: conf }),
  line_items: z.array(lineItemSchema),
  notes: z.array(z.string()),
});

export type InvoiceExtraction = z.infer<typeof invoiceExtractionSchema>;
export type FieldKey = Exclude<keyof InvoiceExtraction, "line_items" | "notes">;

export const FIELD_LABELS: Record<FieldKey, string> = {
  doc_type: "Document type",
  seller_name: "Vendor / seller name",
  seller_gstin: "Vendor / seller GSTIN",
  buyer_name: "Customer / buyer name",
  buyer_gstin: "Customer / buyer GSTIN",
  invoice_number: "Invoice number",
  invoice_date: "Invoice date",
  due_date: "Due date",
  place_of_supply: "Place of supply",
  subtotal: "Subtotal (taxable value)",
  cgst: "CGST",
  sgst: "SGST",
  igst: "IGST",
  total_tax: "Total GST",
  grand_total: "Grand total",
  payment_status: "Payment status",
};

export const MONEY_FIELDS: FieldKey[] = ["subtotal", "cgst", "sgst", "igst", "total_tax", "grand_total"];

/** Fields that must be present and confident before a document can be approved. */
export const REQUIRED_FIELDS: FieldKey[] = ["invoice_number", "invoice_date", "subtotal", "grand_total"];

export const REVIEW_THRESHOLD = 0.8;

/** JSON Schema for OpenAI Structured Outputs (strict mode: all keys required, no extras). */
function fieldJson(type: "string" | "number") {
  return {
    type: "object",
    additionalProperties: false,
    required: ["value", "confidence"],
    properties: { value: { type: [type, "null"] }, confidence: { type: "number" } },
  };
}

export const invoiceExtractionJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "doc_type", "seller_name", "seller_gstin", "buyer_name", "buyer_gstin", "invoice_number", "invoice_date",
    "due_date", "place_of_supply", "subtotal", "cgst", "sgst", "igst", "total_tax", "grand_total",
    "payment_status", "line_items", "notes",
  ],
  properties: {
    doc_type: {
      type: "object",
      additionalProperties: false,
      required: ["value", "confidence"],
      properties: { value: { type: "string", enum: [...DOC_TYPES] }, confidence: { type: "number" } },
    },
    seller_name: fieldJson("string"),
    seller_gstin: fieldJson("string"),
    buyer_name: fieldJson("string"),
    buyer_gstin: fieldJson("string"),
    invoice_number: fieldJson("string"),
    invoice_date: fieldJson("string"),
    due_date: fieldJson("string"),
    place_of_supply: fieldJson("string"),
    subtotal: fieldJson("number"),
    cgst: fieldJson("number"),
    sgst: fieldJson("number"),
    igst: fieldJson("number"),
    total_tax: fieldJson("number"),
    grand_total: fieldJson("number"),
    payment_status: {
      type: "object",
      additionalProperties: false,
      required: ["value", "confidence"],
      properties: { value: { type: "string", enum: [...PAYMENT_STATUSES] }, confidence: { type: "number" } },
    },
    line_items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["description", "hsn_sac", "quantity", "rate", "amount", "tax_rate"],
        properties: {
          description: { type: "string" },
          hsn_sac: { type: ["string", "null"] },
          quantity: { type: ["number", "null"] },
          rate: { type: ["number", "null"] },
          amount: { type: ["number", "null"] },
          tax_rate: { type: ["number", "null"] },
        },
      },
    },
    notes: { type: "array", items: { type: "string" } },
  },
} as const;

export function emptyExtraction(docType: (typeof DOC_TYPES)[number] = "other"): InvoiceExtraction {
  const s = { value: null, confidence: 0 };
  return {
    doc_type: { value: docType, confidence: 0.5 },
    seller_name: s,
    seller_gstin: s,
    buyer_name: s,
    buyer_gstin: s,
    invoice_number: s,
    invoice_date: s,
    due_date: s,
    place_of_supply: s,
    subtotal: s,
    cgst: s,
    sgst: s,
    igst: s,
    total_tax: s,
    grand_total: s,
    payment_status: { value: "unknown", confidence: 0 },
    line_items: [],
    notes: [],
  };
}
