import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckCircle2, ChevronLeft, Circle } from "lucide-react";
import { KeyValue, PageHeader, PageSkeleton, Panel, StateBadge, SyntheticTag } from "@/components/app/primitives";
import { requireContextFor, PermissionError } from "@/lib/auth/context";
import { getStaff } from "@/lib/auth/staff";
import { ENGAGEMENT_STATUS_LABELS, ONBOARDING_STATUS_LABELS, assignableOperators, listPlans, partnerFirms, serviceOverview } from "@/lib/services/engagements";
import { REQUEST_STATUS_LABELS, isOverdueRequest, listRequests } from "@/lib/services/requests";
import { formatDate, formatDateTime } from "@/lib/dates";
import { EngagementEditor, OnboardingStatusSelect, OpenWorkspaceButton, RequestForm } from "../clients-client";

export const metadata: Metadata = { title: "Client" };

export default function ClientPage(props: PageProps<"/clients/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <Client params={props.params} />
    </Suspense>
  );
}

async function Client({ params }: { params: PageProps<"/clients/[id]">["params"] }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  let ctx;
  try {
    ctx = await requireContextFor(id, "view");
  } catch (e) {
    if (e instanceof PermissionError) notFound();
    throw e;
  }
  const b = ctx.business;
  const isStaff = ctx.via === "staff";
  const isAdmin = ctx.role === "staff_admin";
  const [ov, requests, activity, staff] = await Promise.all([
    serviceOverview(ctx),
    listRequests(ctx),
    ctx.db.list("audit_logs", { where: [["business_id", "eq", b.id]], order: [["created_at", "desc"]], limit: 12 }),
    getStaff(),
  ]);
  const [plans, operators, firms] = isAdmin && staff ? await Promise.all([listPlans(), assignableOperators(staff), partnerFirms(staff)]) : [[], [], []];
  const e = ov.engagement;
  const applicable = ov.onboarding.filter((i) => i.applicable);
  const accepted = applicable.filter((i) => i.status === "accepted").length;
  const pct = applicable.length ? Math.round((accepted / applicable.length) * 100) : 0;
  const openReq = requests.filter((r) => r.status === "open" || r.status === "responded");

  return (
    <>
      {ctx.via !== "member" ? (
        <Link href="/clients" className="mb-3 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-navy">
          <ChevronLeft className="size-3.5" /> Clients
        </Link>
      ) : null}
      <PageHeader
        eyebrow={ctx.via === "member" ? "Your service" : "Client profile"}
        title={b.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {b.legal_name && b.legal_name !== b.name ? <span>{b.legal_name}</span> : null}
            <span>{b.business_type ?? "Business"}</span>
            {b.gstin ? <span className="num">GSTIN {b.gstin}</span> : null}
            {b.is_demo ? <SyntheticTag /> : null}
          </span>
        }
        actions={ctx.via !== "member" ? <OpenWorkspaceButton businessId={b.id} variant="default" /> : null}
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <Panel
            title="Onboarding checklist"
            description={e?.status === "onboarding" ? "The engagement becomes active when every applicable item is accepted." : "Completed items stay here as the record of what was received."}
            action={
              <span className="num text-xs text-muted-foreground">
                {accepted} of {applicable.length} accepted · {pct}%
              </span>
            }
            bodyClassName="p-0"
          >
            <div className="h-1 bg-secondary">
              <div className="h-1 bg-brand transition-all" style={{ width: `${pct}%` }} />
            </div>
            {ov.onboarding.length ? (
              <ul className="divide-y">
                {ov.onboarding.map((i) => (
                  <li key={i.id} className={i.applicable ? "px-4 py-3" : "px-4 py-3 opacity-55"}>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 items-start gap-2.5">
                        {i.status === "accepted" ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" /> : <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground/50" />}
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-navy">{i.title}</div>
                          <div className="text-xs text-muted-foreground">{i.applicable ? i.description : "Not applicable to this client"}</div>
                        </div>
                      </div>
                      {isStaff && ctx.can("edit") ? (
                        <OnboardingStatusSelect businessId={b.id} itemId={i.id} status={i.status} applicable={i.applicable} />
                      ) : (
                        <StateBadge status={i.status} label={ONBOARDING_STATUS_LABELS[i.status]} />
                      )}
                    </div>
                    {isStaff && ctx.can("edit") && i.applicable && i.status === "not_requested" ? (
                      <div className="mt-2 pl-6">
                        <RequestForm businessId={b.id} onboardingItemId={i.id} defaultTitle={`Please share: ${i.title}`} compact />
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="p-4 text-sm text-muted-foreground">No onboarding checklist — this business was not onboarded through a FinanceOS engagement.</p>
            )}
          </Panel>

          <Panel
            title="Requests"
            description={ctx.via === "member" ? "What your FinanceOS team and CA have asked for." : "Documents, information and approvals requested from the client."}
            action={
              <Link href="/requests" className="text-xs font-medium text-brand hover:underline">
                Open requests →
              </Link>
            }
          >
            {openReq.length ? (
              <ul className="divide-y">
                {openReq.slice(0, 6).map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <span className="min-w-0 truncate">{r.title}</span>
                    <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                      {r.due_date ? <span className={isOverdueRequest(r, ctx.today) ? "text-danger" : ""}>due {formatDate(r.due_date)}</span> : null}
                      <StateBadge status={isOverdueRequest(r, ctx.today) ? "overdue" : r.status} label={isOverdueRequest(r, ctx.today) ? "Overdue" : REQUEST_STATUS_LABELS[r.status]} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing outstanding.</p>
            )}
            {isStaff || (ctx.via === "ca" && ctx.can("edit")) ? (
              <div className="mt-3">
                <RequestForm businessId={b.id} compact />
              </div>
            ) : null}
          </Panel>

          {isAdmin && e ? (
            <Panel title="Edit engagement" description="Changes are audited. Changing the CA partner grants review-level access to the new firm; the owner can revoke any grant.">
              <EngagementEditor
                businessId={b.id}
                engagement={e}
                plans={plans.map((p) => ({ id: p.id, name: p.name }))}
                operators={operators.map((o) => ({ id: o.user_id!, name: o.user?.full_name ?? o.user?.email ?? "Operator" }))}
                firms={firms.map((f) => ({ id: f.id, name: f.name }))}
              />
            </Panel>
          ) : null}
        </div>

        <div className="space-y-4">
          <Panel title="Service engagement">
            {e ? (
              <>
                <KeyValue label="Status">
                  <StateBadge status={e.status} label={ENGAGEMENT_STATUS_LABELS[e.status]} />
                </KeyValue>
                <KeyValue label="Plan">{ov.plan?.name ?? "—"}</KeyValue>
                <KeyValue label="Started">{formatDate(e.start_date)}</KeyValue>
                <KeyValue label="FinanceOS operator">{ov.operator?.full_name ?? ov.operator?.email ?? "Not assigned"}</KeyValue>
                <KeyValue label="CA partner">{ov.firm?.name ?? "Not assigned"}</KeyValue>
                <KeyValue label="Monthly close">{e.close_requires_ca_review ? "CA review required" : "No CA review"}</KeyValue>
                <Scope title="Included" items={e.inclusions} />
                <Scope title="Not included" items={e.exclusions} muted />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">This business has no managed-service engagement. It uses FinanceOS as self-service software.</p>
            )}
          </Panel>
          {e ? (
            <Panel title="Who does what">
              <Scope title="You (the client)" items={e.client_responsibilities} />
              <Scope title="FinanceOS" items={e.financeos_responsibilities} />
              <Scope title="CA partner" items={e.ca_responsibilities} />
            </Panel>
          ) : null}
          <Panel title="Profile">
            <KeyValue label="Industry">{b.industry ?? "—"}</KeyValue>
            <KeyValue label="PAN">{b.pan ?? "—"}</KeyValue>
            <KeyValue label="State">{b.state ?? "—"}</KeyValue>
            <KeyValue label="Financial year starts">{["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][b.financial_year_start_month - 1]}</KeyValue>
            <KeyValue label="Accounting basis">{b.accounting_basis === "cash" ? "Cash" : "Accrual"}</KeyValue>
            <KeyValue label="Previous software">{b.existing_software ?? "—"}</KeyValue>
          </Panel>
          <Panel title="Recent activity" description="From the audit log">
            <ul className="space-y-2">
              {activity.map((a) => (
                <li key={a.id} className="text-xs">
                  <div className="text-foreground">{a.summary}</div>
                  <div className="text-muted-foreground">{formatDateTime(a.created_at)}</div>
                </li>
              ))}
              {!activity.length ? <li className="text-xs text-muted-foreground">No activity yet.</li> : null}
            </ul>
          </Panel>
        </div>
      </div>
    </>
  );
}

function Scope({ title, items, muted }: { title: string; items: string[]; muted?: boolean }) {
  if (!items.length) return null;
  return (
    <div className="mt-3">
      <div className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{title}</div>
      <ul className="space-y-0.5 text-xs">
        {items.map((i) => (
          <li key={i} className={muted ? "text-muted-foreground" : "text-foreground"}>
            {muted ? "✕ " : "• "}
            {i}
          </li>
        ))}
      </ul>
    </div>
  );
}

