import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { ArrowRight, BookOpen, FileText, Landmark, PenLine, Plus, RotateCcw, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Amount, EmptyState, Money, PageHeader, PageSkeleton, Panel, StatCard, StateBadge, StatusBadge, SyntheticTag } from "@/components/app/primitives";
import { TabLinks } from "@/components/app/tab-links";
import { requirePageContext, type BusinessContext } from "@/lib/auth/context";
import { formatEntryNumber, loadLedger } from "@/lib/services/accounting";
import { openInvoices } from "@/lib/services/invoices";
import { listBankAccounts } from "@/lib/services/bank";
import { listParties } from "@/lib/services/parties";
import { accountLedger, computeBalances } from "@/lib/accounting/engine";
import { drillDown, type DrillDownRow } from "@/lib/accounting/drilldown";
import { ACCOUNT_TYPE_LABELS, CATEGORY_LABELS } from "@/lib/accounting/chart-of-accounts";
import { addMonths, formatDate, isISODate, startOfMonth } from "@/lib/dates";
import { fromPaise, toPaise } from "@/lib/money";
import type { AccountType } from "@/lib/db/schema";
import { AccountForm, AccountToggle, LedgerFilter, PartyEditor, RecordPaymentButton, JournalFilter } from "./accounting-client";

export const metadata: Metadata = { title: "Accounting" };

const TABS = ["journal", "lines", "ledger", "accounts", "receivables", "payables", "parties"] as const;
type Tab = (typeof TABS)[number];

export default function AccountingPage(props: PageProps<"/accounting">) {
  return (
    <Suspense fallback={<PageSkeleton rows={1} />}>
      <Accounting searchParams={props.searchParams} />
    </Suspense>
  );
}

