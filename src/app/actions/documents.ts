"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireActionContext } from "@/lib/auth/context";
import { runAction, type ActionResult } from "@/lib/actions";
import { approveDocument, deleteDocument, rejectDocument, reprocessDocument, saveExtractionEdits } from "@/lib/services/documents";
import { invoiceExtractionSchema, type InvoiceExtraction } from "@/lib/agents/extraction-schema";

export async function saveExtractionAction(documentId: string, data: InvoiceExtraction): Promise<ActionResult<{ blocking: string[]; warnings: string[] }>> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    const parsed = invoiceExtractionSchema.parse(data);
    const { validation } = await saveExtractionEdits(ctx, z.string().uuid().parse(documentId), parsed);
    refresh();
    return { message: validation.blocking.length ? "Saved — some issues still need attention" : "Changes saved", data: { blocking: validation.blocking, warnings: validation.warnings } };
  });
}

const approveSchema = z.object({
  accountId: z.string().uuid(),
  post: z.boolean(),
  settlement: z.enum(["credit", "paid"]),
  bankAccountId: z.string().uuid().nullable(),
});

export async function approveDocumentAction(documentId: string, input: z.infer<typeof approveSchema>): Promise<ActionResult<{ entryId: string }>> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    const opts = approveSchema.parse(input);
    const { entry, notes } = await approveDocument(ctx, z.string().uuid().parse(documentId), opts);
    refresh();
    return {
      message: entry.status === "posted" ? `Approved and posted to the ledger${notes.length ? ` — ${notes.join(" ")}` : ""}` : "Approved — journal entry sent for review",
      data: { entryId: entry.id },
    };
  });
}

export async function rejectDocumentAction(documentId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    await rejectDocument(ctx, documentId, reason.slice(0, 300));
    refresh();
    return { message: "Document rejected" };
  });
}

export async function reprocessDocumentAction(documentId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("upload");
    await reprocessDocument(ctx, documentId);
    refresh();
    return { message: "Document re-processed" };
  });
}

export async function deleteDocumentAction(documentId: string): Promise<ActionResult> {
  const r = await runAction(async () => {
    const ctx = await requireActionContext("edit");
    await deleteDocument(ctx, documentId);
  });
  if (!r.ok) return r;
  redirect("/documents");
}
