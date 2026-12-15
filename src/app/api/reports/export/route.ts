import { NextResponse, type NextRequest } from "next/server";
import { getBusinessContext } from "@/lib/auth/context";
import { reportCsv, REPORT_LABELS, type ReportType } from "@/lib/services/reports";
import { resolvePeriod } from "@/lib/dates";
import { audit } from "@/lib/services/audit";

/** CSV export of any report, computed from posted entries for the caller's business. */
export async function GET(req: NextRequest) {
  const ctx = await getBusinessContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const sp = req.nextUrl.searchParams;
  const type = sp.get("type") as ReportType;
  if (!(type in REPORT_LABELS)) return NextResponse.json({ error: "Unknown report" }, { status: 400 });
  const period = resolvePeriod(sp.get("preset") ?? (sp.get("from") ? "custom" : "this_fy"), {
    today: ctx.today,
    fyStartMonth: ctx.business.financial_year_start_month,
    from: sp.get("from") ?? undefined,
    to: sp.get("to") ?? undefined,
  });
  const csv = await reportCsv(ctx, type, period.from, period.to);
  await audit(ctx, { action: "report.exported", entityType: "report", summary: `${REPORT_LABELS[type]} exported to CSV (${period.from} – ${period.to})` });
  const name = `${ctx.business.name.replace(/[^\w]+/g, "-")}-${type}-${period.from}-to-${period.to}.csv`;
  return new NextResponse(csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
  });
}
