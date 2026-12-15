import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft, FileText, Sparkles } from "lucide-react";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Amount, KeyValue, PageSkeleton, Panel, StateBadge, StatusBadge, SyntheticTag, Confidence } from "@/components/app/primitives";
import { requirePageContext } from "@/lib/auth/context";
import { formatEntryNumber, listAccounts } from "@/lib/services/accounting";
import { getAdminStore } from "@/lib/auth/session";
import { formatDate, formatDateTime } from "@/lib/dates";
import { fromPaise, toPaise } from "@/lib/money";
import { EntryForm } from "../../entry-form";
import { EntryActions, ReclassifyButton } from "./entry-actions";

export const metadata: Metadata = { title: "Journal entry" };

export default function EntryPage(props: PageProps<"/accounting/entries/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <Entry params={props.params} />
    </Suspense>
  );
}

async function Entry({ params }: { params: PageProps<"/accounting/entries/[id]">["params"] }) {
  const ctx = await requirePageContext();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const entry = await ctx.db.getById("journal_entries", id);
  if (!entry || entry.business_id !== ctx.business.id) notFound();
  const [lines, accounts, vendors, customers, audits, doc, match] = await Promise.all([
    ctx.db.list("journal_entry_lines", { where: [["journal_entry_id", "eq", id]], order: [["line_order", "asc"]] }),
    listAccounts(ctx.db, ctx.business.id),
    ctx.db.list("vendors", { where: [["business_id", "eq", ctx.business.id]] }),
    ctx.db.list("customers", { where: [["business_id", "eq", ctx.business.id]] }),
    ctx.db.list("audit_logs", { where: [["business_id", "eq", ctx.business.id], ["entity_id", "eq", id]], order: [["created_at", "desc"]] }),
    entry.source_document_id ? ctx.db.getById("documents", entry.source_document_id) : Promise.resolve(null),
    ctx.db.findOne("reconciliation_matches", [["journal_entry_id", "eq", id], ["status", "eq", "confirmed"]]),
  ]);
  // Linked records: the invoice this entry created or paid, and the bank line it is matched to.
  const [createdInvoices, payments, matchedTxn] = await Promise.all([
    ctx.db.list("invoices", { where: [["business_id", "eq", ctx.business.id], ["journal_entry_id", "eq", id]] }),
    ctx.db.list("payments", { where: [["business_id", "eq", ctx.business.id], ["journal_entry_id", "eq", id]] }),
    match ? ctx.db.getById("bank_transactions", match.bank_transaction_id) : Promise.resolve(null),
  ]);
  const paidInvoices = payments.length ? await ctx.db.list("invoices", { where: [["id", "in", payments.map((p) => p.invoice_id)]] }) : [];
  const userIds = [...new Set([entry.created_by, entry.approved_by, ...audits.map((a) => a.actor_id)].filter(Boolean) as string[])];
  const users = userIds.length ? await getAdminStore().list("users", { where: [["id", "in", userIds]] }) : [];
  const who = (uid: string | null) => (uid ? (users.find((u) => u.id === uid)?.full_name ?? users.find((u) => u.id === uid)?.email ?? "User") : "System");
  const acc = (aid: string) => accounts.find((a) => a.id === aid);
  const dr = fromPaise(lines.reduce((s, l) => s + toPaise(l.debit), 0));
  const cr = fromPaise(lines.reduce((s, l) => s + toPaise(l.credit), 0));
  const [reversal, original] = await Promise.all([
    entry.reversed_by_entry_id ? ctx.db.getById("journal_entries", entry.reversed_by_entry_id) : Promise.resolve(null),
    entry.reversal_of_entry_id ? ctx.db.getById("journal_entries", entry.reversal_of_entry_id) : Promise.resolve(null),
  ]);
  const editable = entry.status !== "posted" && ctx.can("edit");
  // Approval queue: pending entries, oldest first.
  const pendingQueue = (await ctx.db.list("journal_entries", { where: [["business_id", "eq", ctx.business.id], ["status", "eq", "pending_approval"]], order: [["entry_date", "asc"], ["entry_number", "asc"]] }));
  const qIdx = pendingQueue.findIndex((e) => e.id === entry.id);
  const nextId = pendingQueue.filter((e) => e.id !== entry.id)[qIdx >= 0 ? qIdx : 0]?.id ?? null;

  return (
    <>
      <div className="mb-2 flex items-center justify-between gap-3">
        <Link href="/accounting" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-navy">
          <ChevronLeft className="size-3.5" /> Journal entries
        </Link>
        {qIdx >= 0 ? (
          <span className="flex items-center gap-2 text-[12px]">
            <span className="num rounded-full bg-warning-soft px-2.5 py-1 font-medium text-[#8a5a12]">
              Approval queue · {qIdx + 1} of {pendingQueue.length}
            </span>
            {nextId ? (
              <Link href={`/accounting/entries/${nextId}`} className="font-medium text-brand hover:underline">
                Skip to next →
              </Link>
            ) : null}
          </span>
        ) : null}
      </div>
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="num text-xl font-semibold tracking-tight text-navy">{formatEntryNumber(entry.entry_number)}</h1>
            <StateBadge status={entry.status} label={entry.status === "pending_approval" ? "Pending approval" : undefined} />
            {entry.ai_suggested ? (
              <StatusBadge tone="info" dot={false}>
                <Sparkles className="size-3" /> AI-suggested
              </StatusBadge>
            ) : null}
            {entry.is_synthetic ? <SyntheticTag /> : null}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{entry.description}</p>
        </div>
        <EntryActions
          entryId={entry.id}
          status={entry.status}
          reversed={!!entry.reversed_by_entry_id}
          can={{ edit: ctx.can("edit"), approve: ctx.can("approve") }}
          today={ctx.today}
          nextId={nextId}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_320px] [&>*]:min-w-0">
        <div className="space-y-4">
          {editable ? (
            <Panel title="Edit entry" description="Drafts and pending entries can be edited. Once posted, an entry can only be reversed or reclassified.">
              <EntryForm
                entryId={entry.id}
                alreadyPending={entry.status === "pending_approval"}
                accounts={accounts.filter((a) => a.is_active).map((a) => ({ id: a.id, label: `${a.code} · ${a.name}`, type: a.type }))}
                today={ctx.today}
                canApprove={ctx.can("approve")}
                initial={{
                  entryDate: entry.entry_date,
                  description: entry.description,
                  lines: lines.map((l) => ({ account_id: l.account_id, debit: l.debit ? String(l.debit) : "", credit: l.credit ? String(l.credit) : "", description: l.description ?? "" })),
                }}
              />
            </Panel>
          ) : (
            <Panel title="Lines" bodyClassName="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">Account</TableHead>
                    <TableHead>Note / party</TableHead>
                    <TableHead className="text-right">Debit</TableHead>
                    <TableHead className="text-right">Credit</TableHead>
                    <TableHead className="pr-4" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lines.map((l) => {
                    const a = acc(l.account_id);
                    const party = vendors.find((v) => v.id === l.vendor_id)?.name ?? customers.find((c) => c.id === l.customer_id)?.name;
                    return (
                      <TableRow key={l.id}>
                        <TableCell className="pl-4">
                          <Link href={`/accounting?tab=ledger&account=${l.account_id}`} className="hover:text-brand">
                            <span className="num text-muted-foreground">{a?.code}</span> {a?.name}
                          </Link>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {l.description}
                          {party ? <div>{party}</div> : null}
                        </TableCell>
                        <TableCell className="text-right">{l.debit ? <Amount value={l.debit} /> : ""}</TableCell>
                        <TableCell className="text-right">{l.credit ? <Amount value={l.credit} /> : ""}</TableCell>
                        <TableCell className="pr-4 text-right">
                          {a && (a.type === "expense" || a.type === "revenue") && ctx.can("approve") && entry.status !== "rejected" ? (
                            <ReclassifyButton
                              lineId={l.id}
                              current={l.account_id}
                              today={ctx.today}
                              options={accounts.filter((x) => x.is_active && x.type === a.type).map((x) => ({ id: x.id, label: `${x.code} · ${x.name}` }))}
                              posted={entry.status === "posted"}
                            />
                          ) : null}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell className="pl-4" colSpan={2}>
                      Total {dr === cr ? <StatusBadge tone="success">Balanced</StatusBadge> : <StatusBadge tone="danger">Unbalanced</StatusBadge>}
                    </TableCell>
                    <TableCell className="text-right">
                      <Amount value={dr} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Amount value={cr} />
                    </TableCell>
                    <TableCell />
                  </TableRow>
                </TableFooter>
              </Table>
            </Panel>
          )}
          <Panel title="Audit trail" description="Append-only record of every action on this entry.">
            {audits.length ? (
              <ol className="relative space-y-4 border-l pl-4">
                {audits.map((a) => (
                  <li key={a.id} className="text-sm">
                    <span className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full border-2 border-card bg-brand" />
                    <div className="text-navy">{a.summary}</div>
                    <div className="text-xs text-muted-foreground">
                      {who(a.actor_id)} · {a.actor_type} · {formatDateTime(a.created_at)}
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-xs text-muted-foreground">No audit events recorded.</p>
            )}
          </Panel>
        </div>
        <div className="space-y-4">
          <Panel title="Details">
            <KeyValue label="Entry date">{formatDate(entry.entry_date)}</KeyValue>
            <KeyValue label="Source">
              <span className="capitalize">{entry.source_type.replace("_", " ")}</span>
            </KeyValue>
            <KeyValue label="Created by">{who(entry.created_by)}</KeyValue>
            <KeyValue label="Created">{formatDateTime(entry.created_at)}</KeyValue>
            {entry.posted_at ? <KeyValue label="Posted">{formatDateTime(entry.posted_at)}</KeyValue> : null}
            {entry.approved_by ? <KeyValue label="Approved by">{who(entry.approved_by)}</KeyValue> : null}
            {entry.rejected_reason ? <KeyValue label="Rejection reason">{entry.rejected_reason}</KeyValue> : null}
            <KeyValue label="Bank reconciliation">{match ? <StatusBadge tone="success">Matched</StatusBadge> : <span className="text-muted-foreground">Not matched</span>}</KeyValue>
            {reversal ? (
              <KeyValue label="Reversed by">
                <Link className="text-brand hover:underline" href={`/accounting/entries/${reversal.id}`}>
                  {formatEntryNumber(reversal.entry_number)}
                </Link>
              </KeyValue>
            ) : null}
            {original ? (
              <KeyValue label="Reverses">
                <Link className="text-brand hover:underline" href={`/accounting/entries/${original.id}`}>
                  {formatEntryNumber(original.entry_number)}
                </Link>
              </KeyValue>
            ) : null}
          </Panel>
          <Panel title="Linked records" description="Where this entry came from and what it affects.">
            <ul className="space-y-2 text-[13px]">
              {createdInvoices.map((inv) => (
                <li key={inv.id} className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{inv.direction === "sales" ? "Sales" : "Purchase"} {inv.kind.replace("_", " ")}</span>
                  <Link className="num text-brand hover:underline" href={`/accounting?tab=${inv.direction === "sales" ? "receivables" : "payables"}`}>
                    {inv.invoice_number} · {inv.counterparty_name}
                  </Link>
                </li>
              ))}
              {payments.map((p) => {
                const inv = paidInvoices.find((i) => i.id === p.invoice_id);
                return (
                  <li key={p.id} className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Payment against</span>
                    {inv?.journal_entry_id ? (
                      <Link className="num text-brand hover:underline" href={`/accounting/entries/${inv.journal_entry_id}`}>
                        {inv.invoice_number} · <Amount value={p.amount} />
                      </Link>
                    ) : (
                      <span>{inv?.invoice_number}</span>
                    )}
                  </li>
                );
              })}
              {matchedTxn ? (
                <li className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Bank line</span>
                  <Link className="max-w-[14rem] truncate text-brand hover:underline" href="/reconciliation?view=all" title={matchedTxn.description}>
                    {formatDate(matchedTxn.txn_date)} · {matchedTxn.description}
                  </Link>
                </li>
              ) : null}
              {doc ? (
                <li className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Source document</span>
                  <Link href={`/documents/${doc.id}`} className="max-w-[14rem] truncate text-brand hover:underline">
                    {doc.file_name}
                  </Link>
                </li>
              ) : null}
              {!createdInvoices.length && !payments.length && !matchedTxn && !doc ? <li className="text-muted-foreground">Manual entry — no linked source records.</li> : null}
            </ul>
          </Panel>
          {doc ? (
            <Panel title="Source document">
              <Link href={`/documents/${doc.id}`} className="flex items-center gap-2 text-sm text-brand hover:underline">
                <FileText className="size-4" /> {doc.file_name}
              </Link>
            </Panel>
          ) : null}
          {entry.ai_suggested ? (
            <Panel title="AI rationale">
              <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                Confidence <Confidence value={entry.ai_confidence} />
              </div>
              <p className="text-xs text-muted-foreground">{entry.ai_rationale ?? "Suggested from the source document by the Accounting Agent."}</p>
              <p className="mt-2 text-[11px] text-muted-foreground">AI suggestions are never posted without approval by a user with approval rights.</p>
            </Panel>
          ) : null}
        </div>
      </div>
    </>
  );
}
