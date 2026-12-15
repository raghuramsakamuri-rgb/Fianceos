/**
 * Minimal text-only PDF writer (A4, Helvetica). Used to generate SYNTHETIC sample invoices
 * for the demo company so the real extraction pipeline can be exercised end-to-end.
 */
export interface PdfText {
  x: number;
  y: number;
  text: string;
  size?: number;
  bold?: boolean;
}

function esc(s: string) {
  // WinAnsi has no rupee sign; samples use "Rs." instead.
  return s.replace(/₹/g, "Rs.").replace(/[^\x20-\x7e]/g, "?").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

export function buildPdf(items: PdfText[], lines: { x1: number; y1: number; x2: number; y2: number }[] = []): Buffer {
  const ops: string[] = [];
  for (const l of lines) ops.push(`0.75 G 0.5 w ${l.x1} ${l.y1} m ${l.x2} ${l.y2} l S`);
  for (const t of items) {
    ops.push(`BT /${t.bold ? "F2" : "F1"} ${t.size ?? 10} Tf ${t.x} ${t.y} Td (${esc(t.text)}) Tj ET`);
  }
  const content = ops.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

export interface SampleInvoice {
  title?: string;
  seller: { name: string; address: string; gstin: string | null };
  buyer: { name: string; address: string; gstin: string | null };
  number: string;
  date: string; // display format, e.g. 05/12/2026
  dueDate?: string;
  placeOfSupply: string;
  items: { description: string; hsn: string; qty: number; rate: number }[];
  taxMode: "intra" | "inter";
  taxRate: number;
  footer?: string;
}

const fmt = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Render a GST tax invoice laid out like common Indian invoice templates. */
export function renderInvoicePdf(inv: SampleInvoice): { pdf: Buffer; subtotal: number; tax: number; total: number } {
  const t: PdfText[] = [];
  const rules: { x1: number; y1: number; x2: number; y2: number }[] = [];
  let y = 800;
  t.push({ x: 40, y, text: inv.seller.name, size: 15, bold: true });
  t.push({ x: 430, y, text: inv.title ?? "TAX INVOICE", size: 13, bold: true });
  y -= 16;
  t.push({ x: 40, y, text: inv.seller.address, size: 9 });
  y -= 13;
  if (inv.seller.gstin) t.push({ x: 40, y, text: `GSTIN: ${inv.seller.gstin}`, size: 9 });
  y -= 28;
  t.push({ x: 40, y, text: `Invoice No: ${inv.number}`, size: 10 });
  t.push({ x: 330, y, text: `Invoice Date: ${inv.date}`, size: 10 });
  y -= 14;
  if (inv.dueDate) t.push({ x: 330, y, text: `Due Date: ${inv.dueDate}`, size: 10 });
  t.push({ x: 40, y, text: `Place of Supply: ${inv.placeOfSupply}`, size: 10 });
  y -= 26;
  t.push({ x: 40, y, text: "Bill To:", size: 10, bold: true });
  y -= 14;
  t.push({ x: 40, y, text: inv.buyer.name, size: 10 });
  y -= 13;
  t.push({ x: 40, y, text: inv.buyer.address, size: 9 });
  y -= 13;
  if (inv.buyer.gstin) t.push({ x: 40, y, text: `GSTIN: ${inv.buyer.gstin}`, size: 9 });
  y -= 26;
  rules.push({ x1: 40, y1: y + 12, x2: 555, y2: y + 12 });
  t.push({ x: 40, y, text: "Description", size: 9, bold: true });
  t.push({ x: 300, y, text: "HSN/SAC", size: 9, bold: true });
  t.push({ x: 370, y, text: "Qty", size: 9, bold: true });
  t.push({ x: 420, y, text: "Rate", size: 9, bold: true });
  t.push({ x: 500, y, text: "Amount", size: 9, bold: true });
  y -= 6;
  rules.push({ x1: 40, y1: y, x2: 555, y2: y });
  let subtotal = 0;
  for (const it of inv.items) {
    y -= 16;
    const amt = Math.round(it.qty * it.rate * 100) / 100;
    subtotal += amt;
    t.push({ x: 40, y, text: it.description, size: 9 });
    t.push({ x: 300, y, text: it.hsn, size: 9 });
    t.push({ x: 370, y, text: String(it.qty), size: 9 });
    t.push({ x: 420, y, text: fmt(it.rate), size: 9 });
    t.push({ x: 500, y, text: fmt(amt), size: 9 });
  }
  subtotal = Math.round(subtotal * 100) / 100;
  y -= 10;
  rules.push({ x1: 40, y1: y, x2: 555, y2: y });
  const tax = Math.round(subtotal * inv.taxRate) / 100;
  const half = Math.round((tax / 2) * 100) / 100;
  const total = Math.round((subtotal + (inv.taxMode === "intra" ? half * 2 : tax)) * 100) / 100;
  const row = (label: string, value: string, bold = false) => {
    y -= 16;
    t.push({ x: 330, y, text: label, size: 10, bold });
    t.push({ x: 480, y, text: value, size: 10, bold });
  };
  row("Sub Total", fmt(subtotal));
  if (inv.taxMode === "intra") {
    row(`CGST @ ${inv.taxRate / 2}%`, fmt(half));
    row(`SGST @ ${inv.taxRate / 2}%`, fmt(half));
  } else {
    row(`IGST @ ${inv.taxRate}%`, fmt(tax));
  }
  row("Grand Total (Rs.)", fmt(total), true);
  y -= 40;
  t.push({ x: 40, y, text: inv.footer ?? "Payment terms: 30 days. Balance Due as per invoice.", size: 8 });
  y -= 12;
  t.push({ x: 40, y, text: "SYNTHETIC SAMPLE DOCUMENT generated by FinanceOS demo mode - not a real invoice.", size: 8 });
  return { pdf: buildPdf(t, rules), subtotal, tax: inv.taxMode === "intra" ? half * 2 : tax, total };
}
