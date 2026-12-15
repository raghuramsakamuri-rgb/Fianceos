import Link from "next/link";
import { Amount, EmptyState, KeyValue, Panel, StateBadge, StatusBadge } from "@/components/app/primitives";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { BusinessContext } from "@/lib/auth/context";
import { getAdminStore } from "@/lib/auth/session";
import { ESTIMATE_STATUS_LABELS, gstSummary, listEstimates, recordedFigures, taxYearFor } from "@/lib/services/tax";
import { getEngagement } from "@/lib/services/engagements";
import { ENTITY_LABELS, RULE_REGIMES } from "@/lib/tax/rules";
import type { TaxResult } from "@/lib/tax/engine";
import { formatDate, monthLabel } from "@/lib/dates";
import { fromPaise, toPaise } from "@/lib/money";
import { CreditForm, CreditStatusButtons, NewEstimateForm, PaymentForm, VerifyPaymentButton } from "./tax-client";

function guessEntity(type: string | null) {
  const t = (type ?? "").toLowerCase();
  if (t.includes("company") || t.includes("private") || t.includes("public") || t.includes("one person")) return "domestic_company";
  if (t.includes("partnership") || t.includes("llp")) return "firm_llp";
  return "individual_huf";
}

export async function AdvanceTaxTab({ ctx }: { ctx: BusinessContext }) {
  const taxYear = taxYearFor(ctx.today, ctx.business.financial_year_start_month);
  const [estimates, figures, engagement] = await Promise.all([listEstimates(ctx), recordedFigures(ctx, taxYear), getEngagement(ctx.db, ctx.business.id)]);
  const current = estimates.find((e) => e.tax_year === taxYear && e.status !== "superseded") ?? null;
  const canPrepare = ctx.can("edit") && ctx.via !== "member";
  const result = current?.result as unknown as TaxResult | null;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="space-y-4">
        <Panel
          title={`Advance tax · tax year ${taxYear}`}
          description="Drafts are computed by a deterministic engine from a professionally approved rule version, then reviewed by your CA partner. If a rule is missing or unapproved, FinanceOS says so instead of estimating."
        >
          {current ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
              <div>
                <div className="flex items-center gap-2 text-sm font-medium text-navy">
                  Revision {current.revision} <StateBadge status={current.status} label={ESTIMATE_STATUS_LABELS[current.status]} />
                  {current.is_synthetic ? <StatusBadge tone="warning" dot={false}>Fictional demo</StatusBadge> : null}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  {result?.status === "computed" ? (
                    <>
                      {result.excess_paid ? <>Paid in excess <Amount value={result.excess_paid} currency /></> : <>Remaining liability <Amount value={result.remaining} currency /></>} · {result.rule.label}
                    </>
                  ) : (
                    "Professional review required — no figures produced"
                  )}
                </div>
              </div>
              <Link href={`/compliance/tax/${current.id}`} className="text-xs font-medium text-brand hover:underline">
                Open working →
              </Link>
            </div>
          ) : (
            <EmptyState title="No estimate for this tax year" description={canPrepare ? "Prepare a draft below." : "Your FinanceOS team prepares the advance-tax working and sends it to your CA for review."} />
          )}
        </Panel>
        {canPrepare ? (
          <Panel title={current ? "Prepare a new revision" : "Prepare a draft estimate"} description={!engagement?.assigned_ca_firm_id ? "No CA partner is assigned to this client: drafts can be prepared but not sent for review." : undefined}>
            <NewEstimateForm
              taxYear={taxYear}
              regimes={RULE_REGIMES}
              entityLabels={ENTITY_LABELS}
              defaultEntity={current?.entity_category ?? guessEntity(ctx.business.business_type)}
              figures={{ ytdProfit: figures.ytdProfit, annualisedProfit: figures.annualisedProfit, ytdRevenue: figures.ytdRevenue, monthsElapsed: figures.monthsElapsed }}
            />
          </Panel>
        ) : null}
      </div>
      <div className="space-y-4">
        <Panel title="Figures from your records" description={`Tax year to ${formatDate(figures.until)}`}>
          <KeyValue label="Profit in the books to date">
            <Link href={`/reports?tab=pnl&from=${figures.from}&to=${figures.until}`} className="hover:text-brand">
              <Amount value={figures.ytdProfit} currency />
            </Link>
          </KeyValue>
          <KeyValue label="Annualised profit">{figures.annualisedProfit === null ? "—" : <Amount value={figures.annualisedProfit} currency />}</KeyValue>
          <KeyValue label="Verified TDS/TCS credits">
            <Link href="/compliance?tab=payments" className="hover:text-brand">
              <Amount value={figures.verifiedCredits} currency />
            </Link>
          </KeyValue>
          <KeyValue label="Unverified credits (not used)">
            <Amount value={figures.unverifiedCredits} currency />
          </KeyValue>
          <KeyValue label="Advance tax paid (recorded)">
            <Link href="/compliance?tab=payments" className="hover:text-brand">
              <Amount value={fromPaise(figures.advancePayments.reduce((s, p) => s + toPaise(p.amount), 0))} currency />
            </Link>
          </KeyValue>
        </Panel>
        <Panel title="History">
          <ul className="space-y-1.5 text-xs">
            {estimates.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-2">
                <Link href={`/compliance/tax/${e.id}`} className="text-brand hover:underline">
                  {e.tax_year} · revision {e.revision}
                </Link>
                <StateBadge status={e.status} label={ESTIMATE_STATUS_LABELS[e.status]} />
              </li>
            ))}
            {!estimates.length ? <li className="text-muted-foreground">None yet.</li> : null}
          </ul>
        </Panel>
      </div>
    </div>
  );
}