async function Accounting({ searchParams }: { searchParams: PageProps<"/accounting">["searchParams"] }) {
  const ctx = await requirePageContext();
  const sp = await searchParams;
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const tab: Tab = (TABS as readonly string[]).includes(s("tab")) ? (s("tab") as Tab) : "journal";
  const L = await loadLedger(ctx.db, ctx.business.id);
  const pending = L.entries.filter((e) => e.status === "pending_approval").length;
  const [ar, ap] = await Promise.all([openInvoices(ctx, "sales"), openInvoices(ctx, "purchase")]);
  const posted = L.entries.filter((e) => e.status === "posted").length;
  // Summary figures: integer-paise sums over the same open invoices the Receivables/Payables tabs list.
  const sumPaise = (items: typeof ar) => items.reduce((s, i) => s + toPaise(i.outstanding), 0);
  const arTotal = fromPaise(sumPaise(ar));
  const apTotal = fromPaise(sumPaise(ap));
  const arOverdue = fromPaise(sumPaise(ar.filter((i) => i.overdue)));
  const apOverdue = fromPaise(sumPaise(ap.filter((i) => i.overdue)));

  return (
    <>
      <PageHeader
        title="Accounting"
        description="Double-entry books. Only posted entries affect balances and reports; posted entries are immutable."
        actions={
          <>
            {pending && ctx.can("approve") ? (
              <Button render={<Link href={`/accounting/entries/${[...L.entries].filter((e) => e.status === "pending_approval").sort((a, b) => a.entry_date.localeCompare(b.entry_date) || a.entry_number - b.entry_number)[0].id}`} />} size="sm">
                Approve {pending} pending <ArrowRight />
              </Button>
            ) : null}
            {ctx.can("edit") ? (
              <Button render={<Link href="/accounting/entries/new" />} size="sm" variant={pending && ctx.can("approve") ? "outline" : "default"}>
                <Plus /> New journal entry
              </Button>
            ) : null}
          </>
        }
      />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Posted entries" value={posted} href="/accounting?tab=journal&status=posted" footer={<span className="text-muted-foreground">{L.entries.length} entries in total</span>} />
        <StatCard
          label="Awaiting approval"
          value={pending}
          tone={pending ? "danger" : "success"}
          href="/accounting?tab=journal&status=pending_approval"
          footer={<span className="text-muted-foreground">{pending ? "Not yet in balances or reports" : "Nothing waiting"}</span>}
        />
        <StatCard
          label="Receivables outstanding"
          value={<Money value={arTotal} />}
          href="/accounting?tab=receivables"
          footer={
            <span className={arOverdue ? "text-danger" : "text-muted-foreground"}>
              {ar.length} open · <Money value={arOverdue} compact /> overdue
            </span>
          }
        />
        <StatCard
          label="Payables outstanding"
          value={<Money value={apTotal} />}
          href="/accounting?tab=payables"
          footer={
            <span className={apOverdue ? "text-danger" : "text-muted-foreground"}>
              {ap.length} open · <Money value={apOverdue} compact /> overdue
            </span>
          }
        />
      </div>
      <TabLinks
        base="/accounting"
        active={tab}
        tabs={[
          { key: "journal", label: "Journal entries", count: pending },
          { key: "lines", label: "Transactions" },
          { key: "ledger", label: "General ledger" },
          { key: "accounts", label: "Chart of accounts" },
          { key: "receivables", label: "Receivables", count: ar.filter((i) => i.overdue).length },
          { key: "payables", label: "Payables", count: ap.filter((i) => i.overdue).length },
          { key: "parties", label: "Vendors & customers" },
        ]}
      />
      {tab === "journal" ? <Journal ctx={ctx} L={L} status={s("status")} q={s("q")} /> : null}
      {tab === "ledger" ? <Ledger ctx={ctx} L={L} accountId={s("account")} from={s("from")} to={s("to")} /> : null}
      {tab === "accounts" ? <Accounts ctx={ctx} L={L} /> : null}
      {tab === "receivables" || tab === "payables" ? <OpenItems ctx={ctx} items={tab === "receivables" ? ar : ap} direction={tab === "receivables" ? "sales" : "purchase"} /> : null}
      {tab === "parties" ? <Parties ctx={ctx} L={L} /> : null}
      {tab === "lines" ? <Lines ctx={ctx} L={L} sp={sp} /> : null}
    </>
  );
}

type L = Awaited<ReturnType<typeof loadLedger>>;

const SOURCE_ICONS: Record<string, React.ElementType> = { document: FileText, bank: Landmark, payment: Wallet, manual: PenLine, reversal: RotateCcw };

function SourceChip({ source }: { source: string }) {
  const Icon = SOURCE_ICONS[source] ?? BookOpen;
  return (
    <span className="inline-flex items-center gap-1 rounded-md border bg-secondary/60 px-1.5 py-0.5 text-[11px] font-medium text-[#4b5565] capitalize">
      <Icon className="size-3 text-muted-foreground" />
      {source.replace(/_/g, " ")}
    </span>
  );
}

