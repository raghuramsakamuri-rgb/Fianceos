import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { Amount, KeyValue, PageHeader, PageSkeleton, Panel, StateBadge, StatusBadge } from "@/components/app/primitives";
import { TaxResultView } from "@/components/app/tax-result";
import { requirePageContext } from "@/lib/auth/context";
import { getAdminStore } from "@/lib/auth/session";
import { ESTIMATE_STATUS_LABELS, getEstimate } from "@/lib/services/tax";
import { REVIEW_STATUS_LABELS } from "@/lib/services/reviews";
import { getEngagement, ServiceError } from "@/lib/services/engagements";
import { ENTITY_LABELS, RULE_REGIMES } from "@/lib/tax/rules";
import type { TaxResult } from "@/lib/tax/engine";
import { formatDateTime } from "@/lib/dates";
import { EstimateActions } from "../../tax-client";

export const metadata: Metadata = { title: "Advance-tax working" };

export default function EstimatePage(props: PageProps<"/compliance/tax/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <Estimate params={props.params} />
    </Suspense>
  );
}

async function Estimate({ params }: { params: PageProps<"/compliance/tax/[id]">["params"] }) {
  const ctx = await requirePageContext();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  let est;
  try {
    est = await getEstimate(ctx, id);
  } catch (e) {
    if (e instanceof ServiceError) notFound();
    throw e;
  }
  const result = est.result as unknown as TaxResult | null;
  const inputs = est.inputs as Record<string, unknown> & { adjustments?: { label: string; kind: string; amount: number }[]; notes?: string | null; profit_basis?: string };
  const admin = getAdminStore();
  const [review, preparer, approver, engagement] = await Promise.all([
    est.review_id ? ctx.db.getById("review_requests", est.review_id) : null,
    admin.getById("users", est.prepared_by),
    est.approved_by ? admin.getById("users", est.approved_by) : null,
    getEngagement(ctx.db, ctx.business.id),
  ]);
  const regimeLabel = RULE_REGIMES[est.entity_category]?.find((r) => r.value === est.regime)?.label ?? "Not confirmed";
  const basisLabel = { operator_estimate: "Estimate entered by the preparer", annualised_books: "Books to date, annualised", books_to_date: "Books to date" }[inputs.profit_basis ?? ""] ?? "—";
  return (
    <>
      <Link href="/compliance?tab=tax" className="mb-3 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-navy">
        <ChevronLeft className="size-3.5" /> Advance tax
      </Link>
      <PageHeader
        eyebrow={ctx.business.name}
        title={`Advance-tax working · ${est.tax_year}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            Revision {est.revision} <StateBadge status={est.status} label={ESTIMATE_STATUS_LABELS[est.status]} />
            {est.is_synthetic ? <StatusBadge tone="warning" dot={false}>Fictional demo data</StatusBadge> : null}
          </span>
        }
        actions={ctx.can("edit") && ctx.via !== "member" ? <EstimateActions id={est.id} status={est.status} canSubmit={!!engagement?.assigned_ca_firm_id} /> : null}
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Panel title="Computation">{result ? <TaxResultView result={result} status={est.status} /> : <p className="text-sm text-muted-foreground">Not computed.</p>}</Panel>
        <div className="space-y-4">
          <Panel title="Inputs">
            <KeyValue label="Entity">{ENTITY_LABELS[est.entity_category]}</KeyValue>
            <KeyValue label="Regime">{regimeLabel}</KeyValue>
            <KeyValue label="Profit basis">{basisLabel}</KeyValue>
            <KeyValue label="Other income">
              <Amount value={Number(inputs.other_income ?? 0)} currency />
            </KeyValue>
            <KeyValue label="Turnover (rate test)">{inputs.turnover === null || inputs.turnover === undefined ? "Not given" : <Amount value={Number(inputs.turnover)} currency />}</KeyValue>
            {inputs.adjustments?.map((a, i) => (
              <KeyValue key={i} label={`${a.kind === "addition" ? "Add" : "Deduct"}: ${a.label}`}>
                <Amount value={a.amount} currency />
              </KeyValue>
            ))}
            {inputs.notes ? <p className="mt-2 rounded bg-secondary/50 p-2 text-xs">{inputs.notes}</p> : null}
          </Panel>
          <Panel title="Record">
            <KeyValue label="Prepared by">{preparer?.full_name ?? preparer?.email ?? "—"}</KeyValue>
            <KeyValue label="Computed">{est.computed_at ? formatDateTime(est.computed_at) : "—"}</KeyValue>
            <KeyValue label="Engine">{est.engine_version ?? "—"}</KeyValue>
            <KeyValue label="Inputs fingerprint">
              <code className="text-[11px]">{String(inputs.inputs_hash ?? "—")}</code>
            </KeyValue>
            {review ? (
              <KeyValue label="CA review">
                <Link href={`/reviews/${review.id}`} className="hover:text-brand">
                  <StateBadge status={review.status} label={REVIEW_STATUS_LABELS[review.status]} />
                </Link>
              </KeyValue>
            ) : null}
            {est.approved_at ? (
              <KeyValue label="Approved">
                {approver?.full_name ?? "—"} · {formatDateTime(est.approved_at)}
              </KeyValue>
            ) : null}
          </Panel>
        </div>
      </div>
    </>
  );
}
