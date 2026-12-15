import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { ArrowRight, FileSpreadsheet, FileText, Image as ImageIcon, Inbox } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Confidence, EmptyState, PageHeader, PageSkeleton, Panel, StateBadge, StatusBadge, SyntheticTag } from "@/components/app/primitives";
import { requirePageContext } from "@/lib/auth/context";
import { listBankAccounts } from "@/lib/services/bank";
import { listDocumentRequests } from "@/lib/services/ca";
import { DOC_TYPE_LABELS, METHOD_LABELS } from "@/lib/labels";
import { formatDate, formatDateTime } from "@/lib/dates";
import { env, isOpenAIConfigured } from "@/lib/env";
import type { DocStatus, DocType } from "@/lib/db/schema";
import { UploadPanel } from "./upload-panel";
import { DocumentFilters } from "./document-filters";

export const metadata: Metadata = { title: "Documents" };

export default function DocumentsPage(props: PageProps<"/documents">) {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <Documents searchParams={props.searchParams} />
    </Suspense>
  );
}

function FileIcon({ mime }: { mime: string }) {
  if (mime.startsWith("image/")) return <ImageIcon className="size-4 text-muted-foreground" />;
  if (mime.includes("csv") || mime.includes("sheet")) return <FileSpreadsheet className="size-4 text-success" />;
  return <FileText className="size-4 text-danger/80" />;
}

async function Documents({ searchParams }: { searchParams: PageProps<"/documents">["searchParams"] }) {
  const ctx = await requirePageContext();
  const sp = await searchParams;
  const status = typeof sp.status === "string" ? sp.status : "";
  const type = typeof sp.type === "string" ? sp.type : "";
  const q = typeof sp.q === "string" ? sp.q.toLowerCase() : "";
  const [docs, banks, requests, tasks] = await Promise.all([
    ctx.db.list("documents", { where: [["business_id", "eq", ctx.business.id]], order: [["created_at", "desc"]] }),
    listBankAccounts(ctx),
    listDocumentRequests(ctx),
    ctx.db.list("compliance_tasks", { where: [["business_id", "eq", ctx.business.id], ["status", "in", ["pending", "in_progress"]]], order: [["due_date", "asc"]] }),
  ]);
  const filtered = docs.filter((d) => (!status || d.status === status) && (!type || d.doc_type === type) && (!q || d.file_name.toLowerCase().includes(q)));
  const openRequests = requests.filter((r) => r.status === "open");
  const counts = {
    needs_review: docs.filter((d) => d.status === "needs_review").length,
    failed: docs.filter((d) => d.status === "failed").length,
  };

  return (
    <>
      <PageHeader
        title="Documents"
        description="Upload invoices, receipts, credit/debit notes and bank statements. Every extraction is validated and waits for your approval."
        actions={
          counts.needs_review && (ctx.can("edit") || ctx.can("approve")) ? (
            <Button render={<Link href={`/documents/${docs.filter((d) => d.status === "needs_review").sort((a, b) => a.created_at.localeCompare(b.created_at))[0].id}`} />} size="sm">
              Review {counts.needs_review} waiting <ArrowRight />
            </Button>
          ) : null
        }
      />
      {openRequests.length ? (
        <Panel title="Requested by your CA" className="mb-4" description={ctx.can("upload") ? "Upload against a request to mark it fulfilled." : "Someone with upload rights can fulfil these requests."}>
          <ul className="divide-y">
            {openRequests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span>
                  <span className="font-medium text-navy">{r.title}</span>
                  <span className="text-muted-foreground"> · {r.firm?.name}</span>
                  {r.description ? <span className="block text-xs text-muted-foreground">{r.description}</span> : null}
                </span>
                {r.due_date ? <StatusBadge tone={r.due_date < ctx.today ? "danger" : "warning"}>Due {formatDate(r.due_date)}</StatusBadge> : null}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {ctx.can("upload") ? (
        <UploadPanel
          bankAccounts={banks.map((b) => ({ id: b.id, name: b.name }))}
          requests={openRequests.map((r) => ({ id: r.id, title: r.title }))}
          tasks={tasks.map((t) => ({ id: t.id, title: t.title }))}
          maxMb={env.maxUploadMb}
          aiEnabled={isOpenAIConfigured()}
        />
      ) : null}

      <Panel
        className="mt-4"
        title="All documents"
        description={`${docs.length} document(s) · ${counts.needs_review} awaiting review${counts.failed ? ` · ${counts.failed} failed` : ""}`}
        bodyClassName="p-0"
        action={<DocumentFilters status={status} type={type} q={q} />}
      >
        {filtered.length === 0 ? (
          <div className="p-4">
            <EmptyState icon={<Inbox className="size-5" />} title={docs.length ? "No documents match these filters" : "No documents yet"} description="Supported formats: PDF, PNG, JPG, CSV and XLSX." />
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Document</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Confidence</TableHead>
                <TableHead className="hidden md:table-cell">Method</TableHead>
                <TableHead className="hidden pr-4 text-right md:table-cell">Uploaded</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="pl-4">
                    <Link href={`/documents/${d.id}`} className="flex items-center gap-2.5 font-medium text-navy hover:text-brand">
                      <FileIcon mime={d.mime_type} />
                      <span className="max-w-[18rem] truncate">{d.file_name}</span>
                      {d.is_synthetic ? <SyntheticTag /> : null}
                    </Link>
                    {d.error_message && d.status === "failed" ? <div className="mt-0.5 max-w-md truncate pl-6 text-xs text-danger">{d.error_message}</div> : null}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{DOC_TYPE_LABELS[d.doc_type as DocType]}</TableCell>
                  <TableCell>
                    <StateBadge status={d.status as DocStatus} label={d.status === "needs_review" ? "Needs review" : undefined} />
                  </TableCell>
                  <TableCell>{d.doc_type === "bank_statement" ? <span className="text-xs text-muted-foreground">Parsed</span> : <Confidence value={d.overall_confidence} />}</TableCell>
                  <TableCell className="hidden text-xs text-muted-foreground md:table-cell">{d.extraction_method ? METHOD_LABELS[d.extraction_method] : "—"}</TableCell>
                  <TableCell className="hidden pr-4 text-right text-xs text-muted-foreground md:table-cell">{formatDateTime(d.created_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
    </>
  );
}