function Journal({ ctx, L, status, q }: { ctx: BusinessContext; L: L; status: string; q: string }) {
  const totals = new Map<string, number>();
  for (const l of L.lines) totals.set(l.journal_entry_id, (totals.get(l.journal_entry_id) ?? 0) + toPaise(l.debit));
  const entries = [...L.entries]
    .filter((e) => (!status || e.status === status) && (!q || e.description.toLowerCase().includes(q.toLowerCase()) || formatEntryNumber(e.entry_number).toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => b.entry_date.localeCompare(a.entry_date) || b.entry_number - a.entry_number);
  return (
    <Panel bodyClassName="p-0" title={`${entries.length} entries`} action={<JournalFilter status={status} q={q} />}>
      {entries.length === 0 ? (
        <div className="p-4">
          <EmptyState icon={<BookOpen className="size-5" />} title="No journal entries" description="Entries are created when you approve documents, reconcile bank lines, record payments or add them manually." />
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Entry</TableHead>
              <TableHead>Date</TableHead>
              <TableHead>Description</TableHead>
              <TableHead className="hidden md:table-cell">Source</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="pr-4 text-right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="pl-4">
                  <Link href={`/accounting/entries/${e.id}`} className="num inline-flex rounded-md bg-brand-soft px-1.5 py-0.5 text-[12px] font-semibold text-brand transition-colors hover:bg-brand hover:text-white">
                    {formatEntryNumber(e.entry_number)}
                  </Link>
                </TableCell>
                <TableCell className="whitespace-nowrap text-muted-foreground">{formatDate(e.entry_date)}</TableCell>
                <TableCell className="max-w-md">
                  <span className="line-clamp-1">{e.description}</span>
                  <span className="flex gap-1.5">
                    {e.ai_suggested ? <StatusBadge tone="info" dot={false}>AI-suggested</StatusBadge> : null}
                    {e.reversed_by_entry_id ? <StatusBadge tone="neutral" dot={false}>Reversed</StatusBadge> : null}
                    {e.is_synthetic ? <SyntheticTag /> : null}
                  </span>
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <SourceChip source={e.source_type} />
                </TableCell>
                <TableCell>
                  <StateBadge status={e.status} label={e.status === "pending_approval" ? "Pending approval" : undefined} />
                </TableCell>
                <TableCell className="pr-4 text-right">
                  <Amount value={fromPaise(totals.get(e.id) ?? 0)} className="font-medium text-navy" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="border-t px-4 py-2 text-[11px] text-muted-foreground">{ctx.can("approve") ? "You can approve entries." : "Entries you create are sent to an approver."}</p>
    </Panel>
  );
}

function Ledger({ ctx, L, accountId, from, to }: { ctx: BusinessContext; L: L; accountId: string; from: string; to: string }) {
  const account = L.accounts.find((a) => a.id === accountId) ?? L.accounts.find((a) => a.subtype === "bank")!;
  const f = isISODate(from) ? from : addMonths(startOfMonth(ctx.today), -2);
  const t = isISODate(to) ? to : ctx.today;
  const ledger = accountLedger(account, L.posted, f, t);
  return (
    <Panel
      bodyClassName="p-0"
      title={`${account.code} · ${account.name}`}
      description={`${ACCOUNT_TYPE_LABELS[account.type]} · ${formatDate(f)} – ${formatDate(t)} · balances shown on the account's normal side`}
      action={<LedgerFilter accounts={L.accounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }))} accountId={account.id} from={f} to={t} />}
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Date</TableHead>
            <TableHead>Entry</TableHead>
            <TableHead>Description</TableHead>
            <TableHead className="text-right">Debit</TableHead>
            <TableHead className="text-right">Credit</TableHead>
            <TableHead className="pr-4 text-right">Balance</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow className="bg-secondary/40">
            <TableCell className="pl-4" colSpan={5}>
              Opening balance
            </TableCell>
            <TableCell className="pr-4 text-right font-medium">
              <Amount value={ledger.opening} parens />
            </TableCell>
          </TableRow>
          {ledger.rows.map((r, i) => (
            <TableRow key={`${r.journal_entry_id}-${i}`}>
              <TableCell className="pl-4 whitespace-nowrap">{formatDate(r.entry_date)}</TableCell>
              <TableCell>
                <Link href={`/accounting/entries/${r.journal_entry_id}`} className="num text-brand hover:underline">
                  {formatEntryNumber(r.entry_number ?? 0)}
                </Link>
              </TableCell>
              <TableCell className="max-w-sm truncate">{r.entry_description}</TableCell>
              <TableCell className="text-right">{r.debit ? <Amount value={r.debit} /> : ""}</TableCell>
              <TableCell className="text-right">{r.credit ? <Amount value={r.credit} /> : ""}</TableCell>
              <TableCell className="pr-4 text-right">
                <Amount value={r.running} parens />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow className="bg-transparent font-medium">
            <TableCell className="pl-4 text-muted-foreground" colSpan={3}>
              Net movement in period
            </TableCell>
            <TableCell className="text-right">
              <Amount value={fromPaise(ledger.rows.reduce((s, r) => s + toPaise(r.debit), 0))} />
            </TableCell>
            <TableCell className="text-right">
              <Amount value={fromPaise(ledger.rows.reduce((s, r) => s + toPaise(r.credit), 0))} />
            </TableCell>
            <TableCell className="pr-4 text-right">
              <Amount value={fromPaise(toPaise(ledger.closing) - toPaise(ledger.opening))} parens />
            </TableCell>
          </TableRow>
          <TableRow>
            <TableCell className="pl-4" colSpan={5}>
              Closing balance
            </TableCell>
            <TableCell className="pr-4 text-right">
              <Amount value={ledger.closing} parens />
            </TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </Panel>
  );
}

function Accounts({ ctx, L }: { ctx: BusinessContext; L: L }) {
  const balances = computeBalances(L.accounts, L.posted, { to: ctx.today });
  const groups: AccountType[] = ["asset", "liability", "equity", "revenue", "expense"];
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_320px] [&>*]:min-w-0">
      <Panel bodyClassName="p-0" title="Chart of accounts" description="System accounts are used by posting rules and cannot be deactivated.">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Code</TableHead>
              <TableHead>Account</TableHead>
              <TableHead className="hidden md:table-cell">Category</TableHead>
              <TableHead className="text-right">Balance</TableHead>
              <TableHead className="pr-4 text-right">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((g) => (
              <GroupRows key={g} title={ACCOUNT_TYPE_LABELS[g]}>
                {L.accounts
                  .filter((a) => a.type === g)
                  .map((a) => (
                    <TableRow key={a.id} className={a.is_active ? "" : "opacity-50"}>
                      <TableCell className="num pl-4">{a.code}</TableCell>
                      <TableCell>
                        <Link href={`/accounting?tab=ledger&account=${a.id}`} className="hover:text-brand">
                          {a.name}
                        </Link>
                        {a.is_system ? <span className="ml-2 text-[10px] text-muted-foreground uppercase">system</span> : null}
                      </TableCell>
                      <TableCell className="hidden text-xs text-muted-foreground md:table-cell">{a.category ? CATEGORY_LABELS[a.category] : "—"}</TableCell>
                      <TableCell className="text-right">
                        <Amount value={balances.get(a.id)?.balance ?? 0} parens />
                      </TableCell>
                      <TableCell className="pr-4 text-right">{ctx.can("edit") && !a.is_system ? <AccountToggle id={a.id} active={a.is_active} /> : <StateBadge status={a.is_active ? "active" : "excluded"} label={a.is_active ? "Active" : "Inactive"} />}</TableCell>
                    </TableRow>
                  ))}
              </GroupRows>
            ))}
          </TableBody>
        </Table>
      </Panel>
      {ctx.can("edit") ? (
        <Panel title="Add account" description="Use a code that fits the numbering (1xxx assets … 6xxx expenses).">
          <AccountForm />
        </Panel>
      ) : null}
    </div>
  );
}

