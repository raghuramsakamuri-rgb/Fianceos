/**
 * Finance Operations Agent — deterministic. Scans a portfolio's records and lists what is
 * incomplete, overdue or exceptional. It reads records only: it never changes data, never
 * marks anything complete, and every finding links to the records it is based on.
 */
import type { BusinessRow, ComplianceTaskRow, DocumentRequestRow, DocumentRow, BankTransactionRow, MonthlyCloseRow, ReviewRequestRow } from "@/lib/db/schema";
import { addDays, monthLabel, parseISODate } from "@/lib/dates";

export interface OpsFinding {
  severity: "critical" | "warning" | "info";
  businessId: string;
  businessName: string;
  title: string;
  detail: string;
  href: string;
}

export interface PortfolioRecords {
  today: string;
  businesses: BusinessRow[];
  documents: DocumentRow[];
  bankTxns: BankTransactionRow[];
  closes: MonthlyCloseRow[];
  requests: DocumentRequestRow[];
  tasks: ComplianceTaskRow[];
  reviews: ReviewRequestRow[];
}

function previousMonth(today: string) {
  const { y, m } = parseISODate(today);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  return `${py}-${String(pm).padStart(2, "0")}`;
}

export function findOperationalExceptions(r: PortfolioRecords): OpsFinding[] {
  const out: OpsFinding[] = [];
  const prev = previousMonth(r.today);
  const day = parseISODate(r.today).d;
  for (const b of r.businesses) {
    const mine = <T extends { business_id: string }>(rows: T[]) => rows.filter((x) => x.business_id === b.id);
    const base = { businessId: b.id, businessName: b.name };
    const failed = mine(r.documents).filter((d) => d.status === "failed");
    if (failed.length) out.push({ ...base, severity: "warning", title: `${failed.length} document${failed.length === 1 ? "" : "s"} failed processing`, detail: failed.slice(0, 2).map((d) => d.file_name).join(", "), href: "/documents?status=failed" });
    const stale = mine(r.documents).filter((d) => d.status === "needs_review" && d.created_at.slice(0, 10) <= addDays(r.today, -5));
    if (stale.length) out.push({ ...base, severity: "warning", title: `${stale.length} document${stale.length === 1 ? "" : "s"} waiting more than 5 days for review`, detail: "Review or request a clearer copy", href: "/documents?status=needs_review" });
    const dupes = mine(r.bankTxns).filter((t) => t.status === "unmatched" && t.possible_duplicate_of);
    if (dupes.length) out.push({ ...base, severity: "warning", title: `${dupes.length} possible duplicate bank line${dupes.length === 1 ? "" : "s"}`, detail: "Exclude or match them before the close", href: "/reconciliation" });
    const overdueTasks = mine(r.tasks).filter((t) => (t.status === "pending" || t.status === "in_progress") && t.due_date < r.today);
    if (overdueTasks.length) out.push({ ...base, severity: "critical", title: `${overdueTasks.length} overdue compliance task${overdueTasks.length === 1 ? "" : "s"}`, detail: overdueTasks.slice(0, 2).map((t) => t.title).join("; "), href: "/compliance" });
    const overdueReq = mine(r.requests).filter((q) => q.status === "open" && q.due_date && q.due_date < r.today);
    if (overdueReq.length) out.push({ ...base, severity: "warning", title: `${overdueReq.length} client request${overdueReq.length === 1 ? "" : "s"} overdue`, detail: overdueReq.slice(0, 2).map((q) => q.title).join("; "), href: "/requests" });
    const prevClose = mine(r.closes).find((c) => c.period === prev);
    if (day >= 10 && (!prevClose || prevClose.status !== "closed")) {
      out.push({ ...base, severity: day >= 20 ? "critical" : "warning", title: `${monthLabel(prev, true)} is not closed`, detail: prevClose ? `Close is ${prevClose.status.replace("_", " ")}` : "Close not started", href: "/close" });
    }
    const changes = mine(r.reviews).filter((x) => x.status === "changes_requested" || x.status === "rejected");
    const latestBySubject = new Map<string, ReviewRequestRow>();
    for (const rv of mine(r.reviews)) {
      const cur = latestBySubject.get(rv.subject_id);
      if (!cur || cur.created_at < rv.created_at) latestBySubject.set(rv.subject_id, rv);
    }
    const open = changes.filter((c) => latestBySubject.get(c.subject_id)?.id === c.id);
    if (open.length) out.push({ ...base, severity: "warning", title: `CA requested changes on ${open.length} item${open.length === 1 ? "" : "s"}`, detail: open.map((c) => c.title).join("; "), href: `/reviews/${open[0].id}` });
  }
  const rank = { critical: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || a.businessName.localeCompare(b.businessName));
}
