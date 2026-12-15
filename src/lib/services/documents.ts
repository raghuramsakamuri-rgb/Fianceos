import "server-only";
import { randomUUID } from "node:crypto";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import type { DocType, DocumentRow, ExtractedDocumentDataRow, InvoiceRow } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { sha256Hex } from "@/lib/auth/password";
import { ALLOWED_EXTENSIONS, deleteFile, readFile, safeFileName, saveFile, sniffFileType, storagePathFor } from "@/lib/storage";
import { runDocumentAgent } from "@/lib/agents/document-agent";
import { suggestAccount } from "@/lib/agents/accounting-agent";
import { invoiceExtractionSchema, type InvoiceExtraction } from "@/lib/agents/extraction-schema";
import { validateExtraction } from "@/lib/agents/validate-extraction";
import { buildInvoicePosting } from "@/lib/accounting/posting-rules";
import { SYSTEM_CODES } from "@/lib/accounting/chart-of-accounts";
import { addDays } from "@/lib/dates";
import { fromPaise, toPaise } from "@/lib/money";
import { stateFromGstin } from "@/lib/gst";
import { AccountingError, createJournalEntry, listAccounts } from "./accounting";
import { audit, logAgentRun, notifyBusinessMembers } from "./audit";
import { findOrCreateParty, findParty } from "./parties";
import { importBankStatement } from "./bank";
import { statusFor } from "./invoices";

import { DocumentError } from "@/lib/errors";
export { DocumentError };

export { DOC_TYPE_LABELS } from "@/lib/labels";
import { DOC_TYPE_LABELS } from "@/lib/labels";

export interface UploadInput {
  fileName: string;
  declaredMime: string;
  data: Buffer;
  hintedType: DocType | "auto";
  bankAccountId?: string | null;
  complianceTaskId?: string | null;
  documentRequestId?: string | null;
}

/** Validate, store and process an uploaded document. Returns the document row. */
export async function uploadDocument(ctx: BusinessContext, input: UploadInput): Promise<DocumentRow> {
  if (!ctx.can("upload")) throw new PermissionError("Your role cannot upload documents.");
  const maxBytes = env.maxUploadMb * 1024 * 1024;
  if (input.data.length === 0) throw new DocumentError("The file is empty.");
  if (input.data.length > maxBytes) throw new DocumentError(`Files must be ${env.maxUploadMb} MB or smaller.`);
  const ext = `.${input.fileName.split(".").pop()?.toLowerCase() ?? ""}`;
  if (!ALLOWED_EXTENSIONS.includes(ext)) throw new DocumentError(`Unsupported file type ${ext}. Use PDF, PNG, JPG, CSV or XLSX.`);
  const mime = sniffFileType(input.data, input.fileName);
  if (!mime) throw new DocumentError("The file contents do not match a supported type (PDF, PNG, JPG, CSV, XLSX).");

  const sha = sha256Hex(input.data);
  const dup = await ctx.db.findOne("documents", [
    ["business_id", "eq", ctx.business.id],
    ["sha256", "eq", sha],
  ]);
  if (dup && dup.status !== "rejected") throw new DocumentError(`This exact file was already uploaded as "${dup.file_name}".`);

  // Linked records must belong to the same business (never trust client-supplied IDs).
  if (input.complianceTaskId) {
    const task = await ctx.db.getById("compliance_tasks", input.complianceTaskId);
    if (!task || task.business_id !== ctx.business.id) input.complianceTaskId = null;
  }
  if (input.documentRequestId) {
    const req = await ctx.db.getById("document_requests", input.documentRequestId);
    if (!req || req.business_id !== ctx.business.id) input.documentRequestId = null;
  }
  if (input.bankAccountId) {
    const bank = await ctx.db.getById("bank_accounts", input.bankAccountId);
    if (!bank || bank.business_id !== ctx.business.id) input.bankAccountId = null;
  }

  const id = randomUUID();
  const storagePath = storagePathFor(ctx.business.id, id, input.fileName);
  await saveFile(storagePath, input.data, mime);
  const [doc] = await ctx.db.insert("documents", {
    id,
    business_id: ctx.business.id,
    uploaded_by: ctx.user.id,
    file_name: safeFileName(input.fileName),
    mime_type: mime,
    size_bytes: input.data.length,
    storage_path: storagePath,
    sha256: sha,
    doc_type: input.hintedType === "auto" ? "other" : input.hintedType,
    status: "processing",
    extraction_method: null,
    overall_confidence: null,
    error_message: null,
    compliance_task_id: input.complianceTaskId ?? null,
    document_request_id: input.documentRequestId ?? null,
    is_synthetic: false,
  });
  await audit(ctx, {
    action: "document.uploaded",
    entityType: "document",
    entityId: doc.id,
    summary: `Uploaded ${doc.file_name} (${Math.round(doc.size_bytes / 1024)} KB)`,
    metadata: { sha256: sha, mime },
  });
  if (input.documentRequestId) {
    const req = await ctx.db.getById("document_requests", input.documentRequestId);
    if (req && req.business_id === ctx.business.id && req.status === "open") {
      await ctx.db.update("document_requests", [["id", "eq", req.id]], { status: "fulfilled", fulfilled_document_id: doc.id });
    }
  }
  return processDocument(ctx, doc, input.data, input.hintedType, input.bankAccountId ?? null);
}

