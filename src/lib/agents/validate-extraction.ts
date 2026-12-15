/**
 * Deterministic validation applied to EVERY extraction (AI or rule-based). It never fills
 * in missing values; it lowers confidence and adds warnings so a human reviews the field.
 */
import { isISODate, diffDays } from "@/lib/dates";
import { toPaise } from "@/lib/money";
import { validateGstin, stateFromGstin } from "@/lib/gst";
import { REQUIRED_FIELDS, REVIEW_THRESHOLD, type FieldKey, type InvoiceExtraction } from "./extraction-schema";

export interface ValidationOutcome {
  extraction: InvoiceExtraction;
  warnings: string[];
  flaggedFields: FieldKey[];
  overallConfidence: number;
  blocking: string[];
}

function lower(ex: InvoiceExtraction, key: FieldKey, max: number) {
  const f = ex[key] as { confidence: number };
  f.confidence = Math.min(f.confidence, max);
}

export function validateExtraction(input: InvoiceExtraction, opts: { today: string; businessGstin?: string | null; businessName?: string | null }): ValidationOutcome {
  const ex: InvoiceExtraction = structuredClone(input);
  const warnings: string[] = [];
  const blocking: string[] = [];

  // Clamp confidences to [0,1] and null-out empty strings.
  for (const key of Object.keys(ex) as (keyof InvoiceExtraction)[]) {
    const f = ex[key] as unknown;
    if (f && typeof f === "object" && "confidence" in (f as object)) {
      const field = f as { value: unknown; confidence: number };
      field.confidence = Math.max(0, Math.min(1, Number(field.confidence) || 0));
      if (typeof field.value === "string" && !field.value.trim()) field.value = null;
      if (field.value === null && key !== "doc_type" && key !== "payment_status") field.confidence = 0;
    }
  }

  for (const key of ["invoice_date", "due_date"] as const) {
    const v = ex[key].value;
    if (v && !isISODate(v)) {
      warnings.push(`${key === "invoice_date" ? "Invoice" : "Due"} date "${v}" is not a valid date.`);
      ex[key] = { value: null, confidence: 0 };
    }
  }
  if (ex.invoice_date.value && diffDays(ex.invoice_date.value, opts.today) > 0) {
    warnings.push("Invoice date is in the future.");
    lower(ex, "invoice_date", 0.4);
  }
  if (ex.invoice_date.value && ex.due_date.value && ex.due_date.value < ex.invoice_date.value) {
    warnings.push("Due date is before the invoice date.");
    lower(ex, "due_date", 0.4);
  }

  for (const key of ["seller_gstin", "buyer_gstin"] as const) {
    const v = ex[key].value;
    if (v) {
      ex[key].value = v.toUpperCase().replace(/\s/g, "");
      const r = validateGstin(ex[key].value);
      if (!r.valid) {
        warnings.push(`${key === "seller_gstin" ? "Seller" : "Buyer"} GSTIN ${ex[key].value} looks invalid: ${r.reason}.`);
        lower(ex, key, 0.4);
      }
    }
  }

  const sub = ex.subtotal.value;
  const cg = ex.cgst.value ?? 0;
  const sg = ex.sgst.value ?? 0;
  const ig = ex.igst.value ?? 0;
  const total = ex.grand_total.value;
  if ([sub, total, ex.cgst.value, ex.sgst.value, ex.igst.value].some((n) => n !== null && n < 0)) {
    warnings.push("Negative amounts found — credit notes should still show positive amounts.");
  }
  if (toPaise(cg) !== toPaise(sg)) {
    warnings.push("CGST and SGST are not equal; intra-state invoices normally split tax equally.");
    lower(ex, "cgst", 0.5);
    lower(ex, "sgst", 0.5);
  }
  if (ig > 0 && (cg > 0 || sg > 0)) {
    blocking.push("Invoice shows both IGST and CGST/SGST.");
    lower(ex, "igst", 0.3);
  }
  const taxSum = toPaise(cg) + toPaise(sg) + toPaise(ig);
  if (ex.total_tax.value !== null && toPaise(ex.total_tax.value) !== taxSum) {
    warnings.push("Total GST does not equal CGST + SGST + IGST.");
    lower(ex, "total_tax", 0.5);
  }
  if (sub !== null && total !== null) {
    const diff = Math.abs(toPaise(total) - (toPaise(sub) + taxSum));
    if (diff > 100) {
      blocking.push(`Subtotal + GST (${((toPaise(sub) + taxSum) / 100).toFixed(2)}) does not match grand total (${total.toFixed(2)}).`);
      lower(ex, "subtotal", 0.5);
      lower(ex, "grand_total", 0.5);
    } else if (diff > 0) {
      warnings.push(`Rounding difference of ₹${(diff / 100).toFixed(2)} between line totals and grand total.`);
    }
  }
  // Inter- vs intra-state sanity check from GSTIN state codes.
  const sState = stateFromGstin(ex.seller_gstin.value);
  const bState = stateFromGstin(ex.buyer_gstin.value);
  if (sState && bState) {
    if (sState === bState && ig > 0) warnings.push(`Seller and buyer are both in ${sState} but IGST was charged.`);
    if (sState !== bState && (cg > 0 || sg > 0)) warnings.push(`Seller (${sState}) and buyer (${bState}) are in different states but CGST/SGST was charged.`);
  }
  if (opts.businessGstin && ex.seller_gstin.value !== opts.businessGstin && ex.buyer_gstin.value !== opts.businessGstin) {
    if (ex.seller_gstin.value && ex.buyer_gstin.value) warnings.push("Neither GSTIN on the document matches your business GSTIN.");
  }
  // Consistency check: a GSTIN that matches the business while the name clearly does not.
  if (opts.businessGstin && opts.businessName) {
    const norm = (x: string | null) => (x ?? "").toLowerCase().replace(/\b(pvt|private|ltd|limited|llp)\b|[^a-z0-9]/g, "");
    const me = norm(opts.businessName);
    for (const [g, n] of [["seller_gstin", "seller_name"], ["buyer_gstin", "buyer_name"]] as const) {
      const name = norm(ex[n].value);
      if (ex[g].value === opts.businessGstin && name && me && !name.includes(me) && !me.includes(name)) {
        warnings.push(`${g === "seller_gstin" ? "Seller" : "Buyer"} GSTIN is your business's GSTIN, but the name "${ex[n].value}" is not your business — check who issued this document.`);
        lower(ex, g, 0.4);
        lower(ex, "doc_type", 0.5);
      }
    }
  }
  // Input tax credit needs the supplier's GSTIN (and a GST-registered buyer).
  const isPurchaseSide = ["purchase_invoice", "receipt", "debit_note"].includes(ex.doc_type.value) || (ex.doc_type.value === "credit_note" && ex.seller_gstin.value !== opts.businessGstin);
  if (isPurchaseSide && taxSum > 0) {
    if (!ex.seller_gstin.value) warnings.push("GST is charged but the supplier's GSTIN is missing, so input tax credit cannot be claimed — the GST will be booked as part of the cost.");
    else if (opts.businessGstin === null || opts.businessGstin === "") warnings.push("Your business has no GSTIN on file, so input tax credit cannot be claimed — the GST will be booked as part of the cost.");
  }
  const lineSum = ex.line_items.reduce((s, li) => s + toPaise(li.amount ?? 0), 0);
  if (ex.line_items.length && sub !== null && lineSum !== toPaise(sub)) {
    warnings.push("Line item amounts do not add up to the subtotal — line items may be incomplete.");
  }

  const counterparty: FieldKey =
    ex.doc_type.value === "sales_invoice" || (ex.doc_type.value === "credit_note" && opts.businessGstin && ex.seller_gstin.value === opts.businessGstin)
      ? "buyer_name"
      : "seller_name";
  const required: FieldKey[] = [...REQUIRED_FIELDS, counterparty];
  for (const key of required) {
    const f = ex[key] as { value: unknown };
    if (f.value === null || f.value === undefined) blocking.push(`Missing ${key.replace(/_/g, " ")}.`);
  }
  const flaggedFields = (Object.keys(ex) as (keyof InvoiceExtraction)[]).filter((k) => {
    const f = ex[k] as unknown;
    if (!f || typeof f !== "object" || !("confidence" in (f as object))) return false;
    const field = f as { value: unknown; confidence: number };
    const isRequired = required.includes(k as FieldKey);
    return (field.value !== null || isRequired) && field.confidence < REVIEW_THRESHOLD;
  }) as FieldKey[];
  const overallConfidence = Math.min(...required.map((k) => (ex[k] as { confidence: number }).confidence), ex.doc_type.confidence);
  return { extraction: ex, warnings, flaggedFields, overallConfidence: Math.round(overallConfidence * 100) / 100, blocking };
}
