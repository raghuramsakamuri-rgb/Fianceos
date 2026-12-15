import "server-only";
import type { DocumentRow, ExtractedDocumentDataRow } from "@/lib/db/schema";
import type { Store } from "@/lib/db/store";
import { FIELD_LABELS, REQUIRED_FIELDS, REVIEW_THRESHOLD, type FieldKey } from "@/lib/agents/extraction-schema";

/**
 * Per-field review status, derived from the versioned extraction history (nothing is
 * stored twice): the first version is what the Document Agent read; later versions are
 * human corrections; approval of the document confirms every remaining field.
 */
export type FieldReviewStatus = "needs_review" | "unreviewed" | "corrected" | "confirmed";

export const FIELD_REVIEW_LABELS: Record<FieldReviewStatus, string> = {
  needs_review: "Needs review",
  unreviewed: "Not yet reviewed",
  corrected: "Corrected by reviewer",
  confirmed: "Confirmed",
};

export interface FieldReview {
  key: FieldKey;
  label: string;
  value: unknown;
  confidence: number;
  status: FieldReviewStatus;
  /** Where the value came from: the document, the extraction version and who produced it. */
  source: string;
}

type FieldData = Record<string, { value?: unknown; confidence?: number } | undefined>;

export function fieldReviews(doc: Pick<DocumentRow, "status" | "file_name">, versions: Pick<ExtractedDocumentDataRow, "version" | "agent" | "data" | "is_current">[]): FieldReview[] {
  if (!versions.length) return [];
  const sorted = [...versions].sort((a, b) => a.version - b.version);
  const first = sorted[0].data as FieldData;
  const current = (sorted.find((v) => v.is_current) ?? sorted[sorted.length - 1]).data as FieldData;
  return (Object.keys(FIELD_LABELS) as FieldKey[]).map((key) => {
    const cur = current[key];
    const orig = first[key];
    const value = cur?.value ?? null;
    const confidence = value === null ? 0 : Number(cur?.confidence ?? 0);
    const corrected = JSON.stringify(orig?.value ?? null) !== JSON.stringify(value);
    let status: FieldReviewStatus;
    if (corrected) status = "corrected";
    else if (doc.status === "approved") status = "confirmed";
    else if ((value === null && REQUIRED_FIELDS.includes(key)) || (value !== null && confidence < REVIEW_THRESHOLD)) status = "needs_review";
    else status = "unreviewed";
    const changedIn = corrected ? sorted.find((v, i) => i > 0 && JSON.stringify((v.data as FieldData)[key]?.value ?? null) === JSON.stringify(value)) : null;
    const source = corrected && changedIn ? `${doc.file_name} · corrected in v${changedIn.version} (${changedIn.agent.replace("_", " ")})` : `${doc.file_name} · read in v${sorted[0].version} by ${sorted[0].agent.replace("_", " ")}`;
    return { key, label: FIELD_LABELS[key], value, confidence, status, source };
  });
}

/** Documents across the given businesses with at least one field that needs review. */
export async function uncertainFieldQueue(db: Store, businessIds: string[]) {
  if (!businessIds.length) return [];
  const docs = await db.list("documents", { where: [["business_id", "in", businessIds], ["status", "eq", "needs_review"]], order: [["created_at", "asc"]] });
  if (!docs.length) return [];
  const versions = await db.list("extracted_document_data", { where: [["document_id", "in", docs.map((d) => d.id)]] });
  return docs
    .map((d) => {
      const fields = fieldReviews(d, versions.filter((v) => v.document_id === d.id));
      const uncertain = fields.filter((f) => f.status === "needs_review");
      return { doc: d, uncertain, fields };
    })
    .filter((x) => x.doc.doc_type !== "bank_statement");
}