async function processDocument(ctx: BusinessContext, doc: DocumentRow, data: Buffer, hinted: DocType | "auto", bankAccountId: string | null) {
  const started = Date.now();
  const isSheet = doc.mime_type === "text/csv" || doc.mime_type.includes("spreadsheet");
  if (hinted === "bank_statement" && !isSheet) {
    const [updated] = await ctx.db.update("documents", [["id", "eq", doc.id]], {
      doc_type: "bank_statement",
      status: "failed",
      error_message: "Bank statements must be uploaded as the CSV or XLSX export from your bank. PDF statements are not imported.",
    });
    return updated;
  }
  try {
    const result = await runDocumentAgent({
      buf: data,
      mime: doc.mime_type,
      fileName: doc.file_name,
      hintedType: hinted === "auto" ? null : hinted,
      business: { name: ctx.business.name, gstin: ctx.business.gstin },
      today: ctx.today,
    });

    if (result.kind === "bank_statement") {
      const [updated] = await ctx.db.update("documents", [["id", "eq", doc.id]], {
        doc_type: "bank_statement",
        status: result.parse.transactions.length ? "approved" : "failed",
        extraction_method: "parser",
        overall_confidence: result.parse.transactions.length ? 1 : 0,
        error_message: result.parse.transactions.length ? null : result.parse.warnings.join(" "),
      });
      await ctx.db.insert("extracted_document_data", {
        document_id: doc.id,
        business_id: ctx.business.id,
        version: 1,
        agent: "document",
        model: null,
        data: { kind: "bank_statement", columns: result.parse.columns, header_row: result.parse.headerRow, transactions: result.parse.transactions.length, skipped: result.parse.skipped },
        warnings: result.notes,
        raw_text_excerpt: null,
        is_current: true,
        reviewed_by: null,
        reviewed_at: null,
      });
      await logAgentRun(ctx, {
        agent: "document",
        status: "succeeded",
        model: null,
        input_summary: `${doc.file_name} (bank statement)`,
        output: { transactions: result.parse.transactions.length, skipped: result.parse.skipped.length },
        confidence: 1,
        error: null,
        duration_ms: Date.now() - started,
      });
      if (result.parse.transactions.length) {
        await importBankStatement(ctx, { documentId: doc.id, bankAccountId, transactions: result.parse.transactions });
      }
      return updated;
    }

    if (result.kind === "other") {
      const [updated] = await ctx.db.update("documents", [["id", "eq", doc.id]], {
        doc_type: hinted === "auto" ? "other" : hinted,
        status: "approved",
        extraction_method: "parser",
        overall_confidence: null,
        error_message: result.notes.join(" "),
      });
      return updated;
    }

    const { extraction, validation } = result;
    await ctx.db.insert("extracted_document_data", {
      document_id: doc.id,
      business_id: ctx.business.id,
      version: 1,
      agent: "document",
      model: result.model,
      data: extraction as unknown as Record<string, unknown>,
      warnings: [...validation.blocking, ...validation.warnings, ...result.notes],
      raw_text_excerpt: result.rawTextExcerpt,
      is_current: true,
      reviewed_by: null,
      reviewed_at: null,
    });
    const [updated] = await ctx.db.update("documents", [["id", "eq", doc.id]], {
      doc_type: extraction.doc_type.value,
      status: "needs_review",
      extraction_method: result.method,
      overall_confidence: validation.overallConfidence,
      error_message: null,
    });
    await logAgentRun(ctx, {
      agent: "document",
      status: result.method === "openai" ? "succeeded" : "fallback",
      model: result.model,
      input_summary: `${doc.file_name} (${doc.mime_type})`,
      output: { doc_type: extraction.doc_type.value, flagged: validation.flaggedFields, blocking: validation.blocking },
      confidence: validation.overallConfidence,
      error: null,
      duration_ms: Date.now() - started,
    });
    await notifyBusinessMembers(ctx.business.id, {
      type: "document_review",
      title: `${DOC_TYPE_LABELS[extraction.doc_type.value]} ready for review`,
      body: `${doc.file_name} — ${validation.blocking.length ? "needs attention" : `confidence ${Math.round(validation.overallConfidence * 100)}%`}`,
      link: `/documents/${doc.id}`,
      dedupeKey: `doc-review-${doc.id}`,
    });
    return updated;
  } catch (err) {
    const message = (err as Error).message;
    await logAgentRun(ctx, {
      agent: "document",
      status: "failed",
      model: null,
      input_summary: doc.file_name,
      output: null,
      confidence: null,
      error: message,
      duration_ms: Date.now() - started,
    });
    const [updated] = await ctx.db.update("documents", [["id", "eq", doc.id]], { status: "failed", error_message: message.slice(0, 500) });
    return updated;
  }
}

