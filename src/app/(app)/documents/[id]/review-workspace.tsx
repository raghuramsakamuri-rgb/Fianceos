"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Info, Loader2, Plus, RefreshCw, Sparkles, Trash2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Confidence, Panel, StatusBadge, Amount } from "@/components/app/primitives";
import { ActionButton, showResult } from "@/components/app/client-helpers";
import { toast } from "sonner";
import { approveDocumentAction, deleteDocumentAction, rejectDocumentAction, reprocessDocumentAction, saveExtractionAction } from "@/app/actions/documents";
import { FIELD_LABELS, REVIEW_THRESHOLD, type FieldKey, type InvoiceExtraction } from "@/lib/agents/extraction-schema";
import { buildInvoicePosting, inputTaxCreditAvailable } from "@/lib/accounting/posting-rules";
import type { AccountRow } from "@/lib/db/schema";
import { DOC_TYPE_LABELS } from "@/lib/labels";
import { cn } from "@/lib/utils";

type Acc = { id: string; code: string; name: string; type: string; subtype: string };

interface Props {
  documentId: string;
  fileUrl: string;
  mime: string;
  status: string;
  extraction: InvoiceExtraction;
  warnings: string[];
  notes: string[];
  flagged: FieldKey[];
  overall: number;
  accounts: Acc[];
  allAccounts: Acc[];
  suggestion: { accountId: string; confidence: number; rationale: string; method: string };
  isSales: boolean;
  /** The business's own GSTIN: input tax credit needs it (see inputTaxCreditAvailable). */
  businessGstin: string | null;
  knownParty: string | null;
  bankAccounts: { id: string; name: string; ledgerId: string }[];
  can: { edit: boolean; approve: boolean };
  version: number;
  approvedEntry: { id: string; label: string; status: string } | null;
  /** Review queue: the next pending document (if any) and this document's position. */
  queue: { position: number | null; total: number; nextId: string | null };
  /** Per-field review status and source reference (derived from extraction versions). */
  fieldStatus: Record<string, { status: "needs_review" | "unreviewed" | "corrected" | "confirmed"; source: string }>;
}

const FIELD_STATUS_STYLE = {
  needs_review: { label: "Needs review", cls: "bg-warning-soft text-[#8a5a12]" },
  unreviewed: { label: "Unreviewed", cls: "bg-secondary text-muted-foreground" },
  corrected: { label: "Corrected", cls: "bg-brand-soft text-brand" },
  confirmed: { label: "Confirmed", cls: "bg-success-soft text-success" },
} as const;

const TEXT_FIELDS: FieldKey[] = ["seller_name", "seller_gstin", "buyer_name", "buyer_gstin", "invoice_number", "place_of_supply"];
const DATE_FIELDS: FieldKey[] = ["invoice_date", "due_date"];
const MONEY: FieldKey[] = ["subtotal", "cgst", "sgst", "igst", "total_tax", "grand_total"];

