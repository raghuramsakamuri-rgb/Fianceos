import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Building2, CalendarClock, Landmark, Plus, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, PageHeader, PageSkeleton, Panel, StateBadge, StatCard, StatusBadge, SyntheticTag } from "@/components/app/primitives";
import { getSessionUser } from "@/lib/auth/session";
import { getPersona } from "@/lib/auth/staff";
import { caPortfolio, staffPortfolio } from "@/lib/services/operations";
import { CLOSE_STATUS_LABELS } from "@/lib/services/close";
import { ENGAGEMENT_STATUS_LABELS } from "@/lib/services/engagements";
import { formatDate, monthLabel } from "@/lib/dates";
import { OpenWorkspaceButton } from "./clients-client";

export const metadata: Metadata = { title: "Clients" };

export default function ClientsPage() {
  return (
    <Suspense fallback={<PageSkeleton rows={1} />}>
      <Clients />
    </Suspense>
  );
}

async function Clients() {
  if (!(await getSessionUser())) redirect("/login?expired=1");
  const persona = await getPersona();
  // Business owners see their own engagement, not a client list.
  if (persona === "client") redirect("/dashboard?denied=clients");
  const p = persona === "ca" ? await caPortfolio() : await staffPortfolio();
  const isAdmin = persona === "admin";
  return (
    <>
      <PageHeader
        eyebrow={persona === "ca" ? "CA partner" : "FinanceOS service"}
        title="Clients"
        description={
          persona === "ca"
            ? "Businesses that have granted your firm access. Each one controls its own grant."
            : persona === "admin"
              ? "Every client engagement you administer. Figures are counted live from each client's records."
              : "Clients assigned to you. Figures are counted live from each client's records."
        }
        actions={
          isAdmin ? (
            <Button render={<Link href="/clients/new" />}>
              <Plus /> New client
            </Button>
          ) : null
        }
      />
      {p.empty ? (
        <Panel>
          <EmptyState
            icon={<Building2 className="size-5" />}
            title={persona === "ca" ? "No client has granted your firm access yet" : isAdmin ? "No clients yet" : "No clients are assigned to you yet"}
            description={isAdmin ? "Create the first client to start onboarding." : persona === "ca" ? "Clients grant access from their Settings, or a FinanceOS admin assigns your firm to an engagement." : "A FinanceOS admin assigns clients to operators."}
            action={
              isAdmin ? (
                <Button render={<Link href="/clients/new" />}>
                  <Plus /> New client
                </Button>
              ) : null
            }
          />
        </Panel>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Clients" value={p.perClient.length} footer={<span className="text-muted-foreground">{p.perClient.filter((c) => c.engagement?.status === "onboarding").length} onboarding</span>} />
            <StatCard label="Documents awaiting review" value={p.totals.awaitingReview} href="/operations#queues" />
            <StatCard label="Overdue client requests" value={p.totals.overdueRequests} tone={p.totals.overdueRequests ? "danger" : "default"} href="/operations#requests" />
            <StatCard label="Awaiting CA review" value={p.totals.awaitingCaReview} href={persona === "ca" ? "/ca-portal?tab=reviews" : "/operations#reviews"} />
          </div>
          <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
            {p.perClient.map((c) => (
              <section key={c.business.id} className="group flex flex-col overflow-hidden rounded-xl border bg-card shadow-card transition-all duration-150 hover:-translate-y-px hover:shadow-card-hover">
                <div className="flex items-start gap-3 border-b border-border/70 bg-gradient-to-b from-brand-soft/60 to-card p-5">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-navy text-[13px] font-semibold text-white">{initials(c.business.name)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/clients/${c.business.id}`} className="truncate text-[15px] font-semibold text-navy hover:text-brand">
                        {c.business.name}
                      </Link>
                      {c.business.is_demo ? <SyntheticTag /> : null}
                    </div>
                    <div className="mt-0.5 truncate text-xs text-muted-foreground">{c.business.gstin ?? c.business.business_type ?? "—"}</div>
                  </div>
                  {c.engagement ? <StateBadge status={c.engagement.status} label={ENGAGEMENT_STATUS_LABELS[c.engagement.status]} /> : <StatusBadge tone="neutral">No engagement</StatusBadge>}
                </div>
                <div className="grid grid-cols-3 divide-x border-b border-border/70">
                  <Metric label="To review" value={c.awaitingReview} warn={c.awaitingReview > 0} />
                  <Metric label="Unmatched bank" value={c.unmatched} warn={c.unmatched > 0} />
                  <div className="px-4 py-3">
                    <div className="text-[11px] font-medium text-muted-foreground">Latest close</div>
                    {c.latestClose ? (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-navy">
                        {monthLabel(c.latestClose.period)} <StateBadge status={c.latestClose.status} label={CLOSE_STATUS_LABELS[c.latestClose.status]} />
                      </div>
                    ) : (
                      <div className="mt-1 text-[13px] text-muted-foreground">Not started</div>
                    )}
                  </div>
                </div>
                <dl className="flex-1 space-y-2 px-5 py-4 text-xs">
                  <div className="flex items-center gap-2">
                    <UserRound className="size-3.5 shrink-0 text-muted-foreground" />
                    <dt className="sr-only">Operator</dt>
                    <dd className="truncate">{c.operatorName ?? <span className="text-muted-foreground">No operator</span>}</dd>
                  </div>
                  <div className="flex items-center gap-2">
                    <Landmark className="size-3.5 shrink-0 text-muted-foreground" />
                    <dt className="sr-only">CA partner</dt>
                    <dd className="truncate">{c.firmName ?? <span className="text-muted-foreground">No CA partner</span>}</dd>
                  </div>
                  <div className="flex items-center gap-2">
                    <CalendarClock className="size-3.5 shrink-0 text-muted-foreground" />
                    <dt className="sr-only">Next deadline</dt>
                    <dd className="truncate">{c.nextDeadline ? `${c.nextDeadline.title} · ${formatDate(c.nextDeadline.due_date)}` : <span className="text-muted-foreground">No upcoming deadline</span>}</dd>
                  </div>
                </dl>
                <div className="flex items-center justify-between gap-2 border-t border-border/70 bg-[#f8fafc] px-5 py-3">
                  <Link href={`/clients/${c.business.id}`} className="text-xs font-medium text-brand hover:underline">
                    Client profile
                  </Link>
                  <OpenWorkspaceButton businessId={c.business.id} label="Open workspace" />
                </div>
              </section>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function initials(name: string) {
  return name
    .split(/[\s.]+/)
    .filter((w) => /^[A-Za-z]/.test(w))
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
}

function Metric({ label, value, warn }: { label: string; value: number; warn: boolean }) {
  return (
    <div className="px-4 py-3">
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className={`num mt-0.5 text-[18px] font-semibold ${warn ? "text-[#a86a10]" : "text-navy"}`}>{value}</div>
    </div>
  );
}