export async function getDocument(ctx: Pick<BusinessContext, "db" | "business">, id: string) {
  const doc = await ctx.db.getById("documents", id);
  if (!doc || doc.business_id !== ctx.business.id) return null;
  const [extracted, invoice] = await Promise.all([
    ctx.db.findOne("extracted_document_data", [
      ["document_id", "eq", doc.id],
      ["is_current", "eq", true],
    ]),
    ctx.db.findOne("invoices", [["document_id", "eq", doc.id]]),
  ]);
  return { doc, extracted, invoice };
}

export async function getDocumentFile(ctx: Pick<BusinessContext, "db" | "business">, id: string) {
  const doc = await ctx.db.getById("documents", id);
  if (!doc || doc.business_id !== ctx.business.id) return null;
  return { doc, data: await readFile(doc.storage_path) };
}

/** Save reviewer corrections as a new version of the extraction (old versions are kept). */
export async function saveExtractionEdits(ctx: BusinessContext, documentId: string, edited: InvoiceExtraction) {
  if (!ctx.can("edit")) throw new PermissionError("Your role cannot edit extracted data.");
  const found = await getDocument(ctx, documentId);
  if (!found) throw new DocumentError("Document not found.");
  if (found.doc.status === "approved") throw new DocumentError("Approved documents can no longer be edited.");
  const parsed = invoiceExtractionSchema.safeParse(edited);
  if (!parsed.success) throw new DocumentError(`Invalid data: ${parsed.error.issues[0]?.message}`);
  const prev = found.extracted;
  const validation = validateExtraction(parsed.data, { today: ctx.today, businessGstin: ctx.business.gstin, businessName: ctx.business.name });
  if (prev) await ctx.db.update("extracted_document_data", [["id", "eq", prev.id]], { is_current: false });
  const [row] = await ctx.db.insert("extracted_document_data", {
    document_id: documentId,
    business_id: ctx.business.id,
    version: (prev?.version ?? 0) + 1,
    agent: "human_review",
    model: null,
    data: validation.extraction as unknown as Record<string, unknown>,
    warnings: [...validation.blocking, ...validation.warnings],
    raw_text_excerpt: prev?.raw_text_excerpt ?? null,
    is_current: true,
    reviewed_by: ctx.user.id,
    reviewed_at: new Date().toISOString(),
  });
  await ctx.db.update("documents", [["id", "eq", documentId]], {
    doc_type: validation.extraction.doc_type.value,
    overall_confidence: validation.overallConfidence,
  });
  await audit(ctx, {
    action: "document.extraction_edited",
    entityType: "document",
    entityId: documentId,
    summary: `Extraction for ${found.doc.file_name} corrected (v${row.version})`,
    before: prev ? diffFields(prev, row) .before : null,
    after: prev ? diffFields(prev, row).after : null,
  });
  return { row, validation };
}

