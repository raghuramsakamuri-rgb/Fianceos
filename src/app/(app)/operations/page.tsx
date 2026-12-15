import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { EmptyState, PageHeader, PageSkeleton, Panel, StatCard, StateBadge, StatusBadge, SyntheticTag } from "@/components/app/primitives";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TabLinks } from "@/components/app/tab-links";
import { getAdminStore, getSessionUser } from "@/lib/auth/session";
import { getPersona, getStaff } from "@/lib/auth/staff";
import { serviceMetrics, staffPortfolio } from "@/lib/services/operations";
import { listPlans, listStaff } from "@/lib/services/engagements";
import { REVIEW_STATUS_LABELS } from "@/lib/services/reviews";
import { REQUEST_STATUS_LABELS, isOverdueRequest } from "@/lib/services/requests";
import { CLOSE_STATUS_LABELS } from "@/lib/services/close";
import { COMPLIANCE_RULES, STATUTORY_DISCLAIMER } from "@/config/compliance-rules";
import { formatDate, formatDateTime, monthLabel } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { OpenWorkspaceButton } from "../clients/clients-client";
import { InviteStaffForm, StaffStatusButton } from "./ops-client";

export const metadata: Metadata = { title: "Service Operations" };

const TABS = [
  { key: "work", label: "Work queues" },
  { key: "metrics", label: "Service metrics" },
  { key: "team", label: "Team" },
  { key: "plans", label: "Plans & templates" },
  { key: "audit", label: "Audit log" },
];

export default function OperationsPage(props: PageProps<"/operations">) {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <Operations searchParams={props.searchParams} />
    </Suspense>
  );
}

const SEVERITY = { critical: "text-danger", warning: "text-[#a86a10]", info: "text-muted-foreground" } as const;

async function Operations({ searchParams }: { searchParams: PageProps<"/operations">["searchParams"] }) {
  if (!(await getSessionUser())) redirect("/login?expired=1");
  const persona = await getPersona();
  if (persona === "ca") redirect("/ca-portal");
  if (persona === "client") redirect("/dashboard");
  const staff = (await getStaff())!;
  const isAdmin = staff.role === "admin";
  const sp = await searchParams;
  const tabs = isAdmin ? TABS : TABS.filter((t) => t.key === "work");
  const tab = typeof sp.tab === "string" && tabs.some((t) => t.key === sp.tab) ? sp.tab : "work";
  return (
    <>
      <PageHeader
        eyebrow={isAdmin ? "FinanceOS administrator" : "FinanceOS operator"}
        title="Service Operations"
        description="AI agents do the routine work; this is where the team handles what they could not. Every number below is a live count over client records you are allowed to see."
      />
      {tabs.length > 1 ? <TabLinks tabs={tabs} active={tab} base="/operations" /> : null}
      {tab === "metrics" ? <Metrics /> : tab === "team" ? <Team /> : tab === "plans" ? <Plans /> : tab === "audit" ? <Audit /> : <Work />}
    </>
  );
}

