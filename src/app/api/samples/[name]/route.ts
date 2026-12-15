import { NextResponse, type NextRequest } from "next/server";
import { randomInt } from "node:crypto";
import { getBusinessContext } from "@/lib/auth/context";
import { renderInvoicePdf } from "@/lib/pdf-writer";
import { makeGstin } from "@/lib/gst";
import { addDays, todayISO } from "@/lib/dates";
import { fromPaise, toPaise } from "@/lib/money";
import { listBankAccounts } from "@/lib/services/bank";

/**
 * SYNTHETIC sample files for trying the upload flow. Nothing here is real data.
 * The bank statement is generated from the signed-in business's own unreconciled ledger
 * movements so that importing it demonstrates the matching engine end to end.
 */
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export async function GET(_req: NextRequest, { params }: RouteContext<"/api/samples/[name]">) {
  const { name } = await params;
  const ctx = await getBusinessContext();
  const today = ctx?.today ?? todayISO();

  if (name === "invoice.pdf") {
    const n = randomInt(1000, 9999);
    const { pdf } = renderInvoicePdf({
      seller: { name: "Kaveri Office Supplies Pvt Ltd", address: "Synthetic address, Rajajinagar, Bengaluru 560010", gstin: makeGstin("29", "AAICK7788L") },
      buyer: { name: ctx?.business.name ?? "Your Business Pvt Ltd", address: ctx?.business.address ?? "Bengaluru", gstin: ctx?.business.gstin ?? null },
      number: `KOS/26-27/${n}`,
      date: dmy(addDays(today, -2)),
      dueDate: dmy(addDays(today, 28)),
      placeOfSupply: "Karnataka",
      items: [
        { description: "A4 copier paper (box of 5 reams)", hsn: "4802", qty: 12, rate: 1450 },
        { description: "Ergonomic office chairs", hsn: "9401", qty: 4, rate: 8900 },
        { description: "Printer toner cartridges", hsn: "8443", qty: 6, rate: 2350 },
      ],
      taxMode: ctx?.business.gstin?.startsWith("29") === false ? "inter" : "intra",
      taxRate: 18,
    });
    return new NextResponse(new Uint8Array(pdf), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="sample-invoice-KOS-${n}.pdf"` },
    });
  }

  if (name === "bank-statement.csv") {
    const rows: string[][] = [["Date", "Narration", "Chq./Ref.No.", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"]];
    let balance = 500000_00;
    const push = (date: string, narration: string, ref: string, amountP: number) => {
      balance += amountP;
      rows.push([dmy(date), narration, ref, amountP < 0 ? fromPaise(-amountP).toFixed(2) : "", amountP > 0 ? fromPaise(amountP).toFixed(2) : "", fromPaise(balance).toFixed(2)]);
    };
    if (ctx) {
      const [bank] = await listBankAccounts(ctx);
      if (bank) {
        const [lines, entries, existing, matches] = await Promise.all([
          ctx.db.list("journal_entry_lines", { where: [["business_id", "eq", ctx.business.id], ["account_id", "eq", bank.ledger_account_id]] }),
          ctx.db.list("journal_entries", { where: [["business_id", "eq", ctx.business.id], ["status", "eq", "posted"]] }),
          ctx.db.list("bank_transactions", { where: [["bank_account_id", "eq", bank.id]], order: [["txn_date", "asc"]], limit: 1 }),
          ctx.db.list("reconciliation_matches", { where: [["business_id", "eq", ctx.business.id], ["status", "eq", "confirmed"]] }),
        ]);
        const matched = new Set(matches.map((m) => m.journal_entry_id));
        const firstStatement = existing[0]?.txn_date ?? addDays(today, 1);
        const byEntry = new Map(entries.map((e) => [e.id, e]));
        const net = new Map<string, number>();
        for (const l of lines) if (byEntry.has(l.journal_entry_id)) net.set(l.journal_entry_id, (net.get(l.journal_entry_id) ?? 0) + toPaise(l.debit) - toPaise(l.credit));
        const candidates = [...net.entries()]
          .map(([id, p]) => ({ e: byEntry.get(id)!, p }))
          .filter((x) => x.p !== 0 && !matched.has(x.e.id) && x.e.entry_date < firstStatement && x.e.source_type !== "opening")
          .sort((a, b) => a.e.entry_date.localeCompare(b.e.entry_date))
          .slice(-6);
        candidates.forEach(({ e, p }, i) => {
          // Bank posts 0–2 days after the book entry; narration mimics an Indian bank.
          const date = addDays(e.entry_date, i % 3);
          const kind = p > 0 ? "NEFT CR" : "NEFT DR";
          push(date, `${kind}-${e.description.toUpperCase().replace(/[^A-Z0-9 &/-]/g, "").slice(0, 60)}`, `UTR${String(100000 + i * 7919).padStart(9, "0")}`, p);
        });
        if (candidates.length) {
          const last = candidates[candidates.length - 1];
          // A duplicated bank line and an unrecorded charge, to demonstrate detection.
          push(addDays(last.e.entry_date, (candidates.length - 1) % 3), rows[rows.length - 1][1], rows[rows.length - 1][2], last.p);
          push(addDays(last.e.entry_date, 3), "BANK CHARGES - CHEQUE BOOK ISSUE INCL GST", "", -354_00);
        }
      }
    }
    if (rows.length === 1) {
      push(addDays(today, -6), "NEFT CR-SAMPLE CUSTOMER PVT LTD-INV 1001", "UTR000111222", 118000_00);
      push(addDays(today, -4), "IMPS DR-SAMPLE VENDOR LLP-BILL 77", "UTR000333444", -45000_00);
      push(addDays(today, -2), "BANK CHARGES - SMS ALERTS", "", -59_00);
    }
    const csv = rows.map((r) => r.map((c) => (/[,"]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n") + "\n";
    return new NextResponse(csv, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="sample-bank-statement-${today}.csv"` },
    });
  }

  return NextResponse.json({ error: "Unknown sample" }, { status: 404 });
}