function diffFields(a: ExtractedDocumentDataRow, b: ExtractedDocumentDataRow) {
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  const da = a.data as Record<string, { value?: unknown }>;
  const dbb = b.data as Record<string, { value?: unknown }>;
  for (const k of Object.keys(dbb)) {
    const va = da[k]?.value;
    const vb = dbb[k]?.value;
    if (vb !== undefined && JSON.stringify(va) !== JSON.stringify(vb)) {
      before[k] = va;
      after[k] = vb;
    }
  }
  return { before, after };
}

/** Preview the accounting suggestion for a document (used by the review screen). */
export async function suggestPostingForDocument(ctx: BusinessContext, ex: InvoiceExtraction) {
  const accounts = await listAccounts(ctx.db, ctx.business.id);
  const isSales = ex.doc_type.value === "sales_invoice" || (ex.doc_type.value === "credit_note" && ex.seller_gstin.value === ctx.business.gstin);
  const counterparty = isSales ? ex.buyer_name.value : ex.seller_name.value;
  const gstin = isSales ? ex.buyer_gstin.value : ex.seller_gstin.value;
  const party = await findParty(ctx, isSales ? "customers" : "vendors", counterparty, gstin);
  let historyAccountId: string | null = null;
  if (party) {
    const lines = await ctx.db.list("journal_entry_lines", {
      where: [
        ["business_id", "eq", ctx.business.id],
        [isSales ? "customer_id" : "vendor_id", "eq", party.id],
      ],
    });
    const counts = new Map<string, number>();
    const eligible = new Set(accounts.filter((a) => (isSales ? a.type === "revenue" : a.type === "expense" || a.subtype === "fixed_asset")).map((a) => a.id));
    for (const l of lines) if (eligible.has(l.account_id)) counts.set(l.account_id, (counts.get(l.account_id) ?? 0) + 1);
    historyAccountId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }
  const suggestion = await suggestAccount(
    {
      direction: isSales ? "sales" : "purchase",
      counterparty,
      text: ex.line_items.map((l) => l.description).join("; "),
      vendorDefaultAccountId: party?.default_account_id ?? null,
      historyAccountId,
    },
    accounts,
  );
  return { suggestion, isSales, party, accounts };
}

/**
 * Approve a reviewed document: creates/links the vendor or customer, records the invoice,
 * and creates the journal entry — posted immediately when `post` is true and the user can
 * approve, otherwise left 'pending_approval' for a reviewer (e.g. the CA).
 */
