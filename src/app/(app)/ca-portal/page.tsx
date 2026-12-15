import { getStaff } from "@/lib/auth/staff";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { Suspense } from "react";
import { Check, Landmark, Users } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { Amount, EmptyState, Money, PageHeader, PageSkeleton, Panel, StatusBadge, StateBadge } from "@/components/app/primitives";
import { requireUser } from "@/lib/auth/context";
import { clientSummaries, firmDocumentRequests, listFirmMembers, myFirms, reviewQueue } from "@/lib/services/ca";
import { getAdminStore } from "@/lib/auth/session";
import { ACCESS_LEVEL_LABELS, ROLE_LABELS } from "@/lib/auth/permissions";
import { diffDays, formatDate, formatDateTime, todayISO } from "@/lib/dates";
import { formatEntryNumber } from "@/lib/services/accounting";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { REVIEW_STATUS_LABELS, SUBJECT_LABELS, firmReviews } from "@/lib/services/reviews";
import { CopyCode, CreateFirmCard, DocRequestForm, InviteFirmMemberForm, OpenClientButton, QueueActions, RequestAccessForm } from "./ca-client";

export const metadata: Metadata = { title: "CA Review" };

export default function CaPortalPage() {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <CaPortal />
    </Suspense>
  );
}

type Health = "good" | "attention" | "urgent";
const HEALTH: Record<Health, { label: string; dot: string; text: string }> = {
  good: { label: "On track", dot: "bg-success", text: "text-success" },
  attention: { label: "Needs work", dot: "bg-warning", text: "text-[#a86a10]" },
  urgent: { label: "Urgent", dot: "bg-danger", text: "text-danger" },
};

