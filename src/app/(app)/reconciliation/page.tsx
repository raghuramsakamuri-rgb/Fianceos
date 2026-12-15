import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeftRight, CheckCircle2, Copy, Landmark, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Amount, EmptyState, Money, PageHeader, PageSkeleton, Panel, StatusBadge } from "@/components/app/primitives";
import { TabLinks } from "@/components/app/tab-links";
import { requirePageContext } from "@/lib/auth/context";
import { getReconciliationView } from "@/lib/services/reconciliation";
import { formatEntryNumber, listAccounts } from "@/lib/services/accounting";
import { openInvoices } from "@/lib/services/invoices";
import { suggestAccount } from "@/lib/agents/accounting-agent";
import { formatDate } from "@/lib/dates";
import { fromPaise, toPaise } from "@/lib/money";
import { bankAmount } from "@/lib/reconciliation/engine";
import { cn } from "@/lib/utils";
import { BankAccountPicker, BulkConfirmButton, RunMatchingButton, SuggestionActions, TxnActions } from "./reconciliation-client";

export const metadata: Metadata = { title: "Reconciliation" };

export default function ReconciliationPage(props: PageProps<"/reconciliation">) {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <Reconciliation searchParams={props.searchParams} />
    </Suspense>
  );
}

function ProgressRing({ value }: { value: number }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative size-16 shrink-0">
      <svg viewBox="0 0 64 64" className="size-16 -rotate-90">
        <circle cx="32" cy="32" r={r} fill="none" stroke="var(--secondary)" strokeWidth="6" />
        <circle cx="32" cy="32" r={r} fill="none" stroke={value === 100 ? "var(--success)" : "var(--brand)"} strokeWidth="6" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - value / 100)} />
      </svg>
      <span className="num absolute inset-0 flex items-center justify-center text-[13px] font-semibold text-navy">{value}%</span>
    </div>
  );
}

function BridgeRow({ label, value, hint, strong, sign }: { label: string; value: number; hint?: string; strong?: boolean; sign?: "+" | "−" }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4 py-2", strong && "border-t pt-2.5 font-semibold text-navy")}>
      <span className="min-w-0">
        <span className="text-[13px]">
          {sign ? <span className="mr-1.5 inline-block w-3 text-muted-foreground">{sign}</span> : null}
          {label}
        </span>
        {hint ? <span className="block pl-[18px] text-meta">{hint}</span> : null}
      </span>
      <Money value={value} className="text-[13px]" />
    </div>
  );
}