export async function approveDocument(
  ctx: BusinessContext,
  documentId: string,
  opts: { accountId: string; post: boolean; settlement: "credit" | "paid"; bankAccountId?: string | null },
) {
  if (!ctx.can("edit") && !ctx.can("approve")) throw new PermissionError("Your role cannot approve documents.");
  const found = await getDocument(ctx, documentId);
  if (!found || !found.extracted) throw new DocumentError("Document or extracted data not found.");
  if (found.doc.status === "approved") throw new DocumentError("This document is already approved.");
  if (found.doc.doc_type === "bank_statement") throw new DocumentError("Bank statements are imported automatically.");
  const parsed = invoiceExtractionSchema.safeParse(found.extracted.data);
  if (!parsed.success) throw new DocumentError("Extracted data is invalid. Edit and save the fields first.");
  const validation = validateExtraction(parsed.data, { today: ctx.today, businessGstin: ctx.business.gstin, businessName: ctx.business.name });
  if (validation.blocking.length) throw new AccountingError("Fix these issues before approving:", validation.blocking);
  const ex = validation.extraction;
  const t = ex.doc_type.value;
  if (t === "other" || t === "bank_statement") throw new DocumentError("Choose a document type (invoice, receipt, credit or debit note) before approving.");

  const isSales = t === "sales_invoice" || ((t === "credit_note" || t === "debit_note") && !!ctx.business.gstin && ex.seller_gstin.value === ctx.business.gstin);
  const direction = isSales ? "sales" : "purchase";
  const kind = t === "credit_note" ? "credit_note" : t === "debit_note" ? "debit_note" : "invoice";
  const partyName = (isSales ? ex.buyer_name.value : ex.seller_name.value)!;
  const partyGstin = isSales ? ex.buyer_gstin.value : ex.seller_gstin.value;
  const party = await findOrCreateParty(ctx, isSales ? "customers" : "vendors", {
    name: partyName,
    gstin: partyGstin,
    state: stateFromGstin(partyGstin),
  });

  const existing = await ctx.db.findOne("invoices", [
    ["business_id", "eq", ctx.business.id],
    ["direction", "eq", direction],
    ["invoice_number", "eq", ex.invoice_number.value!],
    [isSales ? "customer_id" : "vendor_id", "eq", party.id],
  ]);
  if (existing && existing.status !== "cancelled") throw new DocumentError(`Invoice ${ex.invoice_number.value} from ${partyName} is already recorded — possible duplicate.`);

  const accounts = await listAccounts(ctx.db, ctx.business.id);
  const main = accounts.find((a) => a.id === opts.accountId && a.is_active);
  if (!main) throw new DocumentError("Choose a valid account for this transaction.");
  let settlementAccountId: string | null = null;
  const paidNow = t === "receipt" || opts.settlement === "paid";
  if (paidNow) {
    const bank = opts.bankAccountId ? await ctx.db.getById("bank_accounts", opts.bankAccountId) : null;
    settlementAccountId = bank && bank.business_id === ctx.business.id ? bank.ledger_account_id : accounts.find((a) => a.code === SYSTEM_CODES.cash)!.id;
  }
  const subtotal = ex.subtotal.value!;
  const cgst = ex.cgst.value ?? 0;
  const sgst = ex.sgst.value ?? 0;
  const igst = ex.igst.value ?? 0;
  const total = ex.grand_total.value!;
  const label = `${isSales ? "Sales" : "Purchase"} ${kind === "invoice" ? (t === "receipt" ? "receipt" : "invoice") : kind.replace("_", " ")} ${ex.invoice_number.value} — ${partyName}`;
  // ITC needs a GST-registered business and the supplier's GSTIN on the document.
  const inputTaxCredit = !isSales && !!ctx.business.gstin && !!ex.seller_gstin.value;
  const posting = buildInvoicePosting(
    {
      inputTaxCredit: isSales ? undefined : inputTaxCredit,
      direction,
      kind,
      subtotal,
      cgst,
      sgst,
      igst,
      total,
      mainAccountId: main.id,
      settlementAccountId,
      vendorId: isSales ? null : party.id,
      customerId: isSales ? party.id : null,
      label,
    },
    accounts,
  );
  if (!posting.ok) throw new AccountingError("The amounts on this document do not form a balanced entry:", posting.errors);

  const canPost = opts.post && ctx.can("approve");
  const entry = await createJournalEntry(ctx, {
    entryDate: ex.invoice_date.value!,
    description: label,
    lines: posting.lines,
    status: canPost ? "posted" : "pending_approval",
    sourceType: "document",
    sourceDocumentId: documentId,
    aiSuggested: true,
    aiConfidence: found.doc.overall_confidence,
    aiRationale: posting.notes.join(" ") || null,
  });

  const amountPaid = paidNow ? total : 0;
  const [invoice] = await ctx.db.insert("invoices", {
    business_id: ctx.business.id,
    direction,
    kind,
    document_id: documentId,
    vendor_id: isSales ? null : party.id,
    customer_id: isSales ? party.id : null,
    counterparty_name: party.name,
    counterparty_gstin: partyGstin,
    invoice_number: ex.invoice_number.value!,
    invoice_date: ex.invoice_date.value!,
    due_date: ex.due_date.value ?? (paidNow ? ex.invoice_date.value! : addDays(ex.invoice_date.value!, 30)),
    place_of_supply: ex.place_of_supply.value,
    subtotal,
    cgst,
    sgst,
    igst,
    total_tax: fromPaise(toPaise(cgst) + toPaise(sgst) + toPaise(igst)),
    total,
    amount_paid: amountPaid,
    status: statusFor(total, amountPaid),
    line_items: ex.line_items,
    journal_entry_id: entry.id,
    notes: ex.due_date.value ? null : "Due date not on document — defaulted to 30 days.",
    is_synthetic: false,
  } satisfies Partial<InvoiceRow>);

  await ctx.db.update("documents", [["id", "eq", documentId]], { status: "approved" });
  await ctx.db.update("extracted_document_data", [["id", "eq", found.extracted.id]], { reviewed_by: ctx.user.id, reviewed_at: new Date().toISOString() });
  await audit(ctx, {
    action: "document.approved",
    entityType: "document",
    entityId: documentId,
    summary: `${found.doc.file_name} approved → invoice ${invoice.invoice_number}, entry ${canPost ? "posted" : "sent for approval"}`,
    after: { invoice_id: invoice.id, journal_entry_id: entry.id, account: main.code, total },
  });
  if (!canPost) {
    await notifyBusinessMembers(
      ctx.business.id,
      {
        type: "entry_approval",
        title: "Journal entry awaiting approval",
        body: label,
        link: `/accounting/entries/${entry.id}`,
        dedupeKey: `entry-approval-${entry.id}`,
      },
      ["owner", "admin", "accountant", "reviewer"],
    );
  }
  return { invoice, entry, notes: posting.notes };
}

