import { firstNameOf } from "@/lib/names";
import Link from "next/link";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { EmptyState, PageHeader, Panel, StatCard, StateBadge, StatusBadge } from "@/components/app/primitives";
import { getSessionUser } from "@/lib/auth/session";
import type { Persona } from "@/lib/auth/staff";
import { caPortfolio, staffPortfolio } from "@/lib/services/operations";
import { REVIEW_STATUS_LABELS } from "@/lib/services/reviews";
import { CLOSE_STATUS_LABELS } from "@/lib/services/close";
import { diffDays, formatDate, monthLabel } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { OpenWorkspaceButton } from "../clients/clients-client";

const SEVERITY = { critical: "text-danger", warning: "text-[#a86a10]", info: "text-muted-foreground" } as const;

/** Home for FinanceOS staff and CA partners: a cross-client view computed from records. */
export async function PortfolioDashboard({ persona }: { persona: Exclude<Persona, "client"> }) {
  const user = await getSessionUser();
  const p = persona === "ca" ? await caPortfolio() : await staffPortfolio();
  const first = firstNameOf(user?.full_name ?? "");
  const title = persona === "ca" ? "Review desk" : persona === "admin" ? "Service overview" : "Your clients today";
  if (p.empty) {
    return (
      <>
        <PageHeader eyebrow={first ? `Hello, ${first}` : undefined} title={title} />
        <Panel>
          <EmptyState title="No clients yet" description={persona === "admin" ? "Create a client to start." : persona === "ca" ? "Clients appear when they grant your firm access or a FinanceOS admin assigns your firm." : "A FinanceOS admin assigns clients to you."} />
        </Panel>
      </>
    );
  }
  const t = p.totals;
  const pendingReviews = p.recentReviews.filter((r) => r.review.status === "pending");
  return (
    <>
      <PageHeader
        eyebrow={first ? `Hello, ${first}` : undefined}
        title={title}
        description={persona === "ca" ? `${p.perClient.length} client${p.perClient.length === 1 ? "" : "s"} have authorised your firm. Every count is a live query over their records.` : `${p.perClient.length} client${p.perClient.length === 1 ? "" : "s"} · every count is a live query over the clients' records.`}
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {persona === "ca" ? (
          <>
            <StatCard label="Reviews awaiting you" value={pendingReviews.length} href="/ca-portal#reviews" tone={pendingReviews.length ? "warning" : "default"} />
            <StatCard label="Clients" value={p.perClient.length} href="/clients" />
            <StatCard label="Deadlines in 30 days" value={t.upcomingDeadlines} href="/clients" />
            <StatCard label="Closes in progress" value={t.closesInProgress} href="/clients" />
          </>
        ) : (
          <>
            <StatCard label="Documents to review" value={t.awaitingReview} footer={<span className="text-muted-foreground">{t.uncertainDocs} with uncertain fields · {t.awaitingExtraction} extracting</span>} href="/operations#queues" />
            <StatCard label="Unmatched bank lines" value={t.unmatched} footer={<span className="text-muted-foreground">{t.uncategorised} {t.uncategorised === 1 ? "entry" : "entries"} not yet approved</span>} href="/operations#queues" />
            <StatCard label="Overdue client requests" value={t.overdueRequests} tone={t.overdueRequests ? "danger" : "default"} href="/operations#requests" />
            <StatCard label="Awaiting CA review" value={t.awaitingCaReview} footer={<span className="text-muted-foreground">{t.closesInProgress} {t.closesInProgress === 1 ? "close" : "closes"} in progress</span>} href="/operations#reviews" />
          </>
        )}
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] [&>*]:min-w-0">
        <Panel title={persona === "ca" ? "Clients" : "Exceptions"} description={persona === "ca" ? undefined : "Found by the Finance Operations Agent — a deterministic scan of every client's records. It reports; it never changes anything."} bodyClassName="p-0">
          {persona === "ca" ? (
            <ul className="divide-y">
              {p.perClient.map((c) => (
                <li key={c.business.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <Link href={`/clients/${c.business.id}`} className="text-[13px] font-medium text-navy hover:text-brand">
                      {c.business.name}
                    </Link>
                    <div className="text-meta">
                      {c.latestClose ? `${monthLabel(c.latestClose.period)}: ${CLOSE_STATUS_LABELS[c.latestClose.status]}` : "No close started"} · {c.pendingReviews} review{c.pendingReviews === 1 ? "" : "s"} pending
                    </div>
                  </div>
                  <OpenWorkspaceButton businessId={c.business.id} label="Open" />
                </li>
              ))}
            </ul>
          ) : p.findings.length ? (
            <ul className="divide-y">
              {p.findings.slice(0, 10).map((f, i) => (
                <li key={i} className="flex items-start gap-3 px-4 py-3">
                  <AlertTriangle className={cn("mt-0.5 size-4 shrink-0", SEVERITY[f.severity])} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-navy">{f.title}</div>
                    <div className="text-meta">
                      {f.businessName} · {f.detail}
                    </div>
                  </div>
                  <OpenWorkspaceButton businessId={f.businessId} next={f.href} label="Fix" variant="ghost" />
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex items-center gap-3 px-4 py-6 text-[13px] text-muted-foreground">
              <CheckCircle2 className="size-5 text-success" /> No exceptions across your clients.
            </div>
          )}
        </Panel>
        <div className="space-y-4">
          <Panel title={persona === "ca" ? "Reviews" : "CA reviews"} bodyClassName="p-0">
            <ul className="divide-y">
              {p.recentReviews.slice(0, 6).map(({ review: r, business: b }) => (
                <li key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <Link href={`/reviews/${r.id}`} className="block truncate text-[13px] text-navy hover:text-brand">
                      {r.title}
                    </Link>
                    <div className="text-meta">{b?.name}</div>
                  </div>
                  <StateBadge status={r.status} label={REVIEW_STATUS_LABELS[r.status]} />
                </li>
              ))}
              {!p.recentReviews.length ? <li className="px-4 py-4 text-[13px] text-muted-foreground">No reviews yet.</li> : null}
            </ul>
          </Panel>
          <Panel title="Upcoming deadlines" description="Next 30 days and overdue" bodyClassName="p-0">
            <ul className="divide-y">
              {p.deadlines.slice(0, 8).map(({ task, business }) => {
                const days = diffDays(task.due_date, p.today);
                return (
                  <li key={task.id} className="flex items-center gap-3 px-4 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] text-navy">{task.title}</div>
                      <div className="text-meta">{business?.name}</div>
                    </div>
                    <StatusBadge tone={days < 0 ? "danger" : days <= 7 ? "warning" : "neutral"} dot={false}>
                      {days < 0 ? `${-days}d overdue` : formatDate(task.due_date)}
                    </StatusBadge>
                  </li>
                );
              })}
              {!p.deadlines.length ? <li className="px-4 py-4 text-[13px] text-muted-foreground">Nothing due in the next 30 days.</li> : null}
            </ul>
          </Panel>
        </div>
      </div>
    </>
  );
}