async function Work() {
  const p = await staffPortfolio();
  if (p.empty) {
    return (
      <Panel>
        <EmptyState title="No clients assigned" description="Clients appear here when a FinanceOS admin assigns them to you." />
      </Panel>
    );
  }
  const t = p.totals;
  const name = (id: string) => p.businesses.find((b) => b.id === id)?.name ?? "—";
  const openRequests = p.requests.filter((r) => r.status === "open" || r.status === "responded").sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999"));
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatCard label="Awaiting extraction" value={t.awaitingExtraction} />
        <StatCard label="Awaiting review" value={t.awaitingReview} footer={<span className="text-muted-foreground">{t.uncertainDocs} with uncertain fields</span>} />
        <StatCard label="Entries to approve" value={t.uncategorised} />
        <StatCard label="Unmatched bank lines" value={t.unmatched} />
        <StatCard label="Exceptions" value={t.exceptions} tone={t.exceptions ? "danger" : "success"} />
      </div>

      <Panel className="mt-6" title={<span id="queues">Clients</span>} bodyClassName="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Client</TableHead>
              <TableHead className="text-right">Extracting</TableHead>
              <TableHead className="text-right">To review</TableHead>
              <TableHead className="text-right">To approve</TableHead>
              <TableHead className="text-right">Reconciled</TableHead>
              <TableHead>Close</TableHead>
              <TableHead className="text-right">Requests</TableHead>
              <TableHead className="pr-4 text-right" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {p.perClient.map((c) => (
              <TableRow key={c.business.id}>
                <TableCell className="pl-4">
                  <Link href={`/clients/${c.business.id}`} className="font-medium text-navy hover:text-brand">
                    {c.business.name}
                  </Link>
                  {c.business.is_demo ? <SyntheticTag /> : null}
                </TableCell>
                <TableCell className="num text-right">{c.awaitingExtraction}</TableCell>
                <TableCell className="num text-right">{c.awaitingReview}</TableCell>
                <TableCell className="num text-right">{c.uncategorised}</TableCell>
                <TableCell className="num text-right">{c.reconciliationPct === null ? "—" : `${c.reconciliationPct}%`}</TableCell>
                <TableCell className="text-xs">{c.latestClose ? `${monthLabel(c.latestClose.period)} · ${CLOSE_STATUS_LABELS[c.latestClose.status]}` : "Not started"}</TableCell>
                <TableCell className={cn("num text-right", c.overdueRequests && "text-danger")}>
                  {c.openRequests}
                  {c.overdueRequests ? ` (${c.overdueRequests} overdue)` : ""}
                </TableCell>
                <TableCell className="pr-4 text-right">
                  <OpenWorkspaceButton businessId={c.business.id} label="Open" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Panel>

      <div className="mt-4 grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
        <Panel title="Exceptions" description="Finance Operations Agent (deterministic): it lists, never changes." bodyClassName="p-0">
          {p.findings.length ? (
            <ul className="divide-y">
              {p.findings.map((f, i) => (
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
              <CheckCircle2 className="size-5 text-success" /> No exceptions.
            </div>
          )}
        </Panel>
        <Panel title="Uncertain extracted fields" description="Documents with a required field missing or below the confidence threshold." bodyClassName="p-0">
          {p.uncertain.filter((u) => u.uncertain.length).length ? (
            <ul className="divide-y">
              {p.uncertain
                .filter((u) => u.uncertain.length)
                .slice(0, 12)
                .map((u) => (
                  <li key={u.doc.id} className="flex items-start gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium text-navy">{u.doc.file_name}</div>
                      <div className="text-meta">
                        {name(u.doc.business_id)} · {u.uncertain.map((f) => `${f.label} (${Math.round(f.confidence * 100)}%)`).join(", ")}
                      </div>
                    </div>
                    <OpenWorkspaceButton businessId={u.doc.business_id} next={`/documents/${u.doc.id}`} label="Review" variant="ghost" />
                  </li>
                ))}
            </ul>
          ) : (
            <p className="px-4 py-6 text-[13px] text-muted-foreground">No uncertain fields waiting.</p>
          )}
        </Panel>
        <Panel title={<span id="requests">Client requests</span>} bodyClassName="p-0">
          <ul className="divide-y">
            {openRequests.slice(0, 12).map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] text-navy">{r.title}</div>
                  <div className="text-meta">
                    {name(r.business_id)}
                    {r.due_date ? ` · due ${formatDate(r.due_date)}` : ""}
                  </div>
                </div>
                <StateBadge status={isOverdueRequest(r, p.today) ? "overdue" : r.status} label={isOverdueRequest(r, p.today) ? "Overdue" : REQUEST_STATUS_LABELS[r.status]} />
                <OpenWorkspaceButton businessId={r.business_id} next="/requests" label="Open" variant="ghost" />
              </li>
            ))}
            {!openRequests.length ? <li className="px-4 py-6 text-[13px] text-muted-foreground">No open requests.</li> : null}
          </ul>
        </Panel>
        <Panel title={<span id="reviews">CA reviews</span>} bodyClassName="p-0">
          <ul className="divide-y">
            {p.recentReviews.map(({ review: r, business: b }) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <Link href={`/reviews/${r.id}`} className="block truncate text-[13px] text-navy hover:text-brand">
                    {r.title}
                  </Link>
                  <div className="text-meta">
                    {b?.name} · {formatDateTime(r.created_at)}
                  </div>
                </div>
                <StateBadge status={r.status} label={REVIEW_STATUS_LABELS[r.status]} />
              </li>
            ))}
            {!p.recentReviews.length ? <li className="px-4 py-6 text-[13px] text-muted-foreground">No reviews requested yet.</li> : null}
          </ul>
        </Panel>
      </div>
    </>
  );
}

async function Metrics() {
  const staff = (await getStaff())!;
  const m = await serviceMetrics(staff);
  if (!m) return <Panel><EmptyState title="No clients yet" /></Panel>;
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Active engagements" value={m.byStatus.active} footer={<span className="text-muted-foreground">{m.byStatus.onboarding} onboarding · {m.byStatus.paused} paused</span>} />
        <StatCard label="Closes completed" value={`${m.closesClosed}/${m.closesTotal}`} footer={<span className="text-muted-foreground">{pct(m.closesClosed, m.closesTotal)} of closes started</span>} />
        <StatCard label="CA approval rate" value={pct(m.reviewsApproved, m.reviewsDecided)} footer={<span className="text-muted-foreground">{m.reviewsApproved} of {m.reviewsDecided} decided reviews</span>} />
        <StatCard label="Documents approved" value={`${m.documentsApproved}/${m.documentsTotal}`} footer={<span className="text-muted-foreground">{m.requestsOpen} requests open · {m.requestsOverdue} overdue</span>} />
      </div>
      <Panel className="mt-6" title="Operator workload" description="Clients assigned, open work items (to review + to approve + unmatched) and exceptions." bodyClassName="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Operator</TableHead>
              <TableHead className="text-right">Clients</TableHead>
              <TableHead className="text-right">Open work items</TableHead>
              <TableHead className="pr-4 text-right">Exceptions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {m.workload.map((w) => (
              <TableRow key={w.name}>
                <TableCell className="pl-4">{w.name}</TableCell>
                <TableCell className="num text-right">{w.clients}</TableCell>
                <TableCell className="num text-right">{w.openWork}</TableCell>
                <TableCell className="num pr-4 text-right">{w.exceptions}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Panel>
      <p className="mt-3 text-[11px] text-muted-foreground">Billing and revenue metrics are not tracked: plan fees are not configured in this release.</p>
    </>
  );
}

async function Team() {
  const staff = (await getStaff())!;
  const rows = await listStaff(staff);
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <Panel title="FinanceOS team" description={staff.scope === "demo" ? "Demo-scoped staff: they can only reach fictional demo businesses." : undefined} bodyClassName="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Person</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Scope</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="pr-4 text-right" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="pl-4">
                  <div>{r.user?.full_name ?? r.invited_email}</div>
                  <div className="text-[11px] text-muted-foreground">{r.user?.email ?? r.invited_email}</div>
                </TableCell>
                <TableCell className="capitalize">{r.role === "admin" ? "Administrator" : "Operator"}</TableCell>
                <TableCell className="text-xs">{r.scope === "demo" ? "Demo only" : "All clients"}</TableCell>
                <TableCell>
                  <StateBadge status={r.status} />
                </TableCell>
                <TableCell className="pr-4 text-right">{r.user_id !== staff.user_id ? <StaffStatusButton id={r.id} status={r.status} /> : <span className="text-[11px] text-muted-foreground">You</span>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Panel>
      <Panel title="Add a team member" description="Operators handle exceptions for the clients assigned to them. Administrators manage clients, staff and tax rules.">
        <InviteStaffForm />
      </Panel>
    </div>
  );
}

async function Plans() {
  const plans = await listPlans();
  return (
    <>
      <div className="grid gap-4 lg:grid-cols-3">
        {plans.map((p) => (
          <Panel key={p.id} title={p.name} description={p.description ?? undefined}>
            <ul className="space-y-0.5 text-xs">
              {p.inclusions.map((i) => (
                <li key={i}>✓ {i}</li>
              ))}
              {p.exclusions.map((i) => (
                <li key={i} className="text-muted-foreground">
                  ✕ {i}
                </li>
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <StatusBadge tone={p.close_requires_ca_review ? "info" : "neutral"} dot={false}>
                {p.close_requires_ca_review ? "CA review of every close" : "No CA review of closes"}
              </StatusBadge>
              <StatusBadge tone="neutral" dot={false}>
                {p.monthly_fee === null ? "Fee not configured" : `₹${p.monthly_fee}/month`}
              </StatusBadge>
            </div>
          </Panel>
        ))}
      </div>
      <Panel className="mt-6" title="Compliance templates" description={STATUTORY_DISCLAIMER} bodyClassName="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Form</TableHead>
              <TableHead>Obligation</TableHead>
              <TableHead>Applies to</TableHead>
              <TableHead className="pr-4">Authority · last reviewed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {COMPLIANCE_RULES.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="pl-4 font-medium">{r.form}</TableCell>
                <TableCell>{r.title}</TableCell>
                <TableCell className="text-xs">{r.appliesTo}</TableCell>
                <TableCell className="pr-4 text-xs">
                  {r.authority} · {formatDate(r.lastReviewed)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Panel>
    </>
  );
}

async function Audit() {
  const p = await staffPortfolio();
  const ids = p.empty ? [] : p.businesses.map((b) => b.id);
  const admin = getAdminStore();
  const logs = ids.length ? await admin.list("audit_logs", { where: [["business_id", "in", ids]], order: [["created_at", "desc"]], limit: 100 }) : [];
  const platform = await admin.list("audit_logs", { where: [["business_id", "is", null]], order: [["created_at", "desc"]], limit: 30 });
  const all = [...logs, ...platform].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 120);
  const actorIds = [...new Set(all.map((l) => l.actor_id).filter(Boolean))] as string[];
  const users = actorIds.length ? await admin.list("users", { where: [["id", "in", actorIds]] }) : [];
  const name = (id: string | null) => (id ? (users.find((u) => u.id === id)?.full_name ?? users.find((u) => u.id === id)?.email ?? "—") : "System");
  const biz = (id: string | null) => (id ? (p.empty ? "—" : (p.businesses.find((b) => b.id === id)?.name ?? "—")) : "Platform");
  return (
    <Panel title="Audit log" description="Append-only. The most recent 120 events across your clients and platform configuration." bodyClassName="p-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">When</TableHead>
            <TableHead>Client</TableHead>
            <TableHead>Who</TableHead>
            <TableHead className="pr-4">What</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {all.map((l) => (
            <TableRow key={l.id}>
              <TableCell className="pl-4 text-xs whitespace-nowrap">{formatDateTime(l.created_at)}</TableCell>
              <TableCell className="text-xs">{biz(l.business_id)}</TableCell>
              <TableCell className="text-xs">
                {name(l.actor_id)}
                {l.actor_type !== "user" ? <span className="text-muted-foreground"> ({l.actor_type})</span> : null}
              </TableCell>
              <TableCell className="pr-4 text-xs">
                <code className="mr-1.5 text-[10px] text-muted-foreground">{l.action}</code>
                {l.summary}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}