export function ReviewWorkspace(p: Props) {
  const router = useRouter();
  const [ex, setEx] = React.useState<InvoiceExtraction>(p.extraction);
  const [dirty, setDirty] = React.useState(false);
  const [saving, startSave] = React.useTransition();
  const [approving, startApprove] = React.useTransition();
  const [accountId, setAccountId] = React.useState(p.suggestion.accountId);
  const [settlement, setSettlement] = React.useState<"credit" | "paid">(p.extraction.payment_status.value === "paid" || p.extraction.doc_type.value === "receipt" ? "paid" : "credit");
  const [bankAccountId, setBankAccountId] = React.useState(p.bankAccounts[0]?.id ?? "");
  const readOnly = !p.can.edit || p.status === "approved" || p.status === "rejected";

  const setField = (key: FieldKey, value: string | number | null) => {
    setDirty(true);
    setEx((cur) => ({ ...cur, [key]: { value, confidence: 1 } }) as InvoiceExtraction);
  };

  // Live, deterministic preview of the journal entry the approval will create.
  const isSales = ex.doc_type.value === "sales_invoice" || (p.isSales && (ex.doc_type.value === "credit_note" || ex.doc_type.value === "debit_note"));
  const bankLedger = p.bankAccounts.find((b) => b.id === bankAccountId)?.ledgerId ?? null;
  const preview = React.useMemo(() => {
    if (ex.subtotal.value === null || ex.grand_total.value === null) return null;
    const kind = ex.doc_type.value === "credit_note" ? "credit_note" : ex.doc_type.value === "debit_note" ? "debit_note" : "invoice";
    try {
      return buildInvoicePosting(
        {
          direction: isSales ? "sales" : "purchase",
          inputTaxCredit: inputTaxCreditAvailable(isSales ? "sales" : "purchase", p.businessGstin, ex.seller_gstin.value as string | null),
          kind,
          subtotal: ex.subtotal.value,
          cgst: ex.cgst.value ?? 0,
          sgst: ex.sgst.value ?? 0,
          igst: ex.igst.value ?? 0,
          total: ex.grand_total.value,
          mainAccountId: accountId,
          settlementAccountId: settlement === "paid" || ex.doc_type.value === "receipt" ? bankLedger : null,
          label: "",
        },
        p.allAccounts as unknown as AccountRow[],
      );
    } catch {
      return null;
    }
  }, [ex, accountId, settlement, bankLedger, isSales, p.allAccounts, p.businessGstin]);
  const accName = (id: string) => {
    const a = p.allAccounts.find((x) => x.id === id);
    return a ? `${a.code} · ${a.name}` : id;
  };
  const mainOptions = p.accounts.filter((a) => (isSales ? a.type === "revenue" : a.type === "expense" || a.subtype === "fixed_asset" || a.subtype === "inventory" || a.subtype === "current_asset"));

  // After a decision, keep the reviewer moving through the queue.
  const goNext = () => {
    if (p.queue.nextId) router.push(`/documents/${p.queue.nextId}`);
    else {
      router.push("/documents");
      toast.success("Review queue cleared — nothing else is waiting.");
    }
  };

  const save = () =>
    startSave(async () => {
      const r = await saveExtractionAction(p.documentId, ex);
      showResult(r);
      if (r.ok) {
        setDirty(false);
        router.refresh();
      }
    });

  const approve = (post: boolean) =>
    startApprove(async () => {
      if (dirty) {
        const s = await saveExtractionAction(p.documentId, ex);
        if (!s.ok) {
          showResult(s);
          return;
        }
        setDirty(false);
      }
      const r = await approveDocumentAction(p.documentId, { accountId, post, settlement, bankAccountId: bankAccountId || null });
      showResult(r);
      if (r.ok) goNext();
    });

  const fieldRow = (key: FieldKey, kind: "text" | "date" | "money") => {
    const f = ex[key] as { value: string | number | null; confidence: number };
    const flagged = p.flagged.includes(key) || (f.value === null && ["invoice_number", "invoice_date", "subtotal", "grand_total"].includes(key));
    return (
      <div key={key} className={cn("grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 rounded-md px-2 py-1.5", flagged && "bg-warning-soft/60")}>
        <Label htmlFor={key} className="text-xs font-normal text-muted-foreground">
          {FIELD_LABELS[key]}
          {flagged ? <AlertTriangle className="ml-1 inline size-3 text-warning" aria-label="Needs review" /> : null}
        </Label>
        <Input
          id={key}
          disabled={readOnly}
          type={kind === "date" ? "date" : kind === "money" ? "number" : "text"}
          step={kind === "money" ? "0.01" : undefined}
          value={f.value === null ? "" : String(f.value)}
          placeholder={f.value === null ? "Not found on document" : undefined}
          className={cn("h-8", kind === "money" && "num text-right", (key === "seller_gstin" || key === "buyer_gstin") && "uppercase")}
          onChange={(e) => {
            const raw = e.target.value;
            if (kind === "money") setField(key, raw === "" ? null : Math.round(Number(raw) * 100) / 100);
            else setField(key, raw === "" ? null : raw);
          }}
        />
        <span className="flex items-center gap-1.5">
          {p.fieldStatus[key] ? (
            <span title={`Source: ${p.fieldStatus[key].source}`} className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap", FIELD_STATUS_STYLE[p.fieldStatus[key].status].cls)}>
              {FIELD_STATUS_STYLE[p.fieldStatus[key].status].label}
            </span>
          ) : null}
          <Confidence value={f.value === null ? 0 : f.confidence} compact />
        </span>
      </div>
    );
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] [&>*]:min-w-0">
      <Panel
        title="Original document"
        bodyClassName="p-0"
        className="xl:sticky xl:top-20 xl:self-start"
        action={
          <a href={p.fileUrl} target="_blank" rel="noopener" className="text-xs text-brand hover:underline">
            Open original
          </a>
        }
      >
        {p.mime === "application/pdf" ? (
          <iframe src={`${p.fileUrl}#navpanes=0&view=FitH`} title="Document preview" className="h-[70vh] w-full rounded-b-xl" />
        ) : p.mime.startsWith("image/") ? (
          // eslint-disable-next-line @next/next/no-img-element -- authenticated, same-origin file route
          <img src={p.fileUrl} alt="Uploaded document" className="max-h-[70vh] w-full rounded-b-xl object-contain" />
        ) : (
          <div className="p-4 text-sm text-muted-foreground">
            Preview not available. <a className="text-brand" href={p.fileUrl}>Download file</a>
          </div>
        )}
      </Panel>

      <div className="space-y-4">
        <Panel
          title={
            <span className="flex items-center gap-2">
              Extracted data <span className="text-xs font-normal text-muted-foreground">v{p.version}</span>
            </span>
          }
          description="Edit anything that is wrong. Highlighted fields have low confidence or failed validation. Hover a status to see the field's source."
          action={
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              Overall <Confidence value={p.overall} />
            </span>
          }
        >
          {p.warnings.length ? (
            <div className="mb-4 space-y-1 rounded-lg border border-warning/40 bg-warning-soft p-3 text-xs text-[#8a5a12]">
              {p.warnings.map((w) => (
                <div key={w} className="flex gap-1.5">
                  <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                  {w.replace(/^⚠ /, "")}
                </div>
              ))}
            </div>
          ) : (
            <div className="mb-4 flex items-center gap-1.5 rounded-lg bg-success-soft p-2.5 text-xs text-success">
              <CheckCircle2 className="size-3.5" /> Totals, tax split, GSTINs and dates passed validation.
            </div>
          )}
          <div className="mb-3 grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 px-2">
            <Label htmlFor="doc_type" className="text-xs font-normal text-muted-foreground">
              Document type
            </Label>
            <NativeSelect
              id="doc_type"
              disabled={readOnly}
              value={ex.doc_type.value}
              onChange={(e) => {
                setDirty(true);
                setEx((c) => ({ ...c, doc_type: { value: e.target.value as InvoiceExtraction["doc_type"]["value"], confidence: 1 } }));
              }}
            >
              {Object.entries(DOC_TYPE_LABELS)
                .filter(([k]) => k !== "bank_statement")
                .map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
            </NativeSelect>
            <Confidence value={ex.doc_type.confidence} compact />
          </div>
          <div className="grid gap-x-4 lg:grid-cols-1">
            <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Parties & identifiers</div>
            {TEXT_FIELDS.map((k) => fieldRow(k, "text"))}
            {DATE_FIELDS.map((k) => fieldRow(k, "date"))}
            <div className="mt-3 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Amounts (₹)</div>
            {MONEY.map((k) => fieldRow(k, "money"))}
            <div className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 px-2 py-1.5">
              <Label htmlFor="payment_status" className="text-xs font-normal text-muted-foreground">
                Payment status
              </Label>
              <NativeSelect
                id="payment_status"
                disabled={readOnly}
                value={ex.payment_status.value}
                onChange={(e) => {
                  setDirty(true);
                  setEx((c) => ({ ...c, payment_status: { value: e.target.value as InvoiceExtraction["payment_status"]["value"], confidence: 1 } }));
                }}
              >
                <option value="unknown">Unknown</option>
                <option value="unpaid">Unpaid</option>
                <option value="partially_paid">Partially paid</option>
                <option value="paid">Paid</option>
              </NativeSelect>
              <Confidence value={ex.payment_status.confidence} compact />
            </div>
          </div>

          <div className="mt-4">
            <div className="mb-2 flex items-center justify-between">
              <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Line items ({ex.line_items.length})</div>
              {!readOnly ? (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setDirty(true);
                    setEx((c) => ({ ...c, line_items: [...c.line_items, { description: "", hsn_sac: null, quantity: null, rate: null, amount: null, tax_rate: null }] }));
                  }}
                >
                  <Plus /> Add line
                </Button>
              ) : null}
            </div>
            {ex.line_items.length ? (
              <div className="overflow-x-auto rounded-lg border">
                <table className="data-table w-full text-xs">
                  <thead className="bg-secondary/60 text-muted-foreground">
                    <tr>
                      <th className="px-2 py-1.5 text-left font-medium">Description</th>
                      <th className="px-2 text-left font-medium">HSN/SAC</th>
                      <th className="px-2 text-right font-medium">Qty</th>
                      <th className="px-2 text-right font-medium">Rate</th>
                      <th className="px-2 text-right font-medium">Amount</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {ex.line_items.map((li, i) => {
                      const upd = (patch: Partial<typeof li>) => {
                        setDirty(true);
                        setEx((c) => ({ ...c, line_items: c.line_items.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
                      };
                      const num = (v: string) => (v === "" ? null : Number(v));
                      return (
                        <tr key={i} className="border-t">
                          <td className="p-1">
                            <Input disabled={readOnly} className="h-7 text-xs" value={li.description} onChange={(e) => upd({ description: e.target.value })} />
                          </td>
                          <td className="w-24 p-1">
                            <Input disabled={readOnly} className="h-7 text-xs" value={li.hsn_sac ?? ""} onChange={(e) => upd({ hsn_sac: e.target.value || null })} />
                          </td>
                          <td className="w-16 p-1">
                            <Input disabled={readOnly} type="number" className="num h-7 text-right text-xs" value={li.quantity ?? ""} onChange={(e) => upd({ quantity: num(e.target.value) })} />
                          </td>
                          <td className="w-24 p-1">
                            <Input disabled={readOnly} type="number" className="num h-7 text-right text-xs" value={li.rate ?? ""} onChange={(e) => upd({ rate: num(e.target.value) })} />
                          </td>
                          <td className="w-28 p-1">
                            <Input disabled={readOnly} type="number" className="num h-7 text-right text-xs" value={li.amount ?? ""} onChange={(e) => upd({ amount: num(e.target.value) })} />
                          </td>
                          <td className="w-8 p-1">
                            {!readOnly ? (
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label="Remove line"
                                onClick={() => {
                                  setDirty(true);
                                  setEx((c) => ({ ...c, line_items: c.line_items.filter((_, j) => j !== i) }));
                                }}
                              >
                                <Trash2 />
                              </Button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">No line items were read from this document.</p>
            )}
          </div>
          {p.notes.length ? (
            <div className="mt-4 space-y-1 text-[11px] text-muted-foreground">
              {p.notes.map((n) => (
                <div key={n} className="flex gap-1.5">
                  <Info className="mt-0.5 size-3 shrink-0" />
                  {n}
                </div>
              ))}
            </div>
          ) : null}
          {!readOnly ? (
            <div className="mt-4 flex items-center justify-end gap-2 border-t pt-3">
              {dirty ? <span className="mr-auto text-xs text-warning">Unsaved changes</span> : null}
              <Button variant="outline" size="sm" disabled={!dirty || saving} onClick={save}>
                {saving ? <Loader2 className="animate-spin" /> : null}
                Save corrections
              </Button>
            </div>
          ) : null}
        </Panel>

        {p.status === "approved" ? (
          <Panel title="Approved">
            <p className="text-sm text-muted-foreground">
              This document has been recorded.{" "}
              {p.approvedEntry ? (
                <Link className="text-brand hover:underline" href={`/accounting/entries/${p.approvedEntry.id}`}>
                  View journal entry {p.approvedEntry.label} ({p.approvedEntry.status.replace("_", " ")})
                </Link>
              ) : null}
            </p>
          </Panel>
        ) : p.status === "rejected" ? (
          <Panel title="Rejected">
            <p className="text-sm text-muted-foreground">This document was rejected and will not be recorded.</p>
            <div className="mt-3 flex gap-2">
              <ActionButton action={() => deleteDocumentAction(p.documentId)} confirm="Delete this rejected document?" variant="destructive">
                <Trash2 /> Delete
              </ActionButton>
            </div>
          </Panel>
        ) : (
          <Panel
            title={
              <span className="flex items-center gap-2">
                <Sparkles className="size-4 text-brand" /> Accounting suggestion
              </span>
            }
            description="Suggested by the Accounting Agent. The debit/credit structure comes from deterministic GST posting rules."
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="account">{isSales ? "Revenue account" : "Expense / asset account"}</Label>
                <NativeSelect id="account" value={accountId} onChange={(e) => setAccountId(e.target.value)} disabled={readOnly}>
                  {mainOptions.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </NativeSelect>
                <p className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  <Confidence value={p.suggestion.confidence} /> {p.suggestion.rationale}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="settlement">Settlement</Label>
                <NativeSelect id="settlement" value={settlement} onChange={(e) => setSettlement(e.target.value as "credit" | "paid")} disabled={readOnly || ex.doc_type.value === "receipt"}>
                  <option value="credit">{isSales ? "On credit (receivable)" : "On credit (payable)"}</option>
                  <option value="paid">Already paid</option>
                </NativeSelect>
              </div>
              {settlement === "paid" || ex.doc_type.value === "receipt" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="bank">Paid through</Label>
                  <NativeSelect id="bank" value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)}>
                    {p.bankAccounts.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              ) : null}
            </div>
            <div className="mt-3 text-xs text-muted-foreground">
              {isSales ? "Customer" : "Vendor"}: {(isSales ? ex.buyer_name.value : ex.seller_name.value) ?? "—"}{" "}
              {p.knownParty ? <StatusBadge tone="success">Existing {isSales ? "customer" : "vendor"}</StatusBadge> : <StatusBadge tone="info">New {isSales ? "customer" : "vendor"} will be created</StatusBadge>}
            </div>

            <div className="mt-4 overflow-x-auto rounded-lg border">
              <table className="data-table w-full text-xs">
                <thead className="bg-secondary/60 text-muted-foreground">
                  <tr>
                    <th className="px-3 py-1.5 text-left font-medium">Account</th>
                    <th className="px-3 text-right font-medium">Debit</th>
                    <th className="px-3 text-right font-medium">Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {preview?.ok ? (
                    <>
                      {preview.lines.map((l, i) => (
                        <tr key={i} className="border-t">
                          <td className="px-3 py-1.5">{accName(l.account_id)}</td>
                          <td className="px-3 text-right">{l.debit ? <Amount value={l.debit} /> : ""}</td>
                          <td className="px-3 text-right">{l.credit ? <Amount value={l.credit} /> : ""}</td>
                        </tr>
                      ))}
                      <tr className="border-t bg-secondary/40 font-medium">
                        <td className="px-3 py-1.5">Total (balanced)</td>
                        <td className="px-3 text-right">
                          <Amount value={preview.lines.reduce((s, l) => s + l.debit, 0)} />
                        </td>
                        <td className="px-3 text-right">
                          <Amount value={preview.lines.reduce((s, l) => s + l.credit, 0)} />
                        </td>
                      </tr>
                    </>
                  ) : (
                    <tr>
                      <td colSpan={3} className="px-3 py-3 text-danger">
                        {preview?.errors.join(" ") ?? "Enter the subtotal and grand total to preview the entry."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {preview?.notes.length ? <p className="mt-2 text-[11px] text-muted-foreground">{preview.notes.join(" ")}</p> : null}

            {p.can.edit || p.can.approve ? (
              <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t pt-4">
                <ActionButton
                  variant="ghost"
                  action={() => reprocessDocumentAction(p.documentId)}
                  confirm="Re-run extraction? Your unsaved corrections will be lost; saved versions are kept in history."
                >
                  <RefreshCw /> Re-process
                </ActionButton>
                <ActionButton
                  variant="destructive"
                  action={async () => {
                    const reason = window.prompt("Reason for rejecting this document?") ?? "";
                    return rejectDocumentAction(p.documentId, reason);
                  }}
                  onDone={(r) => r.ok && goNext()}
                  disabled={!p.can.approve}
                >
                  <XCircle /> Reject
                </ActionButton>
                <Button variant="outline" size="sm" disabled={approving || !preview?.ok} onClick={() => approve(false)}>
                  Approve · send entry for review
                </Button>
                {p.can.approve ? (
                  <Button size="sm" disabled={approving || !preview?.ok} onClick={() => approve(true)}>
                    {approving ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}
                    Approve & post
                  </Button>
                ) : null}
              </div>
            ) : null}
            {ex.grand_total.confidence < REVIEW_THRESHOLD || p.flagged.length ? (
              <p className="mt-2 text-right text-[11px] text-muted-foreground">Low-confidence fields are highlighted — please confirm them before approving.</p>
            ) : null}
          </Panel>
        )}
      </div>
    </div>
  );
}
