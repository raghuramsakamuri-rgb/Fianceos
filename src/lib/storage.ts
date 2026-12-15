import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { appMode, env } from "@/lib/env";
import { localUploadsDir } from "@/lib/db/local-store";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Document storage. Supabase mode: private Storage bucket, objects under
 * "<business_id>/<document_id>/<file>", protected by storage RLS policies that mirror the
 * table policies. Local mode: files under .data/uploads with the same layout.
 * Files are never served directly — always via an authorised route handler.
 */
export const ALLOWED_MIME: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "text/csv": [".csv"],
  "application/vnd.ms-excel": [".csv", ".xls"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
};

export const ALLOWED_EXTENSIONS = [".pdf", ".png", ".jpg", ".jpeg", ".csv", ".xlsx"];

/** Check the file's real signature (magic bytes), not just the declared type. */
export function sniffFileType(buf: Buffer, fileName: string): string | null {
  const ext = path.extname(fileName).toLowerCase();
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) && ext === ".xlsx")
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (ext === ".csv") {
    // CSV must be valid UTF-8 text without NUL bytes.
    const sample = buf.subarray(0, 4096);
    if (sample.includes(0)) return null;
    return "text/csv";
  }
  return null;
}

export function safeFileName(name: string): string {
  const base = path.basename(name).normalize("NFKC");
  const cleaned = base.replace(/[^\w.\- ]+/g, "_").replace(/\s+/g, "_").slice(-120);
  return cleaned || "document";
}

export function storagePathFor(businessId: string, documentId: string, fileName: string) {
  return `${businessId}/${documentId}/${safeFileName(fileName)}`;
}

function localPath(storagePath: string) {
  const root = path.resolve(localUploadsDir());
  const full = path.resolve(root, storagePath);
  if (!full.startsWith(root + path.sep)) throw new Error("Invalid storage path");
  return full;
}

export async function saveFile(storagePath: string, data: Buffer, mime: string, opts: { admin?: boolean } = {}) {
  if (appMode() === "supabase") {
    // `admin` is only used by server-side demo seeding (service role); user uploads always
    // go through the user's own client so Storage RLS applies.
    const client = opts.admin ? createSupabaseAdminClient() : await createSupabaseServerClient();
    const { error } = await client.storage.from(env.storageBucket).upload(storagePath, data, {
      contentType: mime,
      upsert: false,
    });
    if (error) throw new Error(`Storage upload failed: ${error.message}`);
    return;
  }
  const full = localPath(storagePath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, data);
}

export async function readFile(storagePath: string): Promise<Buffer> {
  if (appMode() === "supabase") {
    const client = await createSupabaseServerClient();
    const { data, error } = await client.storage.from(env.storageBucket).download(storagePath);
    if (error || !data) throw new Error(`Storage download failed: ${error?.message ?? "not found"}`);
    return Buffer.from(await data.arrayBuffer());
  }
  return fs.readFile(localPath(storagePath));
}

export async function deleteFile(storagePath: string) {
  if (appMode() === "supabase") {
    const client = await createSupabaseServerClient();
    await client.storage.from(env.storageBucket).remove([storagePath]);
    return;
  }
  await fs.rm(localPath(storagePath), { force: true });
}
