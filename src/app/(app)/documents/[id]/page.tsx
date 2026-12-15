import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { PageSkeleton, Panel, StateBadge, KeyValue, Amount, SyntheticTag } from "@/components/app/primitives";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requirePageContext } from "@/lib/auth/context";
import { getDocument, suggestPostingForDocument } from "@/lib/services/documents";
import { listBankAccounts } from "@/lib/services/bank";
import { invoiceExtractionSchema } from "@/lib/agents/extraction-schema";
import { validateExtraction } from "@/lib/agents/validate-extraction";
import { DOC_TYPE_LABELS, METHOD_LABELS } from "@/lib/labels";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatEntryNumber } from "@/lib/services/accounting";
import { fieldReviews } from "@/lib/services/field-review";
import { nextInQueue } from "@/lib/documents/queue";
import { ReviewWorkspace } from "./review-workspace";

export const metadata: Metadata = { title: "Review document" };

export default function DocumentPage(props: PageProps<"/documents/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <DocumentView params={props.params} />
    </Suspense>
  );
}

async function DocumentView({ params }: { params: PageProps<"/documents/[id]">["params"] }) {
  const ctx = await requirePageContext();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const found = await getDocument(ctx, id);
  if (!found) notFound();
  const { doc, extracted, invoice } = found;
  const pending = await ctx.db.list("documents", { where: [["business_id", "eq", ctx.business.id], ["status", "eq", "needs_review"]], order: [["created_at", "asc"]] });
  const idx = pending.findIndex((x) => x.id === doc.id);
  const queue = {
    position: idx >= 0 ? idx + 1 : null,
    total: pending.length,
    nextId: nextInQueue(pending.map((x) => x.id), doc.id),
  };

  const header = (
    <div className="mb-5">
      <Link href="/documents" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-navy">
        <ChevronLeft className="size-3.5" /> Documents
      </Link>
      {queue.position ? (
        <div className="float-right flex items-center gap-2 text-[12px] text-muted-foreground">
          <span className="num rounded-full bg-warning-soft px-2.5 py-1 font-medium text-[#8a5a12]">
            Review queue · {queue.position} of {queue.total}
          </span>
          {queue.nextId ? (
            <Link href={`/documents/${queue.nextId}`} className="font-medium text-brand hover:underline">
              Skip to next →
            </Link>
          ) : null}
        </div>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <h1 className="truncate text-[22px] leading-7 font-semibold text-navy">{doc.file_name}</h1>
        <StateBadge status={doc.status} label={doc.status === "needs_review" ? "Needs review" : undefined} />
        {doc.is_synthetic ? <SyntheticTag /> : null}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {DOC_TYPE_LABELS[doc.doc_type]} · {Math.max(1, Math.round(doc.size_bytes / 1024))} KB · uploaded {formatDateTime(doc.created_at)}
        {doc.extraction_method ? ` · ${METHOD_LABELS[doc.extraction_method]}` : ""}
      </p>
    </div>
  );

  // Bank statements: show the import summary.
  if (doc.doc_type === "bank_statement") {
    const txns = await ctx.db.list("bank_transactions", { where: [["document_id", "eq", doc.id]], order: [["txn_date", "asc"]] });
    const data = (extracted?.data ?? {}) as { columns?: Record<string, string>; skipped?: { row: number; reason: string }[] };
    return (
      <>
        {header}
        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          <Panel title="Imported transactions" description="Go to Reconciliation to match these with your books." bodyClassName="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Date</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead className="text-right">Debit</TableHead>
                  <TableHead className="text-right">Credit</TableHead>
                  <TableHead className="pr-4 text-right">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {txns.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="pl-4 whitespace-nowrap">{formatDate(t.txn_date)}</TableCell>
                    <TableCell className="max-w-md truncate">{t.description}</TableCell>
                    <TableCell className="text-right">{t.debit ? <Amount value={t.debit} /> : ""}</TableCell>
                    <TableCell className="text-right">{t.credit ? <Amount value={t.credit} /> : ""}</TableCell>
                    <TableCell className="pr-4 text-right">
                      <StateBadge status={t.status} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
          <Panel title="Parser summary">
            <KeyValue label="Transactions imported">{txns.length}</KeyValue>
            {Object.entries(data.columns ?? {}).map(([k, v]) => (
              <KeyValue key={k} label={`Column: ${k}`}>
                {v}
              </KeyValue>
            ))}
            {data.skipped?.length ? (
              <div className="mt-3 rounded-lg bg-warning-soft p-2.5 text-xs text-[#8a5a12]">
                {data.skipped.length} row(s) skipped: {data.skipped.slice(0, 5).map((s) => `row ${s.row} (${s.reason})`).join("; ")}
              </div>
            ) : null}
            {extracted?.warnings?.length ? <p className="mt-3 text-xs text-muted-foreground">{extracted.warnings.join(" ")}</p> : null}
          </Panel>
        </div>
      </>
    );
  }

  const parsed = extracted ? invoiceExtractionSchema.safeParse(extracted.data) : null;
  if (!parsed?.success) {
    return (
      <>
        {header}
        <Panel>
          <p className="text-sm text-muted-foreground">{doc.error_message ?? "No extracted data is available for this document."}</p>
        </Panel>
      </>
    );
  }
  const validation = validateExtraction(parsed.data, { today: ctx.today, businessGstin: ctx.business.gstin, businessName: ctx.business.name });
  const versions = await ctx.db.list("extracted_document_data", { where: [["document_id", "eq", doc.id]] });
  const reviews = fieldReviews(doc, versions);
  const [suggestion, banks, entry] = await Promise.all([
    suggestPostingForDocument(ctx, validation.extraction),
    listBankAccounts(ctx),
    invoice?.journal_entry_id ? ctx.db.getById("journal_entries", invoice.journal_entry_id) : Promise.resolve(null),
  ]);

  return (
    <>
      {header}
      <ReviewWorkspace
        documentId={doc.id}
        fileUrl={`/api/documents/${doc.id}/file`}
        mime={doc.mime_type}
        status={doc.status}
        extraction={validation.extraction}
        warnings={[...validation.blocking.map((b) => `⚠ ${b}`), ...validation.warnings]}
        notes={(extracted?.warnings ?? []).filter((w) => !validation.blocking.includes(w) && !validation.warnings.includes(w))}
        flagged={validation.flaggedFields}
        overall={validation.overallConfidence}
        accounts={suggestion.accounts.filter((a) => a.is_active).map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type, subtype: a.subtype }))}
        allAccounts={suggestion.accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type, subtype: a.subtype }))}
        suggestion={{ accountId: suggestion.suggestion.accountId, confidence: suggestion.suggestion.confidence, rationale: suggestion.suggestion.rationale, method: suggestion.suggestion.method }}
        isSales={suggestion.isSales}
        businessGstin={ctx.business.gstin}
        knownParty={suggestion.party ? suggestion.party.name : null}
        bankAccounts={banks.map((b) => ({ id: b.id, name: b.name, ledgerId: b.ledger_account_id }))}
        can={{ edit: ctx.can("edit"), approve: ctx.can("approve") }}
        version={extracted?.version ?? 1}
        approvedEntry={entry ? { id: entry.id, label: formatEntryNumber(entry.entry_number), status: entry.status } : null}
        queue={queue}
        fieldStatus={Object.fromEntries(reviews.map((r) => [r.key, { status: r.status, source: r.source }]))}
      />
    </>
  );
}
