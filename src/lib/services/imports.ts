import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import { parseTabular } from "@/lib/parsing/tabular";
import { findAdapter, runAdapter } from "@/lib/integrations/adapters";
import { audit } from "./audit";
import { ServiceError } from "./engagements";

const MAX_BYTES = 5 * 1024 * 1024;
const MIME: Record<string, string> = {
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** Validate an uploaded Tally / Zoho Books export and record the batch. Does not change the books. */
export async function validateImport(ctx: BusinessContext, source: string, kind: string, file: File) {
  if (!ctx.can("edit")) throw new PermissionError("Your role cannot import files.");
  const adapter = findAdapter(source, kind);
  if (!adapter) throw new ServiceError("Unknown import type.");
  if (!file || file.size === 0) throw new ServiceError("Choose a file to import.");
  if (file.size > MAX_BYTES) throw new ServiceError("Files are limited to 5 MB.");
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  const mime = MIME[ext];
  if (!mime) throw new ServiceError("Upload a .csv or .xlsx export.");
  let grid;
  try {
    grid = await parseTabular(Buffer.from(await file.arrayBuffer()), mime);
  } catch {
    throw new ServiceError("The file could not be read. Export it again as CSV or XLSX.");
  }
  const result = runAdapter(adapter, grid);
  const [row] = await ctx.db.insert("integration_imports", {
    business_id: ctx.business.id,
    source: adapter.source,
    kind: adapter.kind,
    file_name: file.name.slice(0, 200),
    status: result.errors.length ? "failed" : "validated",
    row_count: result.rowCount,
    error_count: result.errors.length,
    errors: result.errors.slice(0, 100),
    preview: [{ summary: result.summary }, ...result.preview],
    created_by: ctx.user.id,
    applied_at: null,
  });
  await audit(ctx, {
    action: "import.validated",
    entityType: "integration_import",
    entityId: row.id,
    summary: `${adapter.label} file "${file.name}" ${result.errors.length ? `failed validation (${result.errors.length} issue${result.errors.length === 1 ? "" : "s"})` : `validated (${result.rowCount} rows)`}`,
  });
  return row;
}

export async function listImports(ctx: Pick<BusinessContext, "db" | "business">) {
  return ctx.db.list("integration_imports", { where: [["business_id", "eq", ctx.business.id]], order: [["created_at", "desc"]], limit: 30 });
}
