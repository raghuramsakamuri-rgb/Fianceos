import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Circle, Lock, MinusCircle } from "lucide-react";
import { EmptyState, PageHeader, PageSkeleton, Panel, StateBadge } from "@/components/app/primitives";
import { requirePageContext } from "@/lib/auth/context";
import { CLOSE_STATUS_LABELS, evaluateClose, listCloses } from "@/lib/services/close";
import { REVIEW_STATUS_LABELS } from "@/lib/services/reviews";
import { formatDateTime, monthLabel, parseISODate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { CloseMonthButton, ManualStepControl, ReopenButton, StartCloseForm, SubmitCloseButton } from "./close-client";

export const metadata: Metadata = { title: "Monthly close" };

export default function ClosePage(props: PageProps<"/close">) {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <Close searchParams={props.searchParams} />
    </Suspense>
  );
}

function previousPeriod(today: string) {
  const { y, m } = parseISODate(today);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

async function Close({ searchParams }: { searchParams: PageProps<"/close">["searchParams"] }) {
  const ctx = await requirePageContext();
  const sp = await searchParams;
  const closes = (await listCloses(ctx)).map((x) => ({ ...x.close, pct: x.pct }));
  const wanted = typeof sp.period === "string" ? sp.period : null;
  const selected = closes.find((c) => c.period === wanted) ?? closes[0] ?? null;
  const ev = selected ? await evaluateClose(ctx, selected.id) : null;
  const isMember = ctx.via === "member";
  const canEdit = ctx.can("edit") && ctx.via !== "ca";
  const prev = previousPeriod(ctx.today);
  const hasPrev = closes.some((c) => c.period === prev);

  return (
    <>
      <PageHeader
        eyebrow={ctx.business.name}
        title={isMember ? "Monthly bookkeeping" : "Monthly close"}
        description={
          isMember
            ? "Where your books are for each month. A month is closed only after every check passes and, where your plan requires it, your CA approves."
            : "Twelve steps per month. Automatic steps are re-checked against the records every time this page loads; a month cannot be closed while any mandatory step is unresolved."
        }
        actions={canEdit ? <StartCloseForm defaultPeriod={hasPrev ? ctx.today.slice(0, 7) : prev} max={ctx.today.slice(0, 7)} /> : null}
      />
      {!ev ? (
        <Panel>
          <EmptyState title="No month has been started" description={canEdit ? "Start the close for last month to see the checklist." : "Your FinanceOS team starts each month's close."} />
        </Panel>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
          <Panel title="Months" bodyClassName="p-1.5">
            <ul className="space-y-0.5">
              {closes.map((c) => (
                <li key={c.id}>
                  <Link href={`/close?period=${c.period}`} className={cn("flex items-center justify-between rounded-md px-2.5 py-2 text-sm", c.id === selected!.id ? "bg-secondary font-medium text-navy" : "text-muted-foreground hover:bg-secondary/60")}>
                    {monthLabel(c.period)}
                    <span className="num text-[11px]">{c.status === "closed" ? <Lock className="size-3.5 text-success" /> : `${c.pct}%`}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
          <div className="space-y-4">
            <div className="rounded-xl border bg-card p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-semibold text-navy">{monthLabel(ev.close.period, true)}</h2>
                    <StateBadge status={ev.close.status} label={CLOSE_STATUS_LABELS[ev.close.status]} />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {ev.close.requires_ca_review ? "CA review required by the service plan" : "No CA review required"}
                    {ev.close.assigned_to ? ` · owner: ${ev.nameOf[ev.close.assigned_to] ?? "—"}` : ""}
                    {ev.close.closed_at ? ` · closed ${formatDateTime(ev.close.closed_at)} by ${ev.nameOf[ev.close.closed_by ?? ""] ?? "—"}` : ""}
                  </p>
                  {ev.close.reopened_reason && ev.close.status !== "closed" ? <p className="mt-1 text-xs text-[#8a5a12]">Reopened: {ev.close.reopened_reason}</p> : null}
                </div>
                <div className="flex items-center gap-2">
                  {canEdit && (ev.close.status === "open" || ev.close.status === "changes_requested") ? <SubmitCloseButton closeId={ev.close.id} disabled={ev.issues.length > 0} needsCa={ev.close.requires_ca_review} /> : null}
                  {ctx.can("approve") && ctx.via !== "ca" && ev.close.status === "in_review" && (!ev.close.requires_ca_review || ev.review?.status === "approved") ? <CloseMonthButton closeId={ev.close.id} label={monthLabel(ev.close.period, true)} /> : null}
                  {ctx.role === "staff_admin" && ev.close.status === "closed" ? <ReopenButton closeId={ev.close.id} /> : null}
                </div>
              </div>
              <div className="mt-4 flex items-center gap-3">
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-secondary">
                  <div className={cn("h-full rounded-full", ev.close.status === "closed" ? "bg-success" : "bg-brand")} style={{ width: `${ev.pct}%` }} />
                </div>
                <span className="num text-sm font-medium text-navy">
                  {ev.resolved}/{ev.total} · {ev.pct}%
                </span>
              </div>
              {ev.close.snapshot ? (
                <div className="mt-4 grid gap-3 rounded-lg bg-secondary/50 p-3 text-xs sm:grid-cols-4">
                  {(
                    [
                      ["Revenue", (ev.close.snapshot as Record<string, number>).revenue],
                      ["Expenses", (ev.close.snapshot as Record<string, number>).expenses],
                      ["Net profit", (ev.close.snapshot as Record<string, number>).netProfit],
                    ] as const
                  ).map(([l, v]) => (
                    <div key={l}>
                      <div className="text-muted-foreground">{l} (submitted)</div>
                      <Link href={`/reports?tab=pnl&from=${ev.close.period}-01&to=${ev.close.period}-${new Date(Date.UTC(Number(ev.close.period.slice(0, 4)), Number(ev.close.period.slice(5)), 0)).getUTCDate()}`} className="num font-semibold text-navy hover:text-brand">
                        ₹{Number(v ?? 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </Link>
                    </div>
                  ))}
                  <div>
                    <div className="text-muted-foreground">Figures fingerprint</div>
                    <code className="text-[11px]">{(ev.close.snapshot as Record<string, string>).hash}</code>
                  </div>
                </div>
              ) : null}
              {ev.review ? (
                <div className="mt-3 flex items-center justify-between rounded-lg border px-3 py-2 text-xs">
                  <span>
                    CA review: <StateBadge status={ev.review.status} label={REVIEW_STATUS_LABELS[ev.review.status]} />
                  </span>
                  <Link href={`/reviews/${ev.review.id}`} className="font-medium text-brand hover:underline">
                    Open review →
                  </Link>
                </div>
              ) : null}
            </div>

            {ev.issues.length && ev.close.status !== "closed" ? (
              <div className="rounded-xl border border-warning/40 bg-warning-soft/60 p-4 text-sm">
                <div className="mb-1.5 flex items-center gap-2 font-medium text-[#8a5a12]">
                  <AlertTriangle className="size-4" /> {ev.issues.length} issue{ev.issues.length === 1 ? "" : "s"} before this month can be submitted
                </div>
                <ul className="list-disc space-y-0.5 pl-6 text-xs text-[#8a5a12]">
                  {ev.issues.map((i) => (
                    <li key={i}>{i}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            <Panel title="Checklist" bodyClassName="p-0">
              <ol className="divide-y">
                {ev.steps.map((s) => (
                  <li key={s.key} className="grid gap-2 px-4 py-3 sm:grid-cols-[1fr_auto] sm:items-center">
                    <div className="flex items-start gap-3">
                      {s.state === "done" ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" /> : s.state === "not_applicable" ? <MinusCircle className="mt-0.5 size-4 shrink-0 text-muted-foreground" /> : <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground/50" />}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-navy">
                          <span className="num text-muted-foreground">{s.step}.</span> {s.title}
                          <span className="rounded bg-secondary px-1.5 text-[10px] font-normal text-muted-foreground">{s.check === "auto" ? "Automatic" : s.check === "manual" ? "Sign-off" : "Workflow"}</span>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {s.state === "not_applicable" ? "Not required by this client's plan" : s.auto ? (
                            <>
                              {s.auto.detail}
                              {s.auto.href && !s.auto.passed ? (
                                <Link href={s.auto.href} className="ml-1.5 text-brand hover:underline">
                                  Fix →
                                </Link>
                              ) : null}
                            </>
                          ) : (
                            s.help
                          )}
                        </div>
                        {s.task.completed_at ? (
                          <div className="mt-0.5 text-[11px] text-muted-foreground">
                            {ev.nameOf[s.task.completed_by ?? ""] ?? "—"} · {formatDateTime(s.task.completed_at)}
                            {s.task.note ? ` · ${s.task.note}` : ""}
                          </div>
                        ) : null}
                      </div>
                    </div>
                    <div className="sm:text-right">{s.check === "manual" && canEdit && (ev.close.status === "open" || ev.close.status === "changes_requested") ? <ManualStepControl taskId={s.task.id} done={s.state === "done"} step={s.title} /> : null}</div>
                  </li>
                ))}
              </ol>
            </Panel>
          </div>
        </div>
      )}
    </>
  );
}
