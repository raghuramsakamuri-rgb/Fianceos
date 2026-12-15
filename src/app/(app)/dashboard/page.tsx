import { firstNameOf } from "@/lib/names";
import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { ArrowDownLeft, ArrowRight, ArrowUpRight, CalendarClock, Check, CheckCircle2, Circle, FileText, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Amount, Delta, EmptyState, Money, PageHeader, PageSkeleton, Panel, StatCard, StateBadge, StatusBadge, SyntheticTag } from "@/components/app/primitives";
import { PeriodFilter } from "@/components/app/client-helpers";
import { BreakdownBars, CashTrendChart, RevenueExpenseChart } from "@/components/app/charts";
import { requirePageContext } from "@/lib/auth/context";
import { getDashboard } from "@/lib/services/dashboard";
import { generateReminders } from "@/lib/services/compliance";
import { diffDays, formatDate, monthLabel, parseISODate, resolvePeriod } from "@/lib/dates";
import { DOC_TYPE_LABELS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { getPersona } from "@/lib/auth/staff";
import { PortfolioDashboard } from "./portfolio-dashboard";
import { ServiceStrip } from "./service-strip";

export const metadata: Metadata = { title: "Dashboard" };

export default function DashboardPage(props: PageProps<"/dashboard">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Dashboard searchParams={props.searchParams} />
    </Suspense>
  );
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function longDate(iso: string) {
  const { y, m, d } = parseISODate(iso);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${d} ${MONTHS[m - 1]}`;
}

const TONE_DOT = { warning: "bg-warning", info: "bg-brand", danger: "bg-danger" } as const;

async function Dashboard({ searchParams }: { searchParams: PageProps<"/dashboard">["searchParams"] }) {
  // Each persona gets its own home: staff and CA partners see their portfolio, owners their business.
  const persona = await getPersona();
  if (persona !== "client") return <PortfolioDashboard persona={persona} />;
  const ctx = await requirePageContext();
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const period = resolvePeriod(one("preset"), { today: ctx.today, fyStartMonth: ctx.business.financial_year_start_month, from: one("from"), to: one("to") });
  // Reminders only write notifications, which the dashboard does not read: run both at once.
  const [, d] = await Promise.all([generateReminders(ctx), getDashboard(ctx, period)]);
  const k = d.kpis;
  const firstName = firstNameOf(ctx.user.full_name ?? "");
  const setupDone = d.setup.filter((s) => s.done).length;
  const cashChange = k.cash - k.cashLastMonth;
  const margin = k.revenue ? (k.netProfit / k.revenue) * 100 : null;
  // View-only roles see the same open items, but as information rather than calls to action.
  const canAct = ctx.can("edit") || ctx.can("approve");

  return (
    <>
      <PageHeader
        eyebrow={longDate(ctx.today)}
        title={firstName ? `Welcome back, ${firstName}` : ctx.business.name}
        description={`${ctx.business.name} · figures from posted entries · ${period.label}`}
        actions={<PeriodFilter preset={period.preset} from={period.from} to={period.to} />}
      />

      <ServiceStrip ctx={ctx} />
      {setupDone < d.setup.length ? (
        <section className="mb-6 rounded-xl border bg-card p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-navy">Set up your finance department</h2>
              <p className="mt-1 text-[13px] text-muted-foreground">Four steps to get your books, bank and compliance running in FinanceOS.</p>
            </div>
            <span className="num text-xs text-muted-foreground">
              {setupDone} of {d.setup.length} done
            </span>
          </div>
          <Progress value={(setupDone / d.setup.length) * 100} className="mt-3" />
          <ol className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {d.setup.map((s, i) => (
              <li key={s.key}>
                <Link
                  href={s.href}
                  className={cn("flex h-full items-start gap-3 rounded-lg border p-3 transition-colors", s.done ? "bg-secondary/40" : "hover:border-brand/40 hover:bg-brand-soft/30")}
                >
                  {s.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" /> : <Circle className="mt-0.5 size-4 shrink-0 text-[#c3c9d3]" />}
                  <span className="min-w-0">
                    <span className="block text-[11px] text-muted-foreground">Step {i + 1}</span>
                    <span className={cn("block text-[13px] font-medium", s.done ? "text-muted-foreground line-through decoration-1" : "text-navy")}>{s.label}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {/* Where do I stand + what needs me */}
      <div className="grid gap-4 xl:grid-cols-[1.35fr_1fr] [&>*]:min-w-0">
        <section className="rounded-xl border bg-card shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
          <div className="flex flex-wrap items-start justify-between gap-4 px-5 pt-5">
            <div>
              <div className="text-[12px] font-medium text-muted-foreground">Cash in bank & hand</div>
              <Link href={`/accounting?tab=lines&cash=1&to=${ctx.today}`} className="mt-1.5 block text-[34px] leading-10 font-semibold tracking-[-0.025em] text-navy hover:text-brand" title="See every posted cash and bank line behind this balance">
                <Money value={k.cash} />
              </Link>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
                <span className={cn("inline-flex items-center gap-0.5 font-medium", cashChange >= 0 ? "text-success" : "text-danger")}>
                  {cashChange >= 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownLeft className="size-3.5" />}
                  <Money value={Math.abs(cashChange)} compact />
                </span>
                <span className="text-muted-foreground">since last month-end</span>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-right text-[12px]">
              <span className="text-muted-foreground">Owed to you</span>
              <Link href="/accounting?tab=receivables" className="font-medium text-navy hover:text-brand">
                <Money value={k.receivables} compact />
              </Link>
              <span className="text-muted-foreground">You owe</span>
              <Link href="/accounting?tab=payables" className="font-medium text-navy hover:text-brand">
                <Money value={k.payables} compact />
              </Link>
              <span className="text-muted-foreground">Net position</span>
              <span className="font-semibold text-navy">
                <Money value={k.cash + k.receivables - k.payables} compact />
              </span>
            </div>
          </div>
          <div className="px-3 pt-2 pb-3">
            {d.hasData ? <CashTrendChart data={d.cashSeries} height={150} /> : <div className="flex h-[150px] items-center justify-center text-xs text-muted-foreground">Your cash trend appears once entries are posted.</div>}
          </div>
          <div className="flex items-center justify-between border-t px-5 py-2.5 text-[11px] text-muted-foreground">
            <span>Last 90 days · daily closing balance from posted entries</span>
            <Link href="/reports?type=cash-flow" className="font-medium text-brand hover:underline">
              Cash flow statement
            </Link>
          </div>
        </section>

        <section className="flex flex-col rounded-xl border bg-card shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
          <header className="flex min-h-12 items-center justify-between border-b px-5 py-2.5">
            <h2 className="text-[14px] font-semibold text-navy">{canAct ? "Needs your attention" : "Open items in the books"}</h2>
            {d.actions.length ? <span className="num rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{d.actions.reduce((s, a) => s + (a.count ?? 0), 0)} items</span> : null}
          </header>
          {d.actions.length ? (
            <ul className="flex-1 divide-y">
              {d.actions.map((a) => (
                <li key={a.key}>
                  <Link href={a.href} className="group flex items-center gap-3 px-5 py-3 transition-colors hover:bg-[#f8f9fb]">
                    <span className={cn("size-2 shrink-0 rounded-full", TONE_DOT[a.tone])} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] text-navy">
                        <span className="num font-semibold">{a.count}</span> {a.count === 1 ? a.label : a.plural}
                      </span>
                      {a.detail ? <span className="block truncate text-[12px] text-muted-foreground">{a.detail}</span> : null}
                    </span>
                    <span className="flex items-center gap-1 text-[12px] font-medium text-brand opacity-80 group-hover:opacity-100">
                      {canAct ? a.cta : "View"} <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-success-soft">
                <Check className="size-5 text-success" />
              </span>
              <div className="mt-3 text-[13px] font-medium text-navy">You&apos;re all caught up</div>
              <p className="mt-1 text-[12px] text-muted-foreground">No approvals, unreconciled lines or deadlines need you right now.</p>
            </div>
          )}
          {ctx.can("upload") ? (
            <div className="border-t px-5 py-3">
              <Button render={<Link href="/documents" />} variant="outline" size="sm" className="w-full">
                <Upload /> Upload invoices or a statement
              </Button>
            </div>
          ) : null}
        </section>
      </div>

      {/* Performance for the selected period */}
      <div className="mt-6 mb-3 flex items-baseline justify-between">
        <h2 className="text-[15px] font-semibold text-navy">Performance</h2>
        <span className="text-[12px] text-muted-foreground">
          {formatDate(period.from)} – {formatDate(period.to)}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Revenue" value={<Money value={k.revenue} />} footer={<Delta current={k.revenue} previous={k.revenuePrev} />} href={`/reports?type=revenue&from=${period.from}&to=${period.to}`} />
        <StatCard label="Expenses" value={<Money value={k.expenses} />} footer={<Delta current={k.expenses} previous={k.expensesPrev} invert />} href={`/reports?type=expenses&from=${period.from}&to=${period.to}`} />
        <StatCard
          label="Net profit"
          value={<Money value={k.netProfit} />}
          tone={k.netProfit < 0 ? "danger" : "default"}
          footer={margin !== null ? <span className="text-muted-foreground">{margin.toFixed(1)}% net margin</span> : <span className="text-muted-foreground">No revenue in period</span>}
          href={`/reports?type=pnl&from=${period.from}&to=${period.to}`}
        />
        <StatCard
          label="Overdue receivables"
          value={<Money value={k.receivablesOverdue} />}
          tone={k.receivablesOverdue ? "danger" : "default"}
          footer={<span className="text-muted-foreground">{k.receivablesCount} open invoice{k.receivablesCount === 1 ? "" : "s"} in total</span>}
          href="/accounting?tab=receivables"
        />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.6fr_1fr] [&>*]:min-w-0">
        <Panel title="Revenue vs expenses" description="Monthly, posted entries only">
          <RevenueExpenseChart data={d.monthly.map((m) => ({ label: monthLabel(m.month), revenue: m.revenue, expenses: m.expenses, profit: m.profit }))} />
        </Panel>
        <Panel title="Where the money went" description={period.label}>
          {d.expenseBreakdown.length ? (
            <BreakdownBars rows={d.expenseBreakdown.map((e) => ({ label: e.label, amount: e.amount, href: `/accounting?tab=lines&type=expense&category=${e.category}&from=${period.from}&to=${period.to}` }))} total={k.expenses} />
          ) : (
            <EmptyState title="No expenses in this period" />
          )}
        </Panel>
      </div>

      {/* Activity */}
      <div className="mt-6 mb-3">
        <h2 className="text-[15px] font-semibold text-navy">Activity</h2>
      </div>
      <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr] [&>*]:min-w-0">
        <Panel title="Recent transactions" bodyClassName="p-0" action={<Link className="text-xs font-medium text-brand hover:underline" href="/accounting">View journal</Link>}>
          {d.recentEntries.length ? (
            <ul className="divide-y">
              {d.recentEntries.map((e) => (
                <li key={e.id}>
                  <Link href={`/accounting/entries/${e.id}`} className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[#f8f9fb]">
                    <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full", e.direction === "in" ? "bg-success-soft text-success" : e.direction === "out" ? "bg-danger-soft text-danger" : "bg-secondary text-muted-foreground")}>
                      {e.direction === "in" ? <ArrowDownLeft className="size-3.5" /> : e.direction === "out" ? <ArrowUpRight className="size-3.5" /> : <FileText className="size-3.5" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-navy">{e.description}</span>
                      <span className="text-meta">
                        {formatDate(e.date)} · {e.number}
                        {e.account ? ` · ${e.account}` : ""}
                      </span>
                    </span>
                    {e.synthetic ? <SyntheticTag /> : null}
                    <span className={cn("text-[13px] font-medium", e.direction === "in" ? "text-success" : "text-navy")}>
                      {e.direction === "in" ? "+" : e.direction === "out" ? "−" : ""}
                      <Amount value={e.amount} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="p-4">
              <EmptyState title="No posted transactions yet" description="Approved documents and reconciled bank lines appear here." />
            </div>
          )}
        </Panel>

        <div className="space-y-4">
          <Panel title="Upcoming deadlines" bodyClassName="p-0" action={<Link className="text-xs font-medium text-brand hover:underline" href="/compliance">All</Link>}>
            {d.compliance.length === 0 ? (
              <div className="p-4">
                <EmptyState icon={<CalendarClock className="size-5" />} title="No open compliance tasks" />
              </div>
            ) : (
              <ul className="divide-y">
                {d.compliance.slice(0, 4).map((t) => {
                  const days = diffDays(t.due_date, ctx.today);
                  const { d: day, m } = parseISODate(t.due_date);
                  return (
                    <li key={t.id} className="flex items-center gap-3 px-4 py-2.5">
                      <span className={cn("flex size-10 shrink-0 flex-col items-center justify-center rounded-lg border text-center leading-none", days < 0 && "border-danger/40 bg-danger-soft")}>
                        <span className="text-[9px] font-semibold text-muted-foreground uppercase">{MONTHS[m - 1].slice(0, 3)}</span>
                        <span className="num mt-0.5 text-[14px] font-semibold text-navy">{day}</span>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] text-navy">{t.title}</span>
                        <span className="text-meta">{t.source === "statutory_rule" ? "Statutory" : "Reminder"}</span>
                      </span>
                      {days < 0 ? <StatusBadge tone="danger">{-days}d overdue</StatusBadge> : days <= 7 ? <StatusBadge tone="warning">{days === 0 ? "Today" : `${days}d`}</StatusBadge> : <span className="num text-[12px] text-muted-foreground">{days}d</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          <Panel title="Bank reconciliation" bodyClassName="p-0" action={<Link className="text-xs font-medium text-brand hover:underline" href="/reconciliation">Open</Link>}>
            <ul className="divide-y">
              {d.reconciliation.map((r) => (
                <li key={r.bank.id} className="px-4 py-3">
                  <div className="flex items-baseline justify-between text-[13px]">
                    <span className="font-medium text-navy">{r.bank.name}</span>
                    <span className="num text-[12px] text-muted-foreground">{r.total ? `${r.progress}% reconciled` : "No statement yet"}</span>
                  </div>
                  {r.total ? <Progress value={r.progress} className="mt-2" /> : null}
                  {r.statementClosing !== null ? (
                    <div className="mt-2 flex justify-between text-[12px] text-muted-foreground">
                      <span>
                        Bank <Money value={r.statementClosing} compact className="text-navy" />
                      </span>
                      <span>
                        Books <Money value={r.ledgerBalance} compact className="text-navy" />
                      </span>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Recent documents" bodyClassName="p-0" action={<Link className="text-xs font-medium text-brand hover:underline" href="/documents">All</Link>}>
            {d.recentDocs.length ? (
              <ul className="divide-y">
                {d.recentDocs.slice(0, 4).map((doc) => (
                  <li key={doc.id}>
                    <Link href={`/documents/${doc.id}`} className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[#f8f9fb]">
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] text-navy">{doc.file_name}</span>
                        <span className="text-meta">{DOC_TYPE_LABELS[doc.doc_type]}</span>
                      </span>
                      <StateBadge status={doc.status} label={doc.status === "needs_review" ? "Review" : undefined} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="p-4">
                <EmptyState title="No documents uploaded" />
              </div>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