function GroupRows({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <TableRow className="bg-secondary/50 hover:bg-secondary/50">
        <TableCell colSpan={5} className="pl-4 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
        </TableCell>
      </TableRow>
      {children}
    </>
  );
}

async function OpenItems({ ctx, items, direction }: { ctx: BusinessContext; items: Awaited<ReturnType<typeof openInvoices>>; direction: "sales" | "purchase" }) {
  const banks = await listBankAccounts(ctx);
  const total = fromPaise(items.reduce((s, i) => s + toPaise(i.outstanding), 0));
  const overdue = fromPaise(items.filter((i) => i.overdue).reduce((s, i) => s + toPaise(i.outstanding), 0));
  return (
    <Panel
      bodyClassName="p-0"
      title={direction === "sales" ? "Accounts receivable" : "Accounts payable"}
      description={`Outstanding ₹${total.toLocaleString("en-IN", { minimumFractionDigits: 2 })} · overdue ₹${overdue.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`}
      action={
        <Link className="text-xs text-brand hover:underline" href={`/reports?type=${direction === "sales" ? "receivables" : "payables"}`}>
          Aging report
        </Link>
      }
    >
      {items.length === 0 ? (
        <div className="p-4">
          <EmptyState title={direction === "sales" ? "No unpaid customer invoices" : "No unpaid vendor bills"} />
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">{direction === "sales" ? "Customer" : "Vendor"}</TableHead>
              <TableHead>Invoice</TableHead>
              <TableHead className="hidden md:table-cell">Invoice date</TableHead>
              <TableHead>Due</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead className="text-right">Outstanding</TableHead>
              <TableHead className="pr-4 text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((i) => (
              <TableRow key={i.id}>
                <TableCell className="pl-4 font-medium">{i.counterparty_name}</TableCell>
                <TableCell className="num">
                  {i.document_id ? (
                    <Link className="text-brand hover:underline" href={`/documents/${i.document_id}`}>
                      {i.invoice_number}
                    </Link>
                  ) : (
                    i.invoice_number
                  )}
                </TableCell>
                <TableCell className="hidden text-muted-foreground md:table-cell">{formatDate(i.invoice_date)}</TableCell>
                <TableCell>
                  <div className="text-xs">{formatDate(i.due_date)}</div>
                  {i.overdue ? <StatusBadge tone="danger">{i.daysOverdue}d overdue</StatusBadge> : <StatusBadge tone="neutral">Not due</StatusBadge>}
                </TableCell>
                <TableCell className="text-right">
                  <Amount value={i.total} />
                </TableCell>
                <TableCell className="text-right font-medium">
                  <Amount value={i.outstanding} />
                  {i.status === "partially_paid" ? <div className="text-[10px] text-muted-foreground">partly paid</div> : null}
                </TableCell>
                <TableCell className="pr-4 text-right">
                  {ctx.can("approve") ? (
                    <RecordPaymentButton invoice={{ id: i.id, label: `${i.invoice_number} · ${i.counterparty_name}`, outstanding: i.outstanding, direction }} banks={banks.map((b) => ({ id: b.id, name: b.name }))} today={ctx.today} />
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Panel>
  );
}

async function Parties({ ctx, L }: { ctx: BusinessContext; L: L }) {
  const [vendors, customers] = await Promise.all([listParties(ctx, "vendors"), listParties(ctx, "customers")]);
  const expenseAccounts = L.accounts.filter((a) => a.is_active && (a.type === "expense" || a.subtype === "fixed_asset")).map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }));
  const revenueAccounts = L.accounts.filter((a) => a.is_active && a.type === "revenue").map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }));
  const totals = new Map<string, number>();
  for (const l of L.posted) {
    const k = l.vendor_id ?? l.customer_id;
    if (k) totals.set(k, (totals.get(k) ?? 0) + 1);
  }
  const section = (title: string, table: "vendors" | "customers", rows: typeof vendors, accounts: { id: string; label: string }[]) => (
    <Panel title={title} bodyClassName="p-0" action={ctx.can("edit") ? <PartyEditor table={table} accounts={accounts} /> : null}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Name</TableHead>
            <TableHead>GSTIN</TableHead>
            <TableHead className="hidden md:table-cell">Default account</TableHead>
            <TableHead className="hidden text-right md:table-cell">Postings</TableHead>
            <TableHead className="pr-4 text-right" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((p) => (
            <TableRow key={p.id}>
              <TableCell className="pl-4 font-medium">{p.name}</TableCell>
              <TableCell className="num text-xs">{p.gstin ?? <span className="text-warning">Missing</span>}</TableCell>
              <TableCell className="hidden text-xs text-muted-foreground md:table-cell">{accounts.find((a) => a.id === p.default_account_id)?.label ?? "—"}</TableCell>
              <TableCell className="num hidden text-right md:table-cell">{totals.get(p.id) ?? 0}</TableCell>
              <TableCell className="pr-4 text-right">{ctx.can("edit") ? <PartyEditor table={table} accounts={accounts} party={p} /> : null}</TableCell>
            </TableRow>
          ))}
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={5} className="py-6 text-center text-xs text-muted-foreground">
                None yet — they are created automatically when documents are approved.
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </Panel>
  );
  return (
    <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
      {section("Vendors", "vendors", vendors, expenseAccounts)}
      {section("Customers", "customers", customers, revenueAccounts)}
    </div>
  );
}