async function Reconciliation({ searchParams }: { searchParams: PageProps<"/reconciliation">["searchParams"] }) {
  const ctx = await requirePageContext();
  const sp = await searchParams;
  const view = await getReconciliationView(ctx, typeof sp.account === "string" ? sp.account : undefined);
  const bank = view.bankAccount;

  if (!bank) {
    return (
      <>
        <PageHeader title="Reconciliation" />
        <Panel>
          <EmptyState title="No bank account" description="Add a bank account in Settings first." action={<Button render={<Link href="/settings?tab=banks" />}>Add bank account</Button>} />
        </Panel>
      </>
    );
  }

  const canResolve = ctx.can("approve");
  const canRun = ctx.can("edit") || ctx.can("approve");
  const suggestedIds = new Set(view.suggestions.map((s) => s.bank_transaction_id));
  const unmatchedBank = view.transactions.filter((t) => t.status === "unmatched" && !suggestedIds.has(t.id));
  const unmatchedCount = unmatchedBank.length + view.unmatchedLedger.length;
  const duplicates = view.transactions.filter((t) => t.possible_duplicate_of);
  const reviewCount = view.suggestions.length + view.discrepancies.length + duplicates.length;
  const defaultTab = reviewCount ? "review" : unmatchedBank.length || view.unmatchedLedger.length ? "unmatched" : "all";
  const tab = typeof sp.view === "string" && ["review", "unmatched", "all"].includes(sp.view) ? sp.view : defaultTab;

  // ---- reconciliation bridge (all in paise, then back to rupees) ----
  const sumP = (xs: number[]) => xs.reduce((s, x) => s + toPaise(x), 0);
  const notInBooks = sumP(view.transactions.filter((t) => t.status === "unmatched").map(bankAmount));
  const excluded = sumP(view.transactions.filter((t) => t.status === "excluded").map(bankAmount));
  const notInBank = sumP(view.unmatchedLedger.map((l) => l.amount));
  const statement = view.balances.statementClosing;
  const adjusted = statement === null ? null : toPaise(statement) - notInBooks - excluded + notInBank;
  const unexplained = adjusted === null ? null : adjusted - toPaise(view.balances.ledgerBalance);
  const highConfidence = view.suggestions.filter((s) => s.reasons.includes("High confidence")).length;

  // Rule-based account suggestions for unmatched lines (no AI call on page load).
  const accounts = await listAccounts(ctx.db, ctx.business.id, false);
  const [ar, ap] = await Promise.all([openInvoices(ctx, "sales"), openInvoices(ctx, "purchase")]);
  const agentSuggestions = new Map<string, { accountId: string; rationale: string; confidence: number }>();
  for (const t of unmatchedBank.slice(0, 40)) {
    const s = await suggestAccount({ direction: t.debit > 0 ? "money_out" : "money_in", counterparty: null, text: `${t.description} ${t.reference ?? ""}` }, accounts, { allowAi: false });
    agentSuggestions.set(t.id, { accountId: s.accountId, rationale: s.rationale, confidence: s.confidence });
  }
  const txnActions = (t: (typeof view.transactions)[number]) =>
    canResolve ? (
      <TxnActions
        txn={{ id: t.id, status: t.status, amount: bankAmount(t), description: t.description, date: t.txn_date, matchId: t.match?.status === "confirmed" ? t.match.id : null }}
        suggestion={agentSuggestions.get(t.id) ?? null}
        accounts={accounts.filter((a) => a.subtype !== "bank" && a.subtype !== "cash").map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }))}
        invoices={(bankAmount(t) > 0 ? ar : ap).map((i) => ({ id: i.id, label: `${i.counterparty_name} · ${i.invoice_number}`, outstanding: i.outstanding }))}
        ledger={view.unmatchedLedger.filter((l) => toPaise(l.amount) === toPaise(bankAmount(t))).map((l) => ({ id: l.journal_entry_id, label: `${formatEntryNumber(l.entry.entry_number)} · ${formatDate(l.entry_date)} · ${l.entry.description}` }))}
      />
    ) : null;

  return (
    <>
      <PageHeader
        title="Reconciliation"
        description="Match every bank line to your books. The matching engine only suggests — nothing is confirmed without you."
        actions={
          <>
            <BankAccountPicker accounts={view.bankAccounts.map((b) => ({ id: b.id, name: b.name }))} value={bank.id} />
            {ctx.can("upload") ? (
              <Button render={<Link href="/documents" />} variant="outline" size="sm">
                <Upload /> Import statement
              </Button>
            ) : null}
            {canRun && view.transactions.length ? <RunMatchingButton bankAccountId={bank.id} /> : null}
          </>
        }
      />

      {view.transactions.length === 0 ? (
        <Panel>
          <EmptyState
            icon={<ArrowLeftRight className="size-5" />}
            title="Import a bank statement to start reconciling"
            description="Upload a CSV or XLSX export from your bank in Documents. HDFC, ICICI, SBI, Axis and Kotak layouts are recognised automatically."
            action={<Button render={<Link href="/documents" />}>Import statement</Button>}
          />
        </Panel>
      ) : (
        <>
          {/* Where do I stand */}
          <div className="grid gap-4 xl:grid-cols-[1fr_1.15fr] [&>*]:min-w-0">
            <section className="flex flex-col justify-between rounded-xl border bg-card p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
              <div className="flex items-center gap-4">
                <ProgressRing value={view.stats.progress} />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
                    <Landmark className="size-3.5" /> {bank.name}
                    {bank.account_number_masked ? <span className="num">· {bank.account_number_masked}</span> : null}
                  </div>
                  <div className="mt-1 text-[17px] leading-6 font-semibold text-navy">
                    {view.stats.unmatched === 0 ? "Every bank line is reconciled" : `${view.stats.unmatched} of ${view.stats.total} bank lines still need you`}
                  </div>
                  {view.period ? (
                    <div className="mt-0.5 text-meta">
                      Statement period {formatDate(view.period.from)} – {formatDate(view.period.to)}
                    </div>
                  ) : null}
                </div>
              </div>
              <dl className="mt-5 grid grid-cols-3 divide-x rounded-lg border text-center">
                {[
                  { k: "Matched", v: view.stats.matched, tone: "text-success" },
                  { k: "To review", v: view.suggestions.length, tone: "text-brand" },
                  // Same count as the Unmatched tab: bank lines plus book entries with no partner.
                  {
                    k: "Unmatched",
                    v: unmatchedCount,
                    tone: unmatchedCount ? "text-[#a86a10]" : "text-navy",
                    hint: unmatchedCount ? `${unmatchedBank.length} bank · ${view.unmatchedLedger.length} books` : null,
                  },
                ].map((s) => (
                  <div key={s.k} className="px-3 py-2.5">
                    <dt className="text-[11px] text-muted-foreground">{s.k}</dt>
                    <dd className={cn("num mt-0.5 text-[18px] font-semibold", s.tone)}>{s.v}</dd>
                    {"hint" in s && s.hint ? <dd className="num text-[10.5px] text-muted-foreground">{s.hint}</dd> : null}
                  </div>
                ))}
              </dl>
            </section>

            <section className="rounded-xl border bg-card px-5 py-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-semibold text-navy">Bank to books</h2>
                {unexplained === 0 ? (
                  <StatusBadge tone="success">Fully explained</StatusBadge>
                ) : unexplained !== null ? (
                  <StatusBadge tone="danger">Unexplained difference</StatusBadge>
                ) : null}
              </div>
              {statement === null ? (
                <p className="mt-3 text-[13px] text-muted-foreground">This statement has no balance column, so the bridge can&apos;t be computed. Reconcile line by line below.</p>
              ) : (
                <div className="mt-2 text-muted-foreground">
                  <BridgeRow label="Bank statement closing balance" value={statement} strong />
                  <BridgeRow sign="−" label="Bank lines not yet in your books" hint={`${view.stats.unmatched} unmatched line(s)`} value={fromPaise(notInBooks)} />
                  {excluded ? <BridgeRow sign="−" label="Excluded bank lines" value={fromPaise(excluded)} /> : null}
                  <BridgeRow sign="+" label="Book entries the bank hasn't shown" hint={`${view.unmatchedLedger.length} unmatched entr${view.unmatchedLedger.length === 1 ? "y" : "ies"}`} value={fromPaise(notInBank)} />
                  <BridgeRow label="Adjusted bank balance" value={fromPaise(adjusted!)} strong />
                  <BridgeRow label="Balance in your books" value={view.balances.ledgerBalance} />
                  <div className={cn("mt-1 flex items-center justify-between rounded-lg px-3 py-2 text-[13px] font-semibold", unexplained === 0 ? "bg-success-soft text-success" : "bg-danger-soft text-danger")}>
                    <span className="flex items-center gap-1.5">
                      {unexplained === 0 ? <CheckCircle2 className="size-4" /> : <AlertTriangle className="size-4" />}
                      Unexplained difference
                    </span>
                    <Money value={fromPaise(unexplained!)} />
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* What needs me */}
          <div className="mt-6">
            <TabLinks
              base="/reconciliation"
              param="view"
              active={tab}
              keep={typeof sp.account === "string" ? { account: sp.account } : {}}
              tabs={[
                { key: "review", label: "To review", count: reviewCount },
                { key: "unmatched", label: "Unmatched", count: unmatchedCount },
                { key: "all", label: `All lines (${view.stats.total})` },
              ]}
            />

            {tab === "review" ? (
              <div className="space-y-4">
                {view.suggestions.length ? (
                  <Panel
                    title={`Suggested matches · ${view.suggestions.length}`}
                    description="Exact amount, then scored on date proximity, reference and description similarity."
                    bodyClassName="p-0"
                    action={canResolve && highConfidence ? <BulkConfirmButton bankAccountId={bank.id} count={highConfidence} /> : null}
                  >
                    <ul className="divide-y">
                      {view.suggestions.map((s) => {
                        const t = view.transactions.find((x) => x.id === s.bank_transaction_id)!;
                        return (
                          <li key={s.id} className="grid items-center gap-4 px-4 py-3.5 lg:grid-cols-[1fr_auto_1fr_auto]">
                            <div className="min-w-0">
                              <div className="text-meta">Bank · {formatDate(t.txn_date)}</div>
                              <div className="truncate text-[13px] text-navy">{t.description}</div>
                              <Amount value={bankAmount(t)} colored className="text-[13px] font-semibold" />
                            </div>
                            <div className="hidden flex-col items-center lg:flex">
                              <span className={cn("num rounded-full px-2 py-0.5 text-[11px] font-semibold", s.score >= 85 ? "bg-success-soft text-success" : "bg-warning-soft text-[#a86a10]")}>{s.score}</span>
                              <ArrowLeftRight className="mt-1 size-3.5 text-muted-foreground" />
                            </div>
                            <div className="min-w-0">
                              <div className="text-meta">Books · {s.entry ? `${formatEntryNumber(s.entry.entry_number)} · ${formatDate(s.entry.entry_date)}` : ""}</div>
                              <div className="truncate text-[13px]">
                                {s.entry ? (
                                  <Link className="text-navy hover:text-brand" href={`/accounting/entries/${s.entry.id}`}>
                                    {s.entry.description}
                                  </Link>
                                ) : null}
                              </div>
                              <div className="mt-0.5 flex flex-wrap gap-1">
                                {s.reasons.filter((r) => r !== "High confidence").map((r) => (
                                  <span key={r} className="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                    {r}
                                  </span>
                                ))}
                              </div>
                            </div>
                            <SuggestionActions matchId={s.id} canApprove={canResolve} />
                          </li>
                        );
                      })}
                    </ul>
                  </Panel>
                ) : null}

                {view.discrepancies.length ? (
                  <Panel title={`Amount discrepancies · ${view.discrepancies.length}`} description="Similar transactions whose amounts differ — usually bank charges deducted or short payments. Post an adjustment, then match." bodyClassName="p-0">
                    <ul className="divide-y">
                      {view.discrepancies.map((d) => {
                        const t = view.transactions.find((x) => x.id === d.bankTransactionId);
                        const e = view.unmatchedLedger.find((l) => l.journal_entry_id === d.journalEntryId);
                        return (
                          <li key={`${d.bankTransactionId}-${d.journalEntryId}`} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
                            <AlertTriangle className="size-4 shrink-0 text-warning" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-navy">{t?.description}</span>
                              <span className="text-meta">
                                {d.reason} · books {e ? formatEntryNumber(e.entry.entry_number) : ""}
                              </span>
                            </span>
                            <span className="text-right">
                              <span className="block">
                                <Amount value={d.bankAmount} /> vs <Amount value={d.ledgerAmount} />
                              </span>
                              <span className="text-meta">
                                difference <Amount value={d.difference} />
                              </span>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </Panel>
                ) : null}

                {duplicates.length ? (
                  <Panel title={`Possible duplicates · ${duplicates.length}`} description="Same date, amount and narration as another line. Exclude it if your bank listed it twice, or reconcile it if it's a genuine repeat." bodyClassName="p-0">
                    <ul className="divide-y">
                      {duplicates.map((t) => (
                        <li key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
                          <Copy className="size-4 shrink-0 text-danger" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-navy">{t.description}</span>
                            <span className="text-meta">{formatDate(t.txn_date)}</span>
                          </span>
                          <Amount value={bankAmount(t)} colored className="font-medium" />
                          {txnActions(t)}
                        </li>
                      ))}
                    </ul>
                  </Panel>
                ) : null}

                {reviewCount === 0 ? (
                  <Panel>
                    <EmptyState
                      icon={<CheckCircle2 className="size-5 text-success" />}
                      title="Nothing to review"
                      description={unmatchedBank.length ? "Run the matching engine to look for new matches, or resolve the remaining lines under Unmatched." : "Every suggestion has been handled."}
                      action={canRun && unmatchedBank.length ? <RunMatchingButton bankAccountId={bank.id} variant="outline" /> : null}
                    />
                  </Panel>
                ) : null}
              </div>
            ) : null}

            {tab === "unmatched" ? (
              <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
                <Panel title={`In the bank, not in your books · ${unmatchedBank.length}`} description="Create the missing transaction, match it manually, or exclude it." bodyClassName="p-0">
                  {unmatchedBank.length ? (
                    <ul className="divide-y">
                      {unmatchedBank.map((t) => {
                        const sug = agentSuggestions.get(t.id);
                        const acc = sug ? accounts.find((a) => a.id === sug.accountId) : null;
                        return (
                          <li key={t.id} className="flex items-center gap-3 px-4 py-3">
                            <span className="w-14 shrink-0 text-meta">{formatDate(t.txn_date).slice(0, 6)}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] text-navy">{t.description}</span>
                              {acc && sug && sug.confidence >= 0.5 ? <span className="text-meta">Suggested: {acc.name}</span> : t.reference ? <span className="text-meta">Ref {t.reference}</span> : null}
                            </span>
                            <Amount value={bankAmount(t)} colored className="text-[13px] font-medium" />
                            {txnActions(t)}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="px-4 py-6 text-center text-[12px] text-muted-foreground">Every bank line is in your books.</p>
                  )}
                </Panel>
                <Panel
                  title={`In your books, not in the bank · ${view.unmatchedLedger.length}`}
                  description="Posted bank entries in the statement period with no bank line — uncleared cheques, timing differences or entries booked in error."
                  bodyClassName="p-0"
                >
                  {view.unmatchedLedger.length ? (
                    <ul className="divide-y">
                      {view.unmatchedLedger.map((l) => (
                        <li key={l.journal_entry_id}>
                          <Link href={`/accounting/entries/${l.journal_entry_id}`} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-[#f8f9fb]">
                            <span className="w-14 shrink-0 text-meta">{formatDate(l.entry_date).slice(0, 6)}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] text-navy">{l.entry.description}</span>
                              <span className="text-meta">{formatEntryNumber(l.entry.entry_number)}</span>
                            </span>
                            <Amount value={l.amount} colored className="text-[13px] font-medium" />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="px-4 py-6 text-center text-[12px] text-muted-foreground">Every posted bank entry in this period has a bank line.</p>
                  )}
                </Panel>
              </div>
            ) : null}

            {tab === "all" ? (
              <Panel bodyClassName="p-0">
                <div className="overflow-x-auto">
                  <table className="data-table w-full min-w-[760px] text-[13px]">
                    <thead>
                      <tr className="border-b">
                        <th className="pl-4 text-left">Date</th>
                        <th className="px-3 text-left">Description</th>
                        <th className="px-3 text-right">Money out</th>
                        <th className="px-3 text-right">Money in</th>
                        <th className="px-3 text-right">Balance</th>
                        <th className="px-3 text-left">Status</th>
                        <th className="pr-4 text-right" />
                      </tr>
                    </thead>
                    <tbody>
                      {view.transactions.map((t) => (
                        <tr key={t.id} className="border-b last:border-0">
                          <td className="pl-4 whitespace-nowrap text-muted-foreground">{formatDate(t.txn_date)}</td>
                          <td className="max-w-xs px-3">
                            <div className="truncate text-navy">{t.description}</div>
                            <div className="text-meta">
                              {t.reference ? `Ref ${t.reference}` : null}
                              {t.status === "matched" && t.entry ? (
                                <>
                                  {t.reference ? " · " : ""}
                                  <Link className="text-brand hover:underline" href={`/accounting/entries/${t.entry.id}`}>
                                    {formatEntryNumber(t.entry.entry_number)}
                                  </Link>
                                </>
                              ) : null}
                            </div>
                          </td>
                          <td className="px-3 text-right">{t.debit ? <Amount value={t.debit} /> : ""}</td>
                          <td className="px-3 text-right text-success">{t.credit ? <Amount value={t.credit} /> : ""}</td>
                          <td className="px-3 text-right text-muted-foreground">{t.balance !== null ? <Amount value={t.balance} /> : "—"}</td>
                          <td className="px-3">
                            {t.status === "matched" ? (
                              <StatusBadge tone="success">Matched</StatusBadge>
                            ) : t.status === "excluded" ? (
                              <StatusBadge tone="neutral">Excluded</StatusBadge>
                            ) : suggestedIds.has(t.id) ? (
                              <StatusBadge tone="info">Suggested</StatusBadge>
                            ) : (
                              <StatusBadge tone="warning">Unmatched</StatusBadge>
                            )}
                          </td>
                          <td className="pr-4 text-right">{txnActions(t)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>
            ) : null}
          </div>
        </>
      )}
    </>
  );
}
