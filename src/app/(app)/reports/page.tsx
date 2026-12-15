import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { CheckCircle2, Download, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Amount, EmptyState, Money, PageHeader, PageSkeleton, Panel, StatusBadge } from "@/components/app/primitives";
import { PeriodFilter, PrintButton } from "@/components/app/client-helpers";
import { BreakdownBars, RevenueExpenseChart } from "@/components/app/charts";
import { requirePageContext, type BusinessContext } from "@/lib/auth/context";
import { agingReport, balanceSheetReport, cashFlowReport, expenseReport, fyStartFor, pnlReport, revenueReport, REPORT_LABELS, type ReportType } from "@/lib/services/reports";
import { loadLedger } from "@/lib/services/accounting";
import { trialBalance, AGING_BUCKETS, type StatementLine } from "@/lib/accounting/engine";
import { addDays, formatDate, monthLabel, resolvePeriod } from "@/lib/dates";
import { formatINR, fromPaise, toPaise } from "@/lib/money";
import { cn } from "@/lib/utils";
import { CompareSelect } from "./reports-client";

export const metadata: Metadata = { title: "Reports" };

const TYPES = Object.keys(REPORT_LABELS) as ReportType[];

export default function ReportsPage(props: PageProps<"/reports">) {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <Reports searchParams={props.searchParams} />
    </Suspense>
  );
}

