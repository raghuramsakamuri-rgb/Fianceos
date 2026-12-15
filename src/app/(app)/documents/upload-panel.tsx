"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, CloudUpload, Download, Loader2, Upload, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

type Result = { fileName: string; ok: boolean; id?: string; status?: string; docType?: string; error?: string | null };

const ACCEPT = ".pdf,.png,.jpg,.jpeg,.csv,.xlsx";

export function UploadPanel({
  bankAccounts,
  requests,
  tasks,
  maxMb,
  aiEnabled,
}: {
  bankAccounts: { id: string; name: string }[];
  requests: { id: string; title: string }[];
  tasks: { id: string; title: string }[];
  maxMb: number;
  aiEnabled: boolean;
}) {
  const router = useRouter();
  const input = React.useRef<HTMLInputElement>(null);
  const [drag, setDrag] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [hintedType, setHintedType] = React.useState("auto");
  const [bankAccountId, setBankAccountId] = React.useState(bankAccounts[0]?.id ?? "");
  const [requestId, setRequestId] = React.useState("");
  const [taskId, setTaskId] = React.useState("");
  const [results, setResults] = React.useState<Result[]>([]);

  async function upload(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    const tooBig = list.find((f) => f.size > maxMb * 1024 * 1024);
    if (tooBig) {
      toast.error(`${tooBig.name} is larger than ${maxMb} MB.`);
      return;
    }
    const fd = new FormData();
    list.slice(0, 5).forEach((f) => fd.append("files", f));
    fd.set("hintedType", hintedType);
    if (bankAccountId) fd.set("bankAccountId", bankAccountId);
    if (requestId) fd.set("documentRequestId", requestId);
    if (taskId) fd.set("complianceTaskId", taskId);
    setBusy(true);
    try {
      const res = await fetch("/api/documents", { method: "POST", body: fd });
      const body = (await res.json()) as { results?: Result[]; error?: string };
      if (!res.ok || !body.results) {
        toast.error(body.error ?? "Upload failed");
        return;
      }
      setResults(body.results);
      const okCount = body.results.filter((r) => r.ok).length;
      if (okCount) toast.success(`${okCount} document${okCount === 1 ? "" : "s"} processed`);
      router.refresh();
      const single = body.results.length === 1 ? body.results[0] : null;
      if (single?.ok && single.status === "needs_review") router.push(`/documents/${single.id}`);
    } catch {
      toast.error("Network error during upload");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  /** One click: fetch a synthetic sample and run it through the normal upload, instead of downloading it. */
  async function uploadSample(path: string) {
    setBusy(true);
    try {
      const res = await fetch(path);
      if (!res.ok) throw new Error();
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? path.split("/").pop()!;
      const blob = await res.blob();
      setBusy(false);
      await upload([new File([blob], name, { type: blob.type })]);
    } catch {
      setBusy(false);
      toast.error("Could not load the sample file");
    }
  }

  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
        <div
          role="button"
          tabIndex={0}
          onClick={() => !busy && input.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            void upload(e.dataTransfer.files);
          }}
          className={cn(
            "flex min-h-40 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed px-6 py-8 text-center transition-colors",
            drag ? "border-brand bg-brand-soft" : "border-border hover:border-brand/50 hover:bg-secondary/50",
            busy && "pointer-events-none opacity-70",
          )}
        >
          {busy ? <Loader2 className="size-7 animate-spin text-brand" /> : <CloudUpload className="size-7 text-brand" />}
          <div className="mt-3 text-sm font-medium text-navy">{busy ? "Reading and validating documents…" : "Drop files here or click to browse"}</div>
          <div className="mt-1 text-xs text-muted-foreground">
            PDF, PNG, JPG, CSV, XLSX · up to {maxMb} MB each · max 5 at a time
          </div>
          <div className="mt-2 text-[11px] text-muted-foreground">
            {aiEnabled ? "Scans and photos are read automatically." : "Text PDFs and CSV/XLSX statements are read automatically. For scans and photos, you type the key fields in during review."}
          </div>
          <input ref={input} type="file" accept={ACCEPT} multiple hidden onChange={(e) => e.target.files && void upload(e.target.files)} />
        </div>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="hintedType">Document type</Label>
            <NativeSelect id="hintedType" value={hintedType} onChange={(e) => setHintedType(e.target.value)}>
              <option value="auto">Detect automatically</option>
              <option value="purchase_invoice">Purchase invoice</option>
              <option value="sales_invoice">Sales invoice</option>
              <option value="receipt">Receipt</option>
              <option value="credit_note">Credit note</option>
              <option value="debit_note">Debit note</option>
              <option value="bank_statement">Bank statement (CSV/XLSX)</option>
              <option value="other">Other financial document</option>
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bank">Bank account (for statements)</Label>
            <NativeSelect id="bank" value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)}>
              {bankAccounts.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          {requests.length ? (
            <div className="space-y-1.5">
              <Label htmlFor="request">Fulfils CA request</Label>
              <NativeSelect id="request" value={requestId} onChange={(e) => setRequestId(e.target.value)}>
                <option value="">— None —</option>
                {requests.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          {tasks.length ? (
            <div className="space-y-1.5">
              <Label htmlFor="task">Supporting document for</Label>
              <NativeSelect id="task" value={taskId} onChange={(e) => setTaskId(e.target.value)}>
                <option value="">— No compliance task —</option>
                {tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          <div className="rounded-lg bg-secondary/70 p-2.5 text-[11px] text-muted-foreground">
            Try it with synthetic samples:
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <Button variant="outline" size="xs" disabled={busy} onClick={() => void uploadSample("/api/samples/invoice.pdf")}>
                <Upload /> Upload a sample invoice
              </Button>
              <Button variant="outline" size="xs" disabled={busy} onClick={() => void uploadSample("/api/samples/bank-statement.csv")}>
                <Upload /> Upload a sample statement
              </Button>
            </div>
            <div className="mt-1.5">
              Or download them:{" "}
              <a href="/api/samples/invoice.pdf" download className="inline-flex items-center gap-0.5 text-brand hover:underline">
                <Download className="size-3" /> invoice
              </a>{" "}
              ·{" "}
              <a href="/api/samples/bank-statement.csv" download className="inline-flex items-center gap-0.5 text-brand hover:underline">
                <Download className="size-3" /> statement
              </a>
            </div>
          </div>
        </div>
      </div>
      {results.length ? (
        <ul className="mt-4 divide-y rounded-lg border text-sm">
          {results.map((r) => (
            <li key={r.fileName} className="flex items-center gap-2.5 px-3 py-2">
              {r.ok ? <CheckCircle2 className="size-4 text-success" /> : <XCircle className="size-4 text-danger" />}
              <span className="min-w-0 flex-1 truncate">{r.fileName}</span>
              <span className={cn("text-xs", r.ok ? "text-muted-foreground" : "text-danger")}>
                {r.ok ? (r.status === "needs_review" ? "Ready for review" : r.status === "approved" ? (r.docType === "bank_statement" ? "Statement imported" : "Stored") : r.error ?? r.status) : r.error}
              </span>
              {r.ok && r.id ? (
                <Button variant="ghost" size="xs" onClick={() => router.push(`/documents/${r.id}`)}>
                  Open
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
