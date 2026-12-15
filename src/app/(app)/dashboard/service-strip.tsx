import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { StateBadge } from "@/components/app/primitives";
import type { BusinessContext } from "@/lib/auth/context";
import { CLOSE_STATUS_LABELS } from "@/lib/services/close";
import { ENGAGEMENT_STATUS_LABELS, serviceOverview } from "@/lib/services/engagements";
import { ESTIMATE_STATUS_LABELS } from "@/lib/services/tax";
import { isOverdueRequest } from "@/lib/services/requests";
import { monthLabel } from "@/lib/dates";

/** The customer's view of their managed service: status only, from recorded actions. */
export async function ServiceStrip({ ctx }: { ctx: BusinessContext }) {
  const ov = await serviceOverview(ctx);
  if (!ov.engagement) return null;
  const [requests, closes, estimates] = await Promise.all([
    ctx.db.list("document_requests", { where: [["business_id", "eq", ctx.business.id], ["status", "eq", "open"]] }),
    ctx.db.list("monthly_closes", { where: [["business_id", "eq", ctx.business.id]], order: [["period", "desc"]], limit: 1 }),
    ctx.db.list("tax_estimates", { where: [["business_id", "eq", ctx.business.id]], order: [["created_at", "desc"]], limit: 1 }),
  ]);
  const overdue = requests.filter((r) => isOverdueRequest(r, ctx.today)).length;
  const close = closes[0] ?? null;
  const est = estimates[0] ?? null;
  const applicable = ov.onboarding.filter((i) => i.applicable);
  const accepted = applicable.filter((i) => i.status === "accepted").length;
  const cells = [
    {
      label: "Your FinanceOS service",
      value: <StateBadge status={ov.engagement.status} label={ENGAGEMENT_STATUS_LABELS[ov.engagement.status]} />,
      note: ov.engagement.status === "onboarding" ? `Onboarding ${accepted}/${applicable.length} items` : `${ov.plan?.name ?? "Plan"} · ${ov.operator?.full_name ?? "operator pending"}`,
      href: `/clients/${ctx.business.id}`,
    },
    {
      label: "Waiting on you",
      value: <span className={overdue ? "text-danger" : "text-navy"}>{requests.length}</span>,
      note: overdue ? `${overdue} overdue` : requests.length ? "requests to answer" : "nothing needed",
      href: "/requests",
    },
    {
      label: "Books",
      value: close ? <StateBadge status={close.status} label={`${monthLabel(close.period)} · ${CLOSE_STATUS_LABELS[close.status]}`} /> : <span className="text-sm text-muted-foreground">No close yet</span>,
      note: close?.status === "in_review" ? "With your CA for review" : close?.status === "closed" ? "Closed and locked" : "In progress",
      href: "/close",
    },
    {
      label: "Advance tax",
      value: est ? <StateBadge status={est.status} label={ESTIMATE_STATUS_LABELS[est.status]} /> : <span className="text-sm text-muted-foreground">Not prepared</span>,
      note: est ? `Tax year ${est.tax_year} · r${est.revision}` : "Prepared by your team",
      href: "/compliance?tab=tax",
    },
  ];
  return (
    <div className="mb-6 grid grid-cols-2 divide-x divide-y rounded-xl border bg-card shadow-[0_1px_2px_rgba(16,24,40,0.04)] sm:divide-y-0 lg:grid-cols-4">
      {cells.map((c) => (
        <Link key={c.label} href={c.href} className="group px-5 py-4 hover:bg-secondary/40">
          <div className="flex items-center justify-between text-[12px] text-muted-foreground">
            {c.label} <ArrowRight className="size-3 opacity-0 transition-opacity group-hover:opacity-100" />
          </div>
          <div className="num mt-1.5 text-[20px] leading-6 font-semibold">{c.value}</div>
          <div className="mt-1 text-[11px] text-muted-foreground">{c.note}</div>
        </Link>
      ))}
    </div>
  );
}
