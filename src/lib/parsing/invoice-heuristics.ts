/**
 * Rule-based invoice field extraction from a PDF text layer. This is the Document Agent's
 * fallback when no AI provider is configured (and a cross-check when one is). It only
 * reads values next to recognised labels; anything it cannot find stays null with
 * confidence 0, which routes the document to human review.
 */
import { emptyExtraction, type InvoiceExtraction } from "@/lib/agents/extraction-schema";
import { parseFlexibleDate } from "@/lib/dates";
import { parseMoney } from "@/lib/money";
import { GSTIN_PATTERN, GST_STATES, validateGstin } from "@/lib/gst";

const MONEY_RE = /(?:₹|rs\.?|inr)?\s*\(?-?\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?\)?|(?:₹|rs\.?|inr)?\s*-?\d+\.\d{1,2}|(?:₹|rs\.?|inr)\s*-?\d+/gi;

function moneyOnLine(line: string): number | null {
  // Ignore percentages like "9%" or "@ 9.00 %".
  const cleaned = line.replace(/\d+(\.\d+)?\s*%/g, " ");
  const matches = cleaned.match(MONEY_RE);
  if (!matches?.length) return null;
  return parseMoney(matches[matches.length - 1]);
}

function findLabelled(lines: string[], labels: RegExp, opts: { lookAhead?: boolean } = {}): { line: string; idx: number; rest: string } | null {
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(labels);
    if (m) {
      const rest = lines[i].slice((m.index ?? 0) + m[0].length).replace(/^[\s:#.\-–]+/, "").trim();
      if (rest || !opts.lookAhead) return { line: lines[i], idx: i, rest };
      if (opts.lookAhead && lines[i + 1]) return { line: lines[i + 1], idx: i + 1, rest: lines[i + 1].trim() };
    }
  }
  return null;
}

function amountFor(lines: string[], labels: RegExp, exclude?: RegExp): number | null {
  // Use the LAST matching line (summary sections sit at the bottom of invoices).
  for (let i = lines.length - 1; i >= 0; i--) {
    if (labels.test(lines[i]) && !(exclude && exclude.test(lines[i]))) {
      const v = moneyOnLine(lines[i]);
      if (v !== null) return v;
    }
  }
  return null;
}

const HEADER_WORDS = /^(tax invoice|invoice|bill of supply|original for recipient|duplicate|triplicate|credit note|debit note|receipt|payment receipt|cash memo|page \d+)/i;

export interface HeuristicContext {
  businessName?: string | null;
  businessGstin?: string | null;
}

export function extractInvoiceHeuristically(text: string, ctx: HeuristicContext = {}): InvoiceExtraction {
  const ex = emptyExtraction("purchase_invoice");
  const lines = text
    .split(/\r?\n|\f/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const lower = text.toLowerCase();

  // ----- document type -----
  let kind: "invoice" | "credit_note" | "debit_note" | "receipt" = "invoice";
  if (/credit\s+note/.test(lower)) kind = "credit_note";
  else if (/debit\s+note/.test(lower)) kind = "debit_note";
  else if (/\b(payment\s+receipt|cash\s+memo|receipt)\b/.test(lower) && !/tax\s+invoice/.test(lower)) kind = "receipt";

  // ----- GSTINs and parties -----
  const gstins: { gstin: string; idx: number }[] = [];
  lines.forEach((l, idx) => {
    for (const g of l.toUpperCase().match(GSTIN_PATTERN) ?? []) gstins.push({ gstin: g, idx });
  });
  const buyerCue = /(bill(ed)?\s*to|buyer|customer|recipient|ship(ped)?\s*to|sold\s*to|consignee)/i;
  const isBuyerContext = (idx: number) => {
    for (let j = idx; j >= Math.max(0, idx - 4); j--) {
      if (buyerCue.test(lines[j])) return true;
      if (/(seller|supplier|from|sold by|vendor)\b/i.test(lines[j])) return false;
    }
    return false;
  };
  // Never fall back to "the only GSTIN on the page" for the seller: when the seller has no
  // GSTIN, that GSTIN is usually the buyer's (under "Bill to"), and guessing would flip a
  // purchase into a sale.
  const sellerG = gstins.find((g) => !isBuyerContext(g.idx));
  const buyerG = gstins.find((g) => g !== sellerG && isBuyerContext(g.idx)) ?? (sellerG ? gstins.find((g) => g.gstin !== sellerG.gstin) : undefined);
  if (sellerG) ex.seller_gstin = { value: sellerG.gstin, confidence: validateGstin(sellerG.gstin).valid ? 0.9 : 0.5 };
  if (buyerG) ex.buyer_gstin = { value: buyerG.gstin, confidence: validateGstin(buyerG.gstin).valid ? 0.85 : 0.5 };

  // Seller name: first meaningful line at the top (document titles stripped).
  const TITLE_WORDS = /\b(tax\s+invoice|bill\s+of\s+supply|credit\s+note|debit\s+note|payment\s+receipt|cash\s+memo|original\s+for\s+recipient|invoice|receipt)\b/gi;
  const hasGstin = (l: string) => new RegExp(GSTIN_PATTERN.source).test(l.toUpperCase());
  const topIdx = lines
    .slice(0, 8)
    .findIndex((l) => !HEADER_WORDS.test(l) && !hasGstin(l) && /[a-z]{3,}/i.test(l.replace(TITLE_WORDS, "")) && !/:/.test(l));
  if (topIdx >= 0) {
    const name = lines[topIdx].replace(TITLE_WORDS, "").replace(/^(from|seller|supplier)\s*[:\-]\s*/i, "").replace(/\s{2,}/g, " ").trim();
    // Higher confidence when the seller GSTIN appears just below the name.
    const nearGstin = sellerG && sellerG.idx > topIdx && sellerG.idx - topIdx <= 3;
    ex.seller_name = { value: name, confidence: nearGstin ? 0.85 : 0.7 };
  }
  const billTo = lines.findIndex((l) => buyerCue.test(l));
  if (billTo >= 0) {
    const sameLine = lines[billTo].replace(buyerCue, "").replace(/^[\s:.\-]+/, "").trim();
    const candidate = sameLine && /[a-z]{3,}/i.test(sameLine) ? sameLine : lines[billTo + 1];
    if (candidate && !hasGstin(candidate)) {
      const nearGstin = buyerG && buyerG.idx > billTo && buyerG.idx - billTo <= 4;
      ex.buyer_name = { value: candidate, confidence: nearGstin ? 0.85 : 0.7 };
    }
  }

  // ----- invoice number & dates -----
  const numLabel = /(invoice|inv|bill|credit\s*note|debit\s*note|receipt|document|voucher)\s*(no\.?|number|num|#)/i;
  const num = findLabelled(lines, numLabel, { lookAhead: true });
  if (num) {
    const token = num.rest.match(/[A-Z0-9][A-Z0-9\-/_.]{1,40}/i)?.[0];
    if (token && /\d/.test(token)) ex.invoice_number = { value: token.replace(/[.,]$/, ""), confidence: 0.85 };
  }
  const dateLabel = /(invoice\s*date|date\s*of\s*(invoice|issue)|bill\s*date|dated|receipt\s*date|note\s*date|^date)/i;
  const d = findLabelled(lines, dateLabel, { lookAhead: true });
  if (d) {
    const dateStr = d.rest.match(/\d{1,2}[\s\-/.][A-Za-z]{3,9}[\s\-/.,]*\d{2,4}|\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}|\d{4}-\d{2}-\d{2}/)?.[0];
    const parsed = parseFlexibleDate(dateStr);
    if (parsed) ex.invoice_date = { value: parsed, confidence: 0.85 };
  }
  const due = findLabelled(lines, /(due\s*date|payment\s*due|pay\s*by)/i, { lookAhead: true });
  if (due) {
    const dateStr = due.rest.match(/\d{1,2}[\s\-/.][A-Za-z]{3,9}[\s\-/.,]*\d{2,4}|\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}|\d{4}-\d{2}-\d{2}/)?.[0];
    const parsed = parseFlexibleDate(dateStr);
    if (parsed) ex.due_date = { value: parsed, confidence: 0.8 };
  }
  const pos = findLabelled(lines, /place\s*of\s*supply/i, { lookAhead: true });
  if (pos) {
    const state = Object.values(GST_STATES).find((s) => pos.rest.toLowerCase().includes(s.toLowerCase()));
    if (state) ex.place_of_supply = { value: state, confidence: 0.85 };
  }

  // ----- amounts -----
  const subtotal = amountFor(lines, /(sub\s*-?\s*total|taxable\s*(value|amount)|total\s*taxable|amount\s*before\s*tax|net\s*amount)/i);
  const cgst = amountFor(lines, /\bcgst\b/i, /sgst|igst/i);
  const sgst = amountFor(lines, /\b(sgst|utgst)\b/i, /cgst|igst/i);
  const igst = amountFor(lines, /\bigst\b/i, /cgst|sgst/i);
  const totalTax = amountFor(lines, /(total\s*(tax|gst)|tax\s*amount|gst\s*amount)/i);
  const grand = amountFor(
    lines,
    /(grand\s*total|total\s*amount|invoice\s*(total|value)|amount\s*payable|net\s*payable|total\s*payable|total\s*\(?(inr|₹|rs)|^total\b)/i,
    /sub\s*-?\s*total|taxable|total\s*tax|total\s*gst/i,
  );
  if (subtotal !== null) ex.subtotal = { value: subtotal, confidence: 0.85 };
  if (cgst !== null) ex.cgst = { value: cgst, confidence: 0.85 };
  if (sgst !== null) ex.sgst = { value: sgst, confidence: 0.85 };
  if (igst !== null) ex.igst = { value: igst, confidence: 0.85 };
  if (grand !== null) ex.grand_total = { value: grand, confidence: 0.85 };
  const anyTax = cgst !== null || sgst !== null || igst !== null;
  if (anyTax) {
    const t = Math.round(((cgst ?? 0) + (sgst ?? 0) + (igst ?? 0)) * 100) / 100;
    ex.total_tax = { value: t, confidence: totalTax === null || Math.abs(totalTax - t) < 0.01 ? 0.9 : 0.5 };
    // Absent tax heads on an invoice that has other tax heads are genuinely zero.
    if (cgst === null) ex.cgst = { value: 0, confidence: igst !== null ? 0.8 : 0.4 };
    if (sgst === null) ex.sgst = { value: 0, confidence: igst !== null ? 0.8 : 0.4 };
    if (igst === null) ex.igst = { value: 0, confidence: cgst !== null && sgst !== null ? 0.8 : 0.4 };
  } else if (totalTax !== null) {
    ex.total_tax = { value: totalTax, confidence: 0.6 };
  }

  // ----- line items (best effort) -----
  const headerIdx = lines.findIndex((l) => /description|particulars|item/i.test(l) && /(amount|total|rate|qty)/i.test(l));
  const endIdx = lines.findIndex((l, i) => i > headerIdx && /(sub\s*-?\s*total|taxable\s*value|total\s*taxable)/i.test(l));
  if (headerIdx >= 0) {
    for (let i = headerIdx + 1; i < (endIdx > 0 ? endIdx : Math.min(lines.length, headerIdx + 30)); i++) {
      const l = lines[i];
      const nums = l.replace(/\d+(\.\d+)?\s*%/g, " ").match(/\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d+(?:\.\d+)?/g);
      if (!nums || nums.length < 2) continue;
      const hsn = l.match(/\b\d{4,8}\b/)?.[0] ?? null;
      const desc = l.replace(/^\d+[.)]?\s+/, "").split(/\s{1,}\d/)[0].trim();
      if (!/[a-z]{3,}/i.test(desc)) continue;
      const values = nums.map((n) => parseMoney(n)).filter((n): n is number => n !== null && String(n) !== hsn);
      const amount = values[values.length - 1] ?? null;
      const rate = values.length >= 2 ? values[values.length - 2] : null;
      const qty = values.length >= 3 ? values[values.length - 3] : null;
      ex.line_items.push({ description: desc, hsn_sac: hsn, quantity: qty, rate, amount, tax_rate: null });
    }
  }

  // ----- payment status -----
  if (/\b(paid|payment received|amount paid)\b/i.test(text) && !/\b(unpaid|balance due|amount due)\b/i.test(text)) {
    ex.payment_status = { value: "paid", confidence: 0.6 };
  } else if (/\b(balance due|amount due|unpaid|payment due)\b/i.test(text)) {
    ex.payment_status = { value: "unpaid", confidence: 0.6 };
  }

  // ----- direction: who is the business? -----
  const myGstin = ctx.businessGstin?.toUpperCase();
  const myName = ctx.businessName?.toLowerCase().replace(/[^a-z0-9]/g, "");
  const sellerIsMe =
    (myGstin && ex.seller_gstin.value === myGstin) ||
    (!!myName && !!ex.seller_name.value && ex.seller_name.value.toLowerCase().replace(/[^a-z0-9]/g, "").includes(myName));
  const buyerIsMe =
    (myGstin && ex.buyer_gstin.value === myGstin) ||
    (!!myName && !!ex.buyer_name.value && ex.buyer_name.value.toLowerCase().replace(/[^a-z0-9]/g, "").includes(myName));
  const directionKnown = sellerIsMe || buyerIsMe;
  const docType =
    kind === "credit_note" ? "credit_note" : kind === "debit_note" ? "debit_note" : kind === "receipt" ? "receipt" : sellerIsMe ? "sales_invoice" : "purchase_invoice";
  ex.doc_type = { value: docType, confidence: kind !== "invoice" ? 0.8 : directionKnown ? 0.9 : 0.6 };
  if (!directionKnown && kind === "invoice") {
    ex.notes.push("Could not tell whether this is a sales or purchase invoice — assumed purchase. Please confirm.");
  }
  ex.notes.push("Extracted with rule-based parser (AI extraction not configured). Please verify every field.");
  return ex;
}
