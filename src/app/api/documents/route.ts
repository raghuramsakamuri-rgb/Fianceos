import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { PermissionError, requireActionContext } from "@/lib/auth/context";
import { DocumentError, uploadDocument } from "@/lib/services/documents";
import { rateLimit } from "@/lib/rate-limit";
import { env } from "@/lib/env";

const fields = z.object({
  hintedType: z.enum(["auto", "purchase_invoice", "sales_invoice", "receipt", "credit_note", "debit_note", "bank_statement", "other"]).default("auto"),
  bankAccountId: z.string().uuid().nullable(),
  documentRequestId: z.string().uuid().nullable(),
  complianceTaskId: z.string().uuid().nullable(),
});

/** Multipart upload of one or more documents. Each file is validated, stored and processed. */
export async function POST(req: NextRequest) {
  try {
    const ctx = await requireActionContext("upload");
    if (!rateLimit(`upload:${ctx.user.id}`, 60, 10 * 60_000).ok) {
      return NextResponse.json({ error: "Upload limit reached. Try again in a few minutes." }, { status: 429 });
    }
    const len = Number(req.headers.get("content-length") ?? 0);
    if (len > (env.maxUploadMb * 5 + 1) * 1024 * 1024) return NextResponse.json({ error: "Request too large." }, { status: 413 });
    const form = await req.formData();
    const opt = (k: string) => {
      const v = form.get(k);
      return typeof v === "string" && v ? v : null;
    };
    const meta = fields.parse({
      hintedType: opt("hintedType") ?? "auto",
      bankAccountId: opt("bankAccountId"),
      documentRequestId: opt("documentRequestId"),
      complianceTaskId: opt("complianceTaskId"),
    });
    const files = form.getAll("files").filter((f): f is File => f instanceof File);
    if (!files.length) return NextResponse.json({ error: "No files received." }, { status: 400 });
    if (files.length > 5) return NextResponse.json({ error: "Upload at most 5 files at a time." }, { status: 400 });
    const results = [];
    for (const f of files) {
      try {
        const doc = await uploadDocument(ctx, {
          fileName: f.name,
          declaredMime: f.type,
          data: Buffer.from(await f.arrayBuffer()),
          hintedType: meta.hintedType,
          bankAccountId: meta.bankAccountId,
          documentRequestId: meta.documentRequestId,
          complianceTaskId: meta.complianceTaskId,
        });
        results.push({ fileName: f.name, ok: true, id: doc.id, status: doc.status, docType: doc.doc_type, error: doc.error_message });
      } catch (err) {
        if (err instanceof DocumentError || err instanceof PermissionError) results.push({ fileName: f.name, ok: false, error: err.message });
        else {
          console.error("[upload] failed", err);
          results.push({ fileName: f.name, ok: false, error: "Upload failed. Please try again." });
        }
      }
    }
    return NextResponse.json({ results });
  } catch (err) {
    if (err instanceof PermissionError) return NextResponse.json({ error: err.message }, { status: 403 });
    if (err instanceof z.ZodError) return NextResponse.json({ error: "Invalid upload options." }, { status: 400 });
    console.error("[upload] error", err);
    return NextResponse.json({ error: "Upload failed." }, { status: 500 });
  }
}