async function CaPortal() {
  const user = await requireUser();
  const firms = await myFirms(user);
  if (!firms.length) {
    // Staff reach CA reviews through Service Operations; the "create a firm" offer is for CA partners.
    if (await getStaff()) redirect("/operations?denied=ca-portal");
    return (
      <>
        <PageHeader title="CA portal" description="Manage multiple client businesses from one dashboard." />
        <CreateFirmCard email={user.email} />
      </>
    );
  }
  const { firm, membership } = firms[0];
  const isAdmin = membership.role === "firm_admin";
  const [{ summaries, requests }, queue, members, docRequests, reviews] = await Promise.all([
    clientSummaries(user, firm.id),
    reviewQueue(user, firm.id),
    listFirmMembers(user, firm.id),
    firmDocumentRequests(user, firm.id),
    firmReviews(user, firm.id),
  ]);
  const pendingReviews = reviews.filter((r) => r.review.status === "pending");
  const requestedBusinesses = requests.length ? await getAdminStore().list("businesses", { where: [["id", "in", requests.map((r) => r.business_id)]] }) : [];
  const today = todayISO();

  const health = (s: (typeof summaries)[number]): Health =>
    s.overdueTasks > 0 ? "urgent" : s.pendingDocuments + s.pendingEntries + s.unmatchedBank > 0 || (s.nextTask && diffDays(s.nextTask.due_date, today) <= 7) ? "attention" : "good";

  // One prioritised work queue across clients: overdue compliance → due this week → documents → bank.
  type Work = { key: string; businessId: string; client: string; priority: number; title: string; detail: string; next: string; cta: string };
  const work: Work[] = [];
  for (const s of summaries) {
    const name = s.business.name;
    if (s.overdueTasks) work.push({ key: `${s.business.id}-tasks`, businessId: s.business.id, client: name, priority: 0, title: `${s.overdueTasks} overdue compliance task${s.overdueTasks === 1 ? "" : "s"}`, detail: "Past the due date", next: "/compliance", cta: "Open" });
    if (s.nextTask && diffDays(s.nextTask.due_date, today) <= 7) work.push({ key: `${s.business.id}-next`, businessId: s.business.id, client: name, priority: 1, title: s.nextTask.title, detail: `Due ${formatDate(s.nextTask.due_date)}`, next: "/compliance", cta: "Prepare" });
    if (s.pendingDocuments) work.push({ key: `${s.business.id}-docs`, businessId: s.business.id, client: name, priority: 2, title: `${s.pendingDocuments} document${s.pendingDocuments === 1 ? "" : "s"} to review`, detail: "Extracted and waiting for a reviewer", next: "/documents", cta: "Review" });
    if (s.unmatchedBank) work.push({ key: `${s.business.id}-bank`, businessId: s.business.id, client: name, priority: 3, title: `${s.unmatchedBank} bank line${s.unmatchedBank === 1 ? "" : "s"} to reconcile`, detail: s.reconciliationProgress !== null ? `${s.reconciliationProgress}% reconciled` : "", next: "/reconciliation?view=unmatched", cta: "Reconcile" });
  }
  work.sort((a, b) => a.priority - b.priority);
  const urgent = summaries.filter((s) => health(s) === "urgent").length;
  const attention = summaries.filter((s) => health(s) === "attention").length;

  return (
    <>
      <PageHeader
        eyebrow={
          <span className="flex items-center gap-1.5">
            <Landmark className="size-3.5" /> {ROLE_LABELS[membership.role]} · CA Review
          </span>
        }
        title={firm.name}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            Clients grant your firm access with this code in Settings → CA access: <CopyCode code={firm.firm_code} />
          </span>
        }
      />

      {/* Where do I stand: the portfolio at a glance */}
      <dl className="grid grid-cols-2 divide-x divide-y rounded-xl border bg-card shadow-[0_1px_2px_rgba(16,24,40,0.04)] sm:divide-y-0 lg:grid-cols-4">
        {[
          { label: "Active clients", value: summaries.length, note: `${requests.length} access request${requests.length === 1 ? "" : "s"} pending`, tone: "text-navy" },
          { label: "Urgent", value: urgent, note: "clients with overdue compliance", tone: urgent ? "text-danger" : "text-navy" },
          { label: "Need work", value: attention, note: "clients with open items", tone: attention ? "text-[#a86a10]" : "text-navy" },
          { label: "Open work items", value: queue.length + work.length, note: `${queue.length} entr${queue.length === 1 ? "y" : "ies"} awaiting approval`, tone: "text-navy" },
        ].map((k) => (
          <div key={k.label} className="px-5 py-4">
            <dt className="text-[12px] text-muted-foreground">{k.label}</dt>
            <dd className={cn("num mt-1 text-[24px] leading-7 font-semibold", k.tone)}>{k.value}</dd>
            <div className="mt-0.5 text-[11px] text-muted-foreground">{k.note}</div>
          </div>
        ))}
      </dl>

      {/* Professional reviews requested by the FinanceOS team */}
      <Panel
        className="mt-6"
        title={<span id="reviews">Reviews requested</span>}
        description="Monthly closes and advance-tax drafts prepared by FinanceOS for your sign-off. Your decision is recorded with your name, firm and time."
        action={<span className="num text-xs text-muted-foreground">{pendingReviews.length} awaiting you</span>}
        bodyClassName="p-0"
      >
        {reviews.length ? (
          <ul className="divide-y">
            {reviews.slice(0, 12).map(({ review: r, business: b }) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <Link href={`/reviews/${r.id}`} className="truncate text-[13px] font-medium text-navy hover:text-brand">
                    {r.title}
                  </Link>
                  <div className="text-meta">
                    {b.name} · {SUBJECT_LABELS[r.subject_type]} · requested {formatDateTime(r.created_at)}
                  </div>
                </div>
                <StateBadge status={r.status} label={REVIEW_STATUS_LABELS[r.status]} />
                <Link href={`/reviews/${r.id}`} className="text-xs font-medium text-brand hover:underline">
                  {r.status === "pending" ? "Review →" : "View →"}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 py-6 text-[13px] text-muted-foreground">No reviews have been requested from your firm.</p>
        )}
      </Panel>

      {/* What needs me */}
      <div className="mt-6 grid gap-4 xl:grid-cols-[1.25fr_1fr] [&>*]:min-w-0">
        <Panel title="Approvals across clients" description="Entries prepared by the Accounting Agent or client staff. Approve to post, or reject with a reason." bodyClassName="p-0">
          {queue.length ? (
            <ul className="divide-y">
              {queue.map((q) => (
                <li key={q.entry.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-navy">{q.entry.description}</div>
                    <div className="text-meta">
                      {q.business.name} · {formatEntryNumber(q.entry.entry_number)} · {formatDate(q.entry.entry_date)}
                      {q.entry.ai_suggested ? " · AI-prepared" : ""}
                    </div>
                  </div>
                  <Amount value={q.total} className="text-[13px] font-semibold text-navy" />
                  <QueueActions businessId={q.business.id} entryId={q.entry.id} />
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex items-center gap-3 px-4 py-6 text-[13px] text-muted-foreground">
              <span className="flex size-8 items-center justify-center rounded-full bg-success-soft">
                <Check className="size-4 text-success" />
              </span>
              No entries are waiting for approval.
            </div>
          )}
        </Panel>

        <Panel title="Work queue" description="Everything else that needs the firm, most urgent first." bodyClassName="p-0">
          {work.length ? (
            <ul className="divide-y">
              {work.slice(0, 10).map((w) => (
                <li key={w.key} className="flex items-center gap-3 px-4 py-3">
                  <span className={cn("size-2 shrink-0 rounded-full", w.priority === 0 ? "bg-danger" : w.priority === 1 ? "bg-warning" : "bg-brand")} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] text-navy">{w.title}</div>
                    <div className="truncate text-meta">
                      {w.client}
                      {w.detail ? ` · ${w.detail}` : ""}
                    </div>
                  </div>
                  <OpenClientButton businessId={w.businessId} next={w.next} label={w.cta} variant="ghost" />
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-6 text-[13px] text-muted-foreground">Nothing outstanding across your clients.</p>
          )}
        </Panel>
      </div>

      {/* Detail: client health */}
      <div className="mt-6 mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-navy">Clients</h2>
        <span className="text-[12px] text-muted-foreground">Only businesses that explicitly granted your firm access</span>
      </div>
      {summaries.length === 0 ? (
        <Panel>
          <EmptyState icon={<Users className="size-5" />} title="No clients yet" description="Request access by business email below, or share your firm code with clients." />
        </Panel>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3 [&>*]:min-w-0">
          {summaries.map((s) => {
            const h = HEALTH[health(s)];
            return (
              <article key={s.business.id} className="flex flex-col rounded-xl border bg-card shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
                <header className="flex items-start justify-between gap-3 border-b px-4 py-3">
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-semibold text-navy">{s.business.name}</div>
                    <div className="truncate text-meta">
                      {s.business.gstin ?? "No GSTIN"} · {ACCESS_LEVEL_LABELS[s.access.access_level]}
                      {s.business.is_demo ? " · synthetic demo" : ""}
                    </div>
                  </div>
                  <span className={cn("inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium", h.text)}>
                    <span className={cn("size-2 rounded-full", h.dot)} /> {h.label}
                  </span>
                </header>
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-3 text-[12px]">
                  <div>
                    <div className="text-muted-foreground">Revenue · {s.fyLabel}</div>
                    <Money value={s.revenueFy} compact className="text-[15px] font-semibold text-navy" />
                  </div>
                  <div>
                    <div className="text-muted-foreground">Net profit · {s.fyLabel}</div>
                    <Money value={s.netProfitFy} compact className={cn("text-[15px] font-semibold", s.netProfitFy < 0 ? "text-danger" : "text-navy")} />
                  </div>
                  <div>
                    <div className="text-muted-foreground">To review</div>
                    <div className="num font-medium text-navy">
                      {s.pendingDocuments} doc{s.pendingDocuments === 1 ? "" : "s"} · {s.pendingEntries} entr{s.pendingEntries === 1 ? "y" : "ies"}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Compliance</div>
                    <div className={cn("font-medium", s.overdueTasks ? "text-danger" : "text-navy")}>
                      {s.overdueTasks ? `${s.overdueTasks} overdue` : s.nextTask ? `Next due ${formatDate(s.nextTask.due_date).slice(0, 6)}` : "Nothing due"}
                    </div>
                  </div>
                  <div className="col-span-2">
                    <div className="flex justify-between text-muted-foreground">
                      <span>Bank reconciliation</span>
                      <span className="num">{s.reconciliationProgress === null ? "No statement" : `${s.reconciliationProgress}%`}</span>
                    </div>
                    {s.reconciliationProgress !== null ? <Progress value={s.reconciliationProgress} className="mt-1.5" /> : null}
                  </div>
                </div>
                <footer className="mt-auto flex items-center justify-between border-t px-4 py-2.5">
                  <span className="text-meta">{s.lastActivity ? `Active ${formatDateTime(s.lastActivity)}` : "No activity yet"}</span>
                  <OpenClientButton businessId={s.business.id} label="Open books" />
                </footer>
              </article>
            );
          })}
        </div>
      )}

      {/* Firm administration */}
      <div className="mt-6 grid gap-4 xl:grid-cols-3 [&>*]:min-w-0">
        <Panel title="Request access to a client" description="The business owner approves before you can see anything.">
          <RequestAccessForm firmId={firm.id} />
          {requests.length ? (
            <ul className="mt-3 space-y-1.5 border-t pt-3 text-xs">
              {requests.map((r) => (
                <li key={r.id} className="flex justify-between gap-2">
                  <span className="truncate">{requestedBusinesses.find((b) => b.id === r.business_id)?.name ?? "Business"}</span>
                  <StateBadge status="requested" label="Awaiting approval" />
                </li>
              ))}
            </ul>
          ) : null}
        </Panel>
        {summaries.length && membership.role !== "reviewer" ? (
          <Panel title="Request documents" description="The client is notified and sees the request in Documents.">
            <DocRequestForm firmId={firm.id} clients={summaries.map((s) => ({ id: s.business.id, name: s.business.name }))} today={today} />
            {docRequests.length ? (
              <ul className="mt-3 space-y-1.5 border-t pt-3 text-xs">
                {docRequests.slice(0, 6).map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2">
                    <span className="truncate">
                      {summaries.find((s) => s.business.id === r.business_id)?.business.name}: {r.title}
                    </span>
                    <StateBadge status={r.status} />
                  </li>
                ))}
              </ul>
            ) : null}
          </Panel>
        ) : null}
        <Panel title="Team" description="Firm Admins manage the team; Accountants prepare and approve; Reviewers approve only.">
          <ul className="divide-y">
            {members.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-2 py-2 text-[13px]">
                <span className="min-w-0">
                  <span className="block truncate text-navy">{m.user?.full_name ?? m.invited_email}</span>
                  <span className="block truncate text-meta">{m.user?.email ?? "Invitation pending"}</span>
                </span>
                <StatusBadge tone={m.status === "active" ? "neutral" : "info"} dot={false}>
                  {ROLE_LABELS[m.role]}
                  {m.status === "invited" ? " · invited" : ""}
                </StatusBadge>
              </li>
            ))}
          </ul>
          {isAdmin ? (
            <div className="mt-3">
              <InviteFirmMemberForm firmId={firm.id} />
            </div>
          ) : null}
        </Panel>
      </div>
    </>
  );
}
