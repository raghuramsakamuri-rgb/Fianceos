import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { Amount, KeyValue, PageHeader, PageSkeleton, Panel, StateBadge, SyntheticTag } from "@/components/app/primitives";
import { TaxResultView } from "@/components/app/tax-result";
import { PermissionError, requireContextFor } from "@/lib/auth/context";
import { getUserStore } from "@/lib/auth/session";
import { REVIEW_STATUS_LABELS, SUBJECT_LABELS, canDecide, reviewDetail } from "@/lib/services/reviews";
import { evaluateClose } from "@/lib/services/close";
import { ESTIMATE_STATUS_LABELS } from "@/lib/services/tax";
import type { TaxResult } from "@/lib/tax/engine";
import { formatDateTime, monthLabel } from "@/lib/dates";
import { CommentForm, DecisionPanel } from "./review-client";

export const metadata: Metadata = { title: "Review" };

export default function ReviewPage(props: PageProps<"/reviews/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <Review params={props.params} />
    </Suspense>
  );
}

async function Review({ params }: { params: PageProps<"/reviews/[id]">["params"] }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  // Find the review through the caller's own store (RLS in Supabase), then confirm access to its business.
  const row = await (await getUserStore()).getById("review_requests", id);
  if (!row) notFound();
  let ctx;
  try {
    ctx = await requireContextFor(row.business_id, "view");
  } catch (e) {
    if (e instanceof PermissionError) notFound();
    throw e;
  }
  // A CA from another firm never sees a review addressed elsewhere.
  if (ctx.via === "ca" && ctx.caFirm?.id !== row.ca_firm_id) notFound();
  const d = await reviewDetail(ctx, id);
  const r = d.review;
  const decide = canDecide(ctx, r);
  const isMember = ctx.via === "member";

  let subject: React.ReactNode = null;
  let canApprove = true;
  if (r.subject_type === "tax_estimate") {
    const est = await ctx.db.getById("tax_estimates", r.subject_id);
    if (est) {
      const result = est.result as unknown as TaxResult;
      canApprove = result?.status === "computed";
      subject = (
        <Panel title={`Advance-tax estimate ${est.tax_year} · revision ${est.revision}`} action={<StateBadge status={est.status} label={ESTIMATE_STATUS_LABELS[est.status]} />}>
          {result ? <TaxResultView result={result} status={est.status} /> : <p className="text-sm text-muted-foreground">Not computed.</p>}
        </Panel>
      );
    }
  } else {
    const close = await ctx.db.getById("monthly_closes", r.subject_id);
    if (close) {
      const ev = await evaluateClose(ctx, close.id);
      const snap = (r.snapshot ?? {}) as Record<string, number | string>;
      const last = new Date(Date.UTC(Number(close.period.slice(0, 4)), Number(close.period.slice(5)), 0)).getUTCDate();
      const range = `from=${close.period}-01&to=${close.period}-${last}`;
      subject = (
        <Panel title={`${monthLabel(close.period, true)} close`} description="Figures as submitted. Each links to the report built from the posted entries.">
          <div className="grid gap-3 sm:grid-cols-3">
            {(
              [
                ["Revenue", snap.revenue, `/reports?tab=pnl&${range}`],
                ["Expenses", snap.expenses, `/reports?tab=pnl&${range}`],
                ["Net profit", snap.netProfit, `/reports?tab=pnl&${range}`],
              ] as const
            ).map(([l, v, href]) => (
              <Link key={l} href={href} className="rounded-lg border p-3 hover:border-brand/50">
                <div className="text-[11px] text-muted-foreground">{l}</div>
                <div className="num mt-1 font-semibold text-navy">
                  <Amount value={Number(v ?? 0)} currency />
                </div>
              </Link>
            ))}
          </div>
          <ol className="mt-4 divide-y text-sm">
            {ev.steps.map((s) => (
              <li key={s.key} className="flex items-center justify-between gap-3 py-1.5">
                <span>
                  <span className="num text-muted-foreground">{s.step}.</span> {s.title}
                  {s.task.note ? <span className="ml-1 text-[11px] text-muted-foreground">— {s.task.note}</span> : null}
                </span>
                <StateBadge status={s.state === "done" ? "completed" : s.state} label={s.state === "done" ? "Done" : s.state === "not_applicable" ? "N/A" : "Pending"} />
              </li>
            ))}
          </ol>
          <p className="mt-3 text-[11px] text-muted-foreground">Figures fingerprint {String(snap.hash ?? "—")}. If the books change after submission, the month cannot be closed until it is re-submitted.</p>
        </Panel>
      );
    }
  }

  return (
    <>
      <Link href={ctx.via === "ca" ? "/ca-portal?tab=reviews" : r.subject_type === "tax_estimate" ? "/compliance?tab=tax" : "/close"} className="mb-3 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-navy">
        <ChevronLeft className="size-3.5" /> Back
      </Link>
      <PageHeader
        eyebrow={`${SUBJECT_LABELS[r.subject_type]} · ${ctx.business.name}`}
        title={r.title}
        description={
          <span className="flex items-center gap-2">
            <StateBadge status={r.status} label={REVIEW_STATUS_LABELS[r.status]} />
            {ctx.business.is_demo ? <SyntheticTag /> : null}
          </span>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="space-y-4">{subject}</div>
        <div className="space-y-4">
          <Panel title="Review">
            <KeyValue label="Addressed to">{d.firm?.name ?? "—"}</KeyValue>
            <KeyValue label="Requested by">{d.requesterName ?? "—"}</KeyValue>
            <KeyValue label="Requested">{formatDateTime(r.created_at)}</KeyValue>
            {r.decided_at ? (
              <>
                <KeyValue label="Decided by">{d.deciderName ?? "—"}</KeyValue>
                <KeyValue label="Decided">{formatDateTime(r.decided_at)}</KeyValue>
              </>
            ) : null}
            {decide ? (
              <div className="mt-3 border-t pt-3">
                <DecisionPanel businessId={ctx.business.id} reviewId={r.id} canApprove={canApprove} />
                {!canApprove ? <p className="mt-2 text-[11px] text-muted-foreground">This estimate needs professional input before it can be approved — request changes with what is needed.</p> : null}
              </div>
            ) : r.status === "pending" ? (
              <p className="mt-3 text-xs text-muted-foreground">Waiting for {d.firm?.name ?? "the CA partner"} to decide.</p>
            ) : null}
          </Panel>
          {!isMember ? (
            <Panel title="Comments" description="Between the FinanceOS team and the CA partner">
              <ul className="mb-3 space-y-3">
                {d.comments.map((c) => (
                  <li key={c.id} className="text-sm">
                    <div className="text-[11px] text-muted-foreground">
                      <strong className="text-foreground">{c.authorName}</strong> · {c.author_role === "ca" ? "CA" : "FinanceOS"} · {formatDateTime(c.created_at)}
                      {c.anchor ? <span className="ml-1 rounded bg-secondary px-1">{c.anchor}</span> : null}
                    </div>
                    <p className="mt-0.5 whitespace-pre-wrap">{c.body}</p>
                  </li>
                ))}
                {!d.comments.length ? <li className="text-xs text-muted-foreground">No comments yet.</li> : null}
              </ul>
              <CommentForm businessId={ctx.business.id} reviewId={r.id} />
            </Panel>
          ) : r.decision_comment ? (
            <Panel title="Reviewer's note">
              <p className="text-sm whitespace-pre-wrap">{r.decision_comment}</p>
            </Panel>
          ) : null}
          <Panel title="Review history" description="Every submission of this item">
            <ul className="space-y-1.5 text-xs">
              {d.history.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-2">
                  <Link href={`/reviews/${h.id}`} className={h.id === r.id ? "font-medium text-navy" : "text-brand hover:underline"}>
                    {formatDateTime(h.created_at)}
                  </Link>
                  <StateBadge status={h.status} label={REVIEW_STATUS_LABELS[h.status]} />
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </>
  );
}