async function Reports({ searchParams }: { searchParams: PageProps<"/reports">["searchParams"] }) {
  const ctx = await requirePageContext();
  const sp = await searchParams;
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const type: ReportType = TYPES.includes(s("type") as ReportType) ? (s("type") as ReportType) : "pnl";
  const preset = s("preset") ?? (s("from") && s("to") ? "custom" : type === "pnl" || type === "cash-flow" ? "this_fy" : "this_fy");
  const period = resolvePeriod(preset, { today: ctx.today, fyStartMonth: ctx.business.financial_year_start_month, from: s("from"), to: s("to") });
  const to = period.to > ctx.today ? ctx.today : period.to;
  const compare = (s("compare") as "previous" | "last_year" | "none") ?? "previous";
  const pointInTime = type === "balance-sheet" || type === "receivables" || type === "payables" || type === "trial-balance";
  const exportHref = `/api/reports/export?type=${type}&from=${period.from}&to=${to}`;

  const isPeriodic = !pointInTime;
  const keep = new URLSearchParams({ preset: period.preset, ...(period.preset === "custom" ? { from: period.from, to: period.to } : {}) }).toString();
  return (
    <>
      <PageHeader
        title="Reports"
        description="Statements are generated from approved (posted) journal entries only. Nothing is estimated or filled in."
        actions={
          <>
            <Button render={<a href={exportHref} />} variant="outline" size="sm">
              <Download /> Export CSV
            </Button>
            <PrintButton />
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[216px_1fr] [&>*]:min-w-0">
        <nav aria-label="Reports" className="no-print space-y-5 lg:sticky lg:top-20 lg:self-start">
          {REPORT_GROUPS.map((g) => (
            <div key={g.label}>
              <div className="px-2.5 pb-1.5 text-[10px] font-semibold tracking-wider text-[#98a2b3] uppercase">{g.label}</div>
              <ul className="space-y-0.5">
                {g.items.map((it) => (
                  <li key={it.type}>
                    <Link
                      href={`/reports?type=${it.type}&${keep}`}
                      className={cn(
                        "block rounded-md px-2.5 py-1.5 transition-colors",
                        type === it.type ? "bg-card text-navy shadow-[0_0_0_1px_var(--border),0_1px_2px_rgba(16,24,40,0.05)]" : "text-[#4b5565] hover:bg-secondary hover:text-navy",
                      )}
                    >
                      <span className="block text-[13px] font-medium">{REPORT_LABELS[it.type]}</span>
                      <span className="block text-[11px] text-muted-foreground">{it.hint}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div>
          <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-3">
            {isPeriodic ? <PeriodFilter preset={period.preset} from={period.from} to={period.to} /> : <span className="text-[12px] text-muted-foreground">Point-in-time report · as of {formatDate(to)}</span>}
            {type === "pnl" ? <CompareSelect value={compare} /> : null}
          </div>
          <header className="mb-4 border-b pb-4">
            <div className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{ctx.business.name}</div>
            <h2 className="mt-1 text-[20px] leading-7 font-semibold text-navy">{REPORT_LABELS[type]}</h2>
            <div className="mt-0.5 text-[12px] text-muted-foreground">
              {pointInTime ? `As of ${formatDate(to)}` : `${formatDate(period.from)} – ${formatDate(to)}`} · {ctx.business.accounting_basis === "accrual" ? "Accrual" : "Cash"} basis · {ctx.business.currency} · posted entries only
            </div>
          </header>
          {type === "pnl" ? <Pnl ctx={ctx} from={period.from} to={to} compare={compare} /> : null}
          {type === "balance-sheet" ? <BalanceSheetView ctx={ctx} asOf={to} /> : null}
          {type === "cash-flow" ? <CashFlowView ctx={ctx} from={period.from} to={to} /> : null}
          {type === "expenses" ? <ExpensesView ctx={ctx} from={period.from} to={to} /> : null}
          {type === "revenue" ? <RevenueView ctx={ctx} from={period.from} to={to} /> : null}
          {type === "receivables" || type === "payables" ? <AgingView ctx={ctx} direction={type === "receivables" ? "sales" : "purchase"} /> : null}
          {type === "trial-balance" ? <TrialBalanceView ctx={ctx} asOf={to} /> : null}
        </div>
      </div>
    </>
  );
}

const REPORT_GROUPS: { label: string; items: { type: ReportType; hint: string }[] }[] = [
  {
    label: "Financial statements",
    items: [
      { type: "pnl", hint: "Revenue, costs and profit" },
      { type: "balance-sheet", hint: "Assets, liabilities, equity" },
      { type: "cash-flow", hint: "Where cash came from and went" },
      { type: "trial-balance", hint: "Every account's balance" },
    ],
  },
  {
    label: "Analysis",
    items: [
      { type: "revenue", hint: "By customer and month" },
      { type: "expenses", hint: "By category and vendor" },
    ],
  },
  {
    label: "Working capital",
    items: [
      { type: "receivables", hint: "Who owes you, and how late" },
      { type: "payables", hint: "Who you owe, and when" },
    ],
  },
];

/** Key figures for a report, in one quiet strip (not separate cards). */
function SummaryStrip({ items }: { items: { label: string; value: React.ReactNode; note?: React.ReactNode; tone?: "danger" | "success" }[] }) {
  return (
    <dl className="mb-4 grid grid-cols-2 divide-x divide-y rounded-xl border bg-card shadow-[0_1px_2px_rgba(16,24,40,0.04)] sm:divide-y-0 md:grid-cols-4">
      {items.map((it) => (
        <div key={it.label} className="px-4 py-3">
          <dt className="text-[12px] text-muted-foreground">{it.label}</dt>
          <dd className={cn("num mt-1 text-[18px] leading-6 font-semibold text-navy", it.tone === "danger" && "text-danger", it.tone === "success" && "text-success")}>{it.value}</dd>
          {it.note ? <div className="mt-0.5 text-[11px] text-muted-foreground">{it.note}</div> : null}
        </div>
      ))}
    </dl>
  );
}

function Row({ label, value, compare, strong, indent, href }: { label: string; value: number; compare?: number | null; strong?: boolean; indent?: boolean; href?: string }) {
  return (
    <tr className={cn("border-b last:border-0", strong && "bg-secondary/40 font-semibold text-navy")}>
      <td className={cn("py-2 pr-2", indent ? "pl-8" : "pl-4")}>{href ? <Link className="hover:text-brand" href={href}>{label}</Link> : label}</td>
      <td className="pr-4 text-right">
        <Amount value={value} parens />
      </td>
      {compare !== undefined ? (
        <>
          <td className="pr-4 text-right text-muted-foreground">{compare === null ? "—" : <Amount value={compare} parens />}</td>
          <td className="pr-4 text-right text-xs">
            {compare ? (
              <span className={cn(value - compare >= 0 ? "text-success" : "text-danger")}>{(((value - compare) / Math.abs(compare)) * 100).toFixed(1)}%</span>
            ) : (
              "—"
            )}
          </td>
        </>
      ) : null}
    </tr>
  );
}

function StatementTable({ children, compareLabel }: { children: React.ReactNode; compareLabel?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table w-full min-w-[480px] text-sm">
        <thead className="border-b text-xs text-muted-foreground">
          <tr>
            <th className="py-2 pl-4 text-left font-medium" />
            <th className="pr-4 text-right font-medium">Amount (₹)</th>
            {compareLabel ? (
              <>
                <th className="pr-4 text-right font-medium">{compareLabel}</th>
                <th className="pr-4 text-right font-medium">Change</th>
              </>
            ) : null}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Aging is ordinal: "not due" is neutral grey, then one warm hue darkening as invoices get later. */
const AGING_COLORS = ["#cdd3dc", "#f3c89a", "#e8954c", "#d9762b", "#9a3412"];

/** Drill-down links: every figure opens the exact records whose total it is. */
const periodLines = (l: StatementLine, from: string, to: string) => `/accounting?tab=lines&account=${l.accountId}&from=${from}&to=${to}`;
const balanceLedger = (l: StatementLine, fyStart: string, asOf: string) => `/accounting?tab=ledger&account=${l.accountId}&from=${fyStart}&to=${asOf}`;
const prevDay = (d: string) => addDays(d, -1);
const linesFor = (params: Record<string, string>) => `/accounting?tab=lines&${new URLSearchParams(params).toString()}`;

async function Pnl({ ctx, from, to, compare }: { ctx: BusinessContext; from: string; to: string; compare: "previous" | "last_year" | "none" }) {
  const r = await pnlReport(ctx, from, to, compare);
  const { current: c, comparisonLabel, monthly } = r;
  // A comparison period with no activity adds a column of zeros and no insight — hide it.
  const comparisonEmpty = !!r.comparison && !r.comparison.totalRevenue && !r.comparison.totalSpend;
  const p = comparisonEmpty ? null : r.comparison;
  const cmp = (id: string, list?: StatementLine[]) => (p ? (list?.find((x) => x.accountId === id)?.amount ?? 0) : undefined);
  const hasData = c.totalRevenue || c.totalSpend;
  const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "—");
  return (
    <>
    <SummaryStrip
      items={[
        { label: "Revenue", value: <Money value={c.totalRevenue} />, note: p ? <>vs <Money value={p.totalRevenue} compact /> {comparisonLabel.toLowerCase()}</> : comparisonEmpty ? `No data for the ${comparisonLabel.toLowerCase()}` : undefined },
        { label: "Gross profit", value: <Money value={c.grossProfit} />, note: `${pct(c.grossProfit, c.totalRevenue)} gross margin` },
        { label: "Operating expenses", value: <Money value={c.totalExpenses} />, note: `${pct(c.totalExpenses, c.totalRevenue)} of revenue` },
        { label: c.netProfit >= 0 ? "Net profit" : "Net loss", value: <Money value={c.netProfit} />, tone: c.netProfit < 0 ? "danger" : undefined, note: `${pct(c.netProfit, c.totalRevenue)} net margin` },
      ]}
    />
    <div className="grid gap-4 2xl:grid-cols-[1.5fr_1fr] [&>*]:min-w-0">
      <Panel title="Profit & Loss statement" description={`${formatDate(from)} – ${formatDate(to)}`} bodyClassName="p-0">
        {!hasData ? (
          <div className="p-4">
            <EmptyState title="No posted transactions in this period" />
          </div>
        ) : (
          <StatementTable compareLabel={p ? comparisonLabel : undefined}>
            <SectionHeader label="Revenue" cols={p ? 4 : 2} />
            {c.revenue.map((r) => (
              <Row key={r.accountId} indent label={`${r.code} ${r.name}`} value={r.amount} compare={cmp(r.accountId, p?.revenue)} href={periodLines(r, from, to)} />
            ))}
            <Row strong label="Total revenue" href={linesFor({ type: "revenue", from, to })} value={c.totalRevenue} compare={p ? p.totalRevenue : undefined} />
            <SectionHeader label="Cost of goods sold" cols={p ? 4 : 2} />
            {c.cogs.map((r) => (
              <Row key={r.accountId} indent label={`${r.code} ${r.name}`} value={r.amount} compare={cmp(r.accountId, p?.cogs)} href={periodLines(r, from, to)} />
            ))}
            <Row strong label="Gross profit" value={c.grossProfit} compare={p ? p.grossProfit : undefined} />
            <SectionHeader label="Operating expenses" cols={p ? 4 : 2} />
            {c.expenses.map((r) => (
              <Row key={r.accountId} indent label={`${r.code} ${r.name}`} value={r.amount} compare={cmp(r.accountId, p?.expenses)} href={periodLines(r, from, to)} />
            ))}
            <Row strong label="Total operating expenses" value={c.totalExpenses} compare={p ? p.totalExpenses : undefined} />
            <Row strong label={c.netProfit >= 0 ? "Net profit" : "Net loss"} value={c.netProfit} compare={p ? p.netProfit : undefined} />
          </StatementTable>
        )}
      </Panel>
      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-1 2xl:content-start [&>*]:min-w-0">
        {monthly.length > 1 ? (
          <Panel title="Monthly comparison">
            <RevenueExpenseChart data={monthly.map((m) => ({ label: monthLabel(m.month), revenue: m.revenue, expenses: m.expenses, profit: m.profit }))} />
          </Panel>
        ) : null}
        <Panel title="Margins">
          <MetricRow label="Gross margin" value={c.totalRevenue ? `${((c.grossProfit / c.totalRevenue) * 100).toFixed(1)}%` : "—"} />
          <MetricRow label="Net margin" value={c.totalRevenue ? `${((c.netProfit / c.totalRevenue) * 100).toFixed(1)}%` : "—"} />
          <MetricRow label="Operating expense ratio" value={c.totalRevenue ? `${((c.totalExpenses / c.totalRevenue) * 100).toFixed(1)}%` : "—"} />
          <p className="mt-2 text-[11px] text-muted-foreground">Revenue excludes GST collected (a liability, not income).</p>
        </Panel>
      </div>
    </div>
    </>
  );
}

function MetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between border-b py-2 text-sm last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="num font-medium">{value}</span>
    </div>
  );
}

function SectionHeader({ label, cols }: { label: string; cols: number }) {
  return (
    <tr>
      <td colSpan={cols} className="pt-4 pb-1 pl-4 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
        {label}
      </td>
    </tr>
  );
}

async function BalanceSheetView({ ctx, asOf }: { ctx: BusinessContext; asOf: string }) {
  const { current: b, prior, trialBalanced } = await balanceSheetReport(ctx, asOf);
  const fyStart = fyStartFor(ctx, asOf);
  const cmp = (id: string, list: StatementLine[]) => list.find((x) => x.accountId === id)?.amount ?? 0;
  const liabEq = fromPaise(toPaise(b.totalLiabilities) + toPaise(b.totalEquity));
  return (
    <div className="space-y-4">
      <SummaryStrip
        items={[
          { label: "Total assets", value: <Money value={b.totalAssets} /> },
          { label: "Total liabilities", value: <Money value={b.totalLiabilities} /> },
          { label: "Total equity", value: <Money value={b.totalEquity} /> },
          { label: "Current year earnings", value: <Money value={b.currentYearEarnings} />, tone: b.currentYearEarnings < 0 ? "danger" : undefined },
        ]}
      />
      <div className={cn("flex items-center gap-2 rounded-lg border px-4 py-3 text-sm", b.balanced ? "border-success/30 bg-success-soft text-success" : "border-danger/30 bg-danger-soft text-danger")}>
        {b.balanced ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
        Assets {formatINR(b.totalAssets)} {b.balanced ? "=" : "≠"} Liabilities + Equity {formatINR(liabEq)}
        {b.balanced ? " — the accounting equation holds." : ` — difference ${formatINR(b.difference)}. Investigate immediately.`}
        <span className="ml-auto text-xs">{trialBalanced ? "Trial balance balanced" : "Trial balance NOT balanced"}</span>
      </div>
      <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
        <Panel title="Assets" description={`As of ${formatDate(asOf)}`} bodyClassName="p-0">
          <StatementTable compareLabel={`As of ${formatDate(prior.asOf)}`}>
            {b.assets.map((r) => (
              <Row key={r.accountId} indent label={`${r.code} ${r.name}`} value={r.amount} compare={cmp(r.accountId, prior.assets)} href={balanceLedger(r, fyStart, asOf)} />
            ))}
            <Row strong label="Total assets" value={b.totalAssets} compare={prior.totalAssets} />
          </StatementTable>
        </Panel>
        <Panel title="Liabilities & equity" description={`As of ${formatDate(asOf)}`} bodyClassName="p-0">
          <StatementTable compareLabel={`As of ${formatDate(prior.asOf)}`}>
            <SectionHeader label="Liabilities" cols={4} />
            {b.liabilities.map((r) => (
              <Row key={r.accountId} indent label={`${r.code} ${r.name}`} value={r.amount} compare={cmp(r.accountId, prior.liabilities)} href={balanceLedger(r, fyStart, asOf)} />
            ))}
            <Row strong label="Total liabilities" value={b.totalLiabilities} compare={prior.totalLiabilities} />
            <SectionHeader label="Equity" cols={4} />
            {b.equity.map((r) => (
              <Row key={r.accountId} indent label={`${r.code} ${r.name}`} value={r.amount} compare={cmp(r.accountId, prior.equity)} href={balanceLedger(r, fyStart, asOf)} />
            ))}
            <Row indent label="Retained earnings (prior years)" value={b.retainedEarningsFromPriorYears} compare={prior.retainedEarningsFromPriorYears + prior.currentYearEarnings} />
            <Row indent label="Current year earnings" href={`/reports?type=pnl&preset=custom&from=${fyStart}&to=${asOf}&compare=none`} value={b.currentYearEarnings} compare={0} />
            <Row strong label="Total equity" value={b.totalEquity} compare={prior.totalEquity} />
            <Row strong label="Total liabilities & equity" value={liabEq} compare={fromPaise(toPaise(prior.totalLiabilities) + toPaise(prior.totalEquity))} />
          </StatementTable>
        </Panel>
      </div>
    </div>
  );
}

async function CashFlowView({ ctx, from, to }: { ctx: BusinessContext; from: string; to: string }) {
  const cf = await cashFlowReport(ctx, from, to);
  const names = { operating: "Operating activities", investing: "Investing activities", financing: "Financing activities" };
  const sec = (k: string) => cf.sections.find((x) => x.activity === k)?.total ?? 0;
  return (
    <>
    <SummaryStrip
      items={[
        { label: "Opening cash", value: <Money value={cf.openingCash} /> },
        { label: "From operations", value: <Money value={sec("operating")} />, tone: sec("operating") < 0 ? "danger" : undefined },
        { label: "Net change", value: <Money value={cf.netChange} signed />, tone: cf.netChange < 0 ? "danger" : "success" },
        { label: "Closing cash", value: <Money value={cf.closingCash} /> },
      ]}
    />
    <Panel title="Cash flow statement (direct method)" description={`${formatDate(from)} – ${formatDate(to)} · cash & bank movements attributed to the other side of each posted entry`} bodyClassName="p-0">
      <StatementTable>
        <Row strong label="Opening cash & bank balance" href={linesFor({ cash: "1", to: prevDay(from) })} value={cf.openingCash} />
        {cf.sections.map((s) => (
          <SectionRows key={s.activity} title={names[s.activity]} lines={s.lines} total={s.total} hrefFor={(l) => linesFor({ cashflow: l.accountId, from, to })} />
        ))}
        <Row strong label="Net change in cash" value={cf.netChange} />
        <Row strong label="Closing cash & bank balance" href={linesFor({ cash: "1", to })} value={cf.closingCash} />
      </StatementTable>
      <p className={cn("border-t px-4 py-2 text-xs", cf.difference === 0 ? "text-success" : "text-danger")}>
        {cf.difference === 0 ? "✓ Opening + net change = closing balance." : `Reconciliation difference ${formatINR(cf.difference)}.`}
      </p>
    </Panel>
    </>
  );
}

function SectionRows({ title, lines, total, hrefFor }: { title: string; lines: StatementLine[]; total: number; hrefFor: (l: StatementLine) => string }) {
  return (
    <>
      <SectionHeader label={title} cols={2} />
      {lines.length ? lines.map((l) => <Row key={l.accountId} indent label={`${l.code} ${l.name}`} value={l.amount} href={hrefFor(l)} />) : <Row indent label="No movements" value={0} />}
      <Row strong label={`Net cash from ${title.toLowerCase()}`} value={total} />
    </>
  );
}

async function ExpensesView({ ctx, from, to }: { ctx: BusinessContext; from: string; to: string }) {
  const r = await expenseReport(ctx, from, to);
  if (!r.total) return <Panel><EmptyState title="No posted expenses in this period" /></Panel>;
  return (
    <>
    <SummaryStrip
      items={[
        { label: "Total spend", value: <Money value={r.total} /> },
        { label: "Largest category", value: r.categories[0]?.label ?? "—", note: r.categories[0] ? <Money value={r.categories[0].amount} /> : undefined },
        { label: "Largest vendor", value: <span className="text-[15px]">{r.vendors[0]?.vendor ?? "—"}</span>, note: r.vendors[0] ? <Money value={r.vendors[0].amount} /> : undefined },
        { label: "Vendors paid", value: r.vendors.filter((v) => !v.vendor.startsWith("Unassigned")).length },
      ]}
    />
    <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
      <Panel title="By category" description={`Total ${formatINR(r.total)}`}>
        <BreakdownBars rows={r.categories.map((c) => ({ label: c.label, amount: c.amount, href: linesFor({ type: "expense", category: c.category, from, to }) }))} total={r.total} />
      </Panel>
      <Panel title="By vendor" bodyClassName="p-0">
        <StatementTable>
          {r.vendors.map((v) => (
            <Row key={v.vendor} label={v.vendor} value={v.amount} href={linesFor({ type: "expense", party: v.id, from, to })} />
          ))}
          <Row strong label="Total" value={r.total} />
        </StatementTable>
      </Panel>
      <Panel title="By account" bodyClassName="p-0" className="xl:col-span-2">
        <StatementTable>
          {r.accounts.map((a) => (
            <Row key={a.accountId} label={`${a.code} ${a.name}`} value={a.amount} href={periodLines(a, from, to)} />
          ))}
        </StatementTable>
      </Panel>
    </div>
    </>
  );
}

async function RevenueView({ ctx, from, to }: { ctx: BusinessContext; from: string; to: string }) {
  const r = await revenueReport(ctx, from, to);
  if (!r.total) return <Panel><EmptyState title="No posted revenue in this period" /></Panel>;
  const top = r.customers[0];
  return (
    <>
    <SummaryStrip
      items={[
        { label: "Total revenue", value: <Money value={r.total} /> },
        { label: "Customers billed", value: r.customers.filter((c) => !c.customer.startsWith("Other")).length },
        { label: "Largest customer", value: <span className="text-[15px]">{top?.customer ?? "—"}</span>, note: top ? <Money value={top.amount} /> : undefined },
        { label: "Concentration", value: top ? `${((top.amount / r.total) * 100).toFixed(0)}%` : "—", note: "of revenue from the largest customer" },
      ]}
    />
    <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
      <Panel title="By customer" description={`Total ${formatINR(r.total)}`}>
        <BreakdownBars rows={r.customers.map((c) => ({ label: c.customer, amount: c.amount, href: linesFor({ type: "revenue", party: c.id, from, to }) }))} total={r.total} />
      </Panel>
      <Panel title="Monthly trend">
        <RevenueExpenseChart data={r.monthly.map((m) => ({ label: monthLabel(m.month), revenue: m.revenue, expenses: m.expenses, profit: m.profit }))} />
      </Panel>
    </div>
    </>
  );
}

async function AgingView({ ctx, direction }: { ctx: BusinessContext; direction: "sales" | "purchase" }) {
  const r = await agingReport(ctx, direction);
  const isAR = direction === "sales";
  return (
    <div className="space-y-4">
      <SummaryStrip
        items={[
          { label: isAR ? "Owed to you" : "You owe", value: <Money value={r.total} /> },
          { label: "Overdue", value: <Money value={r.overdue} />, tone: r.overdue ? "danger" : undefined, note: r.total ? `${((r.overdue / r.total) * 100).toFixed(0)}% of the total` : undefined },
          { label: "Open invoices", value: r.invoices.length },
          { label: isAR ? "Customers" : "Vendors", value: r.parties.length },
        ]}
      />
      <Panel title="Aging" description="Outstanding amount by days past due">
        <div className="flex h-3 overflow-hidden rounded-full bg-secondary">
          {AGING_BUCKETS.map((b, i) => {
            const amt = r.buckets.find((x) => x.label === b.label)?.amount ?? 0;
            return r.total && amt ? <div key={b.label} title={`${b.label}: ${formatINR(amt)}`} className="h-full border-r-2 border-card last:border-r-0" style={{ width: `${(amt / r.total) * 100}%`, background: AGING_COLORS[i] }} /> : null;
          })}
        </div>
        <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {AGING_BUCKETS.map((b, i) => (
            <li key={b.label}>
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="size-2 rounded-sm" style={{ background: AGING_COLORS[i] }} />
                {b.label}
              </div>
              <div className="num mt-0.5 text-[13px] font-semibold text-navy">{formatINR(r.buckets.find((x) => x.label === b.label)?.amount ?? 0)}</div>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title={isAR ? "Receivables by customer" : "Payables by vendor"} description={`Total ${formatINR(r.total)} · overdue ${formatINR(r.overdue)} · as of ${formatDate(ctx.today)}`} bodyClassName="p-0">
        {r.invoices.length === 0 ? (
          <div className="p-4">
            <EmptyState title="Nothing outstanding" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table w-full min-w-[640px] text-sm">
              <thead className="border-b text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pl-4 text-left font-medium">{isAR ? "Customer" : "Vendor"}</th>
                  <th className="text-left font-medium">Invoice</th>
                  <th className="text-left font-medium">Due</th>
                  <th className="text-right font-medium">Outstanding</th>
                  <th className="pr-4 text-right font-medium">Aging</th>
                </tr>
              </thead>
              <tbody>
                {r.invoices.map((i) => (
                  <tr key={i.id} className="border-b last:border-0">
                    <td className="py-2 pl-4">{i.counterparty_name}</td>
                    <td className="num">
                      {i.journal_entry_id ? (
                        <Link className="text-brand hover:underline" href={`/accounting/entries/${i.journal_entry_id}`}>
                          {i.invoice_number}
                        </Link>
                      ) : (
                        i.invoice_number
                      )}
                    </td>
                    <td>{formatDate(i.due_date)}</td>
                    <td className="text-right">
                      <Amount value={i.outstanding} />
                    </td>
                    <td className="pr-4 text-right">{i.overdue ? <StatusBadge tone="danger">{i.bucket}</StatusBadge> : <StatusBadge tone="neutral">{i.bucket}</StatusBadge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

async function TrialBalanceView({ ctx, asOf }: { ctx: BusinessContext; asOf: string }) {
  const L = await loadLedger(ctx.db, ctx.business.id);
  const tb = trialBalance(L.accounts, L.posted, asOf);
  return (
    <Panel title="Trial balance" description={`As of ${formatDate(asOf)}`} bodyClassName="p-0">
      <div className="overflow-x-auto">
        <table className="data-table w-full min-w-[520px] text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th className="py-2 pl-4 text-left font-medium">Account</th>
              <th className="text-right font-medium">Debit</th>
              <th className="pr-4 text-right font-medium">Credit</th>
            </tr>
          </thead>
          <tbody>
            {tb.rows.map((r) => {
              const net = toPaise(r.debit) - toPaise(r.credit);
              return (
                <tr key={r.account.id} className="border-b">
                  <td className="py-2 pl-4">
                    <Link className="hover:text-brand" href={`/accounting?tab=ledger&account=${r.account.id}&from=${fyStartFor(ctx, asOf)}&to=${asOf}`}>
                      <span className="num text-muted-foreground">{r.account.code}</span> {r.account.name}
                    </Link>
                  </td>
                  <td className="text-right">{net > 0 ? <Amount value={fromPaise(net)} /> : ""}</td>
                  <td className="pr-4 text-right">{net < 0 ? <Amount value={fromPaise(-net)} /> : ""}</td>
                </tr>
              );
            })}
            <tr className="bg-secondary/40 font-semibold">
              <td className="py-2 pl-4">Total {tb.balanced ? <StatusBadge tone="success">Balanced</StatusBadge> : <StatusBadge tone="danger">Not balanced</StatusBadge>}</td>
              <td className="text-right">
                <Amount value={tb.totalDebit} />
              </td>
              <td className="pr-4 text-right">
                <Amount value={tb.totalCredit} />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