export async function rejectDocument(ctx: BusinessContext, documentId: string, reason: string) {
  if (!ctx.can("edit") && !ctx.can("approve")) throw new PermissionError();
  const found = await getDocument(ctx, documentId);
  if (!found) throw new DocumentError("Document not found.");
  if (found.doc.status === "approved") throw new DocumentError("Approved documents cannot be rejected; reverse the journal entry instead.");
  await ctx.db.update("documents", [["id", "eq", documentId]], { status: "rejected", error_message: reason || "Rejected by reviewer" });
  await audit(ctx, {
    action: "document.rejected",
    entityType: "document",
    entityId: documentId,
    summary: `${found.doc.file_name} rejected: ${reason || "no reason given"}`,
  });
}

export async function reprocessDocument(ctx: BusinessContext, documentId: string) {
  if (!ctx.can("upload")) throw new PermissionError();
  const file = await getDocumentFile(ctx, documentId);
  if (!file) throw new DocumentError("Document not found.");
  if (file.doc.status === "approved") throw new DocumentError("Approved documents are not re-processed.");
  await ctx.db.update("extracted_document_data", [["document_id", "eq", documentId]], { is_current: false });
  await ctx.db.update("documents", [["id", "eq", documentId]], { status: "processing" });
  return processDocument(ctx, file.doc, file.data, file.doc.doc_type === "other" ? "auto" : file.doc.doc_type, null);
}

export async function deleteDocument(ctx: BusinessContext, documentId: string) {
  if (!ctx.can("edit")) throw new PermissionError();
  const found = await getDocument(ctx, documentId);
  if (!found) throw new DocumentError("Document not found.");
  if (found.doc.status === "approved" && found.doc.doc_type !== "other") {
    throw new DocumentError("Approved documents are part of the audit trail and cannot be deleted.");
  }
  const imported = await ctx.db.count("bank_transactions", [["document_id", "eq", documentId]]);
  if (imported) throw new DocumentError("This statement's transactions are imported; it cannot be deleted.");
  await ctx.db.remove("extracted_document_data", [["document_id", "eq", documentId]]);
  await ctx.db.remove("documents", [["id", "eq", documentId]]);
  await deleteFile(found.doc.storage_path);
  await audit(ctx, {
    action: "document.deleted",
    entityType: "document",
    entityId: documentId,
    summary: `${found.doc.file_name} deleted (status ${found.doc.status})`,
  });
}