/** Transactions drill-down view — logic lives in src/lib/accounting/drilldown.ts (unit-tested). */
function Lines({ ctx, L, sp }: { ctx: BusinessContext; L: L; sp: Record<string, string | string[] | undefined> }) {
  const q = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const d = drillDown(L, { account: q("account"), type: q("type"), category: q("category"), subtype: q("subtype"), party: q("party"), cash: q("cash"), cashflow: q("cashflow"), from: q("from"), to: q("to") }, ctx.today);
  return <LinesTable rows={d.rows} total={d.total} from={d.from} to={d.to} filters={d.filters} signNote={d.signNote} cash={!!q("cash")} ctx={ctx} />;
}

async function LinesTable({ rows, total, from, to, filters, signNote, cash, ctx }: { rows: DrillDownRow[]; total: number; from: string; to: string; filters: string[]; signNote: string; cash: boolean; ctx: BusinessContext }) {
  const [vendors, customers] = await Promise.all([listParties(ctx, "vendors"), listParties(ctx, "customers")]);
  const partyName = (id: string | null) => (id ? (vendors.find((v) => v.id === id)?.name ?? customers.find((c) => c.id === id)?.name ?? "") : "");
  const sorted = rows;
  return (
    <Panel
      bodyClassName="p-0"
      title={`${sorted.length} posted line${sorted.length === 1 ? "" : "s"} · total ${total.toLocaleString("en-IN", { style: "currency", currency: "INR" })}`}
      description={`${filters.length ? filters.join(" · ") : "All accounts"} · ${cash ? `up to ${formatDate(to)}` : `${formatDate(from)} – ${formatDate(to)}`}. ${signNote}`}
    >
      {sorted.length === 0 ? (
        <div className="p-4">
          <EmptyState title="No posted lines match" description="Only posted entries are included; drafts and entries awaiting approval never affect reported figures." />
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Date</TableHead>
              <TableHead>Entry</TableHead>
              <TableHead>Description</TableHead>
              <TableHead className="hidden md:table-cell">Account</TableHead>
              <TableHead className="hidden lg:table-cell">Vendor / customer</TableHead>
              <TableHead className="pr-4 text-right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((r) => (
              <TableRow key={r.key}>
                <TableCell className="pl-4 whitespace-nowrap text-muted-foreground">{formatDate(r.date)}</TableCell>
                <TableCell>
                  <Link href={`/accounting/entries/${r.entryId}`} className="num font-medium text-brand hover:underline">
                    {formatEntryNumber(r.number)}
                  </Link>
                </TableCell>
                <TableCell className="max-w-sm truncate">{r.description}</TableCell>
                <TableCell className="hidden text-xs text-muted-foreground md:table-cell">{r.account}</TableCell>
                <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">{partyName(r.party) || "—"}</TableCell>
                <TableCell className="pr-4 text-right">
                  <Amount value={r.amount} parens />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="pl-4" colSpan={5}>
                Total
              </TableCell>
              <TableCell className="pr-4 text-right">
                <Amount value={total} parens />
              </TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      )}
    </Panel>
  );
}