export async function PaymentsTab({ ctx }: { ctx: BusinessContext }) {
  const taxYear = taxYearFor(ctx.today, ctx.business.financial_year_start_month);
  const figures = await recordedFigures(ctx, taxYear);
  const ids = [...new Set([...figures.payments.flatMap((p) => [p.recorded_by, p.verified_by]), ...figures.credits.map((c) => c.verified_by)].filter(Boolean))] as string[];
  const users = ids.length ? await getAdminStore().list("users", { where: [["id", "in", ids]] }) : [];
  const nm = (id: string | null) => (id ? (users.find((u) => u.id === id)?.full_name ?? "—") : null);
  const canVerify = ctx.can("approve") && ctx.via !== "member";
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div className="space-y-4">
        <Panel title={`Tax payments · ${taxYear}`} description="Challans the business has paid. Recorded, never made, by FinanceOS. A second person verifies each one against the challan." bodyClassName="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Date</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Challan</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="pr-4 text-right">Verification</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {figures.payments.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="pl-4">{formatDate(p.payment_date)}</TableCell>
                  <TableCell className="capitalize">{p.tax_type.replace(/_/g, " ")}</TableCell>
                  <TableCell className="text-xs">{p.challan_reference ?? "—"}</TableCell>
                  <TableCell className="text-right">
                    <Amount value={Number(p.amount)} />
                  </TableCell>
                  <TableCell className="pr-4 text-right text-xs">{p.verified_at ? <StateBadge status="verified" label={`Verified · ${nm(p.verified_by)}`} /> : canVerify && p.recorded_by !== ctx.user.id ? <VerifyPaymentButton id={p.id} /> : <StateBadge status="unverified" label="Unverified" />}</TableCell>
                </TableRow>
              ))}
              {!figures.payments.length ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-6 text-center text-sm text-muted-foreground">
                    No payments recorded for {taxYear}.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </Panel>
        <Panel title={`TDS / TCS credits · ${taxYear}`} description="Only verified credits reduce an estimate. Reconcile against Form 26AS / AIS before verifying." bodyClassName="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Deductor</TableHead>
                <TableHead>Section · quarter</TableHead>
                <TableHead>Source</TableHead>
                <TableHead className="text-right">Tax</TableHead>
                <TableHead className="pr-4 text-right">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {figures.credits.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="pl-4">
                    {c.deductor_name}
                    <div className="text-[11px] text-muted-foreground">
                      {c.kind.toUpperCase()} {c.deductor_tan ? `· ${c.deductor_tan}` : ""}
                    </div>
                  </TableCell>
                  <TableCell className="text-xs">
                    {c.section ?? "—"} · {c.quarter ?? "—"}
                  </TableCell>
                  <TableCell className="text-xs capitalize">{c.source.replace(/_/g, " ")}</TableCell>
                  <TableCell className="text-right">
                    <Amount value={Number(c.tax_amount)} />
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    <span className="flex items-center justify-end gap-2">
                      <StateBadge status={c.status} />
                      {canVerify ? <CreditStatusButtons id={c.id} status={c.status} /> : null}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
              {!figures.credits.length ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-6 text-center text-sm text-muted-foreground">
                    No credits recorded.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </Panel>
      </div>
      {ctx.can("edit") ? (
        <div className="space-y-4">
          <Panel title="Record a tax payment">
            <PaymentForm taxYear={taxYear} today={ctx.today} />
          </Panel>
          <Panel title="Record a TDS/TCS credit">
            <CreditForm taxYear={taxYear} />
          </Panel>
        </div>
      ) : null}
    </div>
  );
}

export async function GstTab({ ctx }: { ctx: BusinessContext }) {
  if (!ctx.business.gstin) {
    return (
      <Panel>
        <EmptyState title="Not GST-registered" description="Add a GSTIN in Settings if the business is registered." />
      </Panel>
    );
  }
  const g = await gstSummary(ctx);
  const last = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).getUTCDate();
  // Totals in integer paise (never float sums).
  const outP = g.rows.reduce((s, r) => s + toPaise(r.output), 0);
  const inP = g.rows.reduce((s, r) => s + toPaise(r.input), 0);
  return (
    <Panel
      title={`GST from the books · ${g.fy.label}`}
      description="Output tax and input credit posted to the GST accounts, by month. A working for GSTR-1/3B preparation — reconcile with GSTR-2B and the GST portal before filing. FinanceOS does not file returns."
      bodyClassName="p-0"
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Month</TableHead>
            <TableHead className="text-right">Output tax</TableHead>
            <TableHead className="text-right">Input credit</TableHead>
            <TableHead className="pr-4 text-right">Net (before set-off rules)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {g.rows.map((r) => {
            const range = `from=${r.month}-01&to=${r.month}-${last(r.month)}`;
            return (
              <TableRow key={r.month}>
                <TableCell className="pl-4">{monthLabel(r.month)}</TableCell>
                <TableCell className="text-right">
                  <Link href={`/accounting?tab=lines&subtype=tax_output&${range}`} className="hover:text-brand">
                    <Amount value={r.output} />
                  </Link>
                </TableCell>
                <TableCell className="text-right">
                  <Link href={`/accounting?tab=lines&subtype=tax_input&${range}`} className="hover:text-brand">
                    <Amount value={r.input} />
                  </Link>
                </TableCell>
                <TableCell className="pr-4 text-right font-medium">
                  <Amount value={r.net} />
                </TableCell>
              </TableRow>
            );
          })}
          <TableRow className="bg-secondary/40 font-medium">
            <TableCell className="pl-4">Total</TableCell>
            <TableCell className="text-right">
              <Amount value={fromPaise(outP)} />
            </TableCell>
            <TableCell className="text-right">
              <Amount value={fromPaise(inP)} />
            </TableCell>
            <TableCell className="pr-4 text-right">
              <Amount value={fromPaise(outP - inP)} />
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </Panel>
  );
}
