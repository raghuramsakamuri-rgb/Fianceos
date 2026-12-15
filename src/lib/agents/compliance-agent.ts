import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { addMonths, monthKey, monthLabel, startOfMonth } from "@/lib/dates";
import { formatINR } from "@/lib/money";

/**
 * COMPLIANCE AGENT
 * Input:  the business's documents, bank imports, invoices, parties and compliance tasks.
 * Output: a list of findings (missing documents, data gaps, overdue filings), each with a
 *         severity and a link to fix it. Deterministic rules — explainable to a CA.
 * Never:  files returns or marks tasks complete.
 */
export interface ComplianceFinding {
  severity: "high" | "medium" | "low";
  title: string;
  detail: string;
  href: string;
}

const LARGE_PAYMENT = 10_000;

export async function runComplianceChecks(ctx: BusinessContext): Promise<ComplianceFinding[]> {
  const { db, business, today } = ctx;
  const [banks, txns, invoices, vendors, tasks] = await Promise.all([
    db.list("bank_accounts", { where: [["business_id", "eq", business.id]] }),
    db.list("bank_transactions", { where: [["business_id", "eq", business.id]] }),
    db.list("invoices", { where: [["business_id", "eq", business.id]] }),
    db.list("vendors", { where: [["business_id", "eq", business.id]] }),
    db.list("compliance_tasks", { where: [["business_id", "eq", business.id]] }),
  ]);
  const out: ComplianceFinding[] = [];

  if (!business.gstin) {
    out.push({ severity: "medium", title: "GSTIN not on file", detail: "Add your GSTIN so invoices can be classified as sales or purchases and GST returns can be prepared.", href: "/settings" });
  }

  // Bank statements for the last three completed months.
  const months = [1, 2, 3].map((i) => monthKey(addMonths(startOfMonth(today), -i)));
  for (const b of banks) {
    const have = new Set(txns.filter((t) => t.bank_account_id === b.id).map((t) => monthKey(t.txn_date)));
    const missing = months.filter((m) => !have.has(m));
    if (missing.length) {
      out.push({
        severity: missing.length === 3 ? "high" : "medium",
        title: `Bank statement missing for ${b.name}`,
        detail: `No transactions imported for ${missing.map((m) => monthLabel(m, true)).join(", ")}. Upload the statement so reconciliation and GST returns are complete.`,
        href: "/documents",
      });
    }
  }

  // Large unmatched outgoing payments → likely missing invoices.
  const large = txns.filter((t) => t.status === "unmatched" && t.debit >= LARGE_PAYMENT);
  if (large.length) {
    out.push({
      severity: "medium",
      title: `${large.length} large payment${large.length === 1 ? "" : "s"} without a supporting entry`,
      detail: large.slice(0, 3).map((t) => `${t.txn_date}: ${t.description} (${formatINR(t.debit)})`).join("; ") + ". Upload the related invoices or record the expense.",
      href: "/reconciliation",
    });
  }

  // Input tax credit at risk: purchase invoices with GST from vendors lacking a GSTIN.
  const itcRisk = invoices.filter((i) => i.direction === "purchase" && i.total_tax > 0 && !i.counterparty_gstin);
  if (itcRisk.length) {
    out.push({
      severity: "medium",
      title: "Input tax credit at risk",
      detail: `${itcRisk.length} purchase invoice(s) with GST have no supplier GSTIN recorded (${itcRisk.slice(0, 3).map((i) => i.counterparty_name).join(", ")}). ITC generally requires the supplier's GSTIN.`,
      href: "/accounting?tab=payables",
    });
  }
  const vendorsNoGstin = vendors.filter((v) => !v.gstin);
  if (vendorsNoGstin.length) {
    out.push({ severity: "low", title: `${vendorsNoGstin.length} vendor(s) without GSTIN`, detail: vendorsNoGstin.slice(0, 5).map((v) => v.name).join(", "), href: "/accounting?tab=parties" });
  }

  const overdue = tasks.filter((t) => (t.status === "pending" || t.status === "in_progress") && t.due_date < today);
  for (const t of overdue) {
    out.push({ severity: "high", title: `Overdue: ${t.title}`, detail: `Was due on ${t.due_date}. Mark it completed once filed, or not applicable.`, href: "/compliance" });
  }

  // GST tasks: sales recorded but no GST filing tracked for that month.
  if (business.gstin) {
    const salesMonths = new Set(invoices.filter((i) => i.direction === "sales").map((i) => monthKey(i.invoice_date)));
    const tracked = new Set(tasks.filter((t) => t.category === "gst" && t.period_label).map((t) => t.period_label!));
    const untracked = [...salesMonths].filter((m) => m < monthKey(today) && !tracked.has(monthLabel(m, true)));
    if (untracked.length) {
      out.push({
        severity: "low",
        title: "GST filings not tracked for some months",
        detail: `Sales were recorded in ${untracked.map((m) => monthLabel(m, true)).join(", ")} but no GST return task exists. Generate statutory tasks to track them.`,
        href: "/compliance",
      });
    }
  }
  const order = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => order[a.severity] - order[b.severity]);
}
