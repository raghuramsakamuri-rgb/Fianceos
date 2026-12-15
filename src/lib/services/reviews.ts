import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import { getAdminStore, getUserStore, type SessionUser } from "@/lib/auth/session";
import type { ReviewRequestRow, ReviewStatus, ReviewSubject } from "@/lib/db/schema";
import { audit, notifyUsers } from "./audit";
import { requireFirm } from "./ca";
import { ServiceError } from "./engagements";
import { authorRole } from "./requests";

/**
 * Professional review records. A review request is addressed to one CA firm; only members of
 * that firm with approve rights on the client can decide it. Every decision records the
 * reviewer, timestamp and comment, and is applied to the subject (close or tax estimate).
 */

type Ctx = Pick<BusinessContext, "db" | "business" | "user" | "can" | "via" | "role" | "caFirm" | "today">;

export const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  pending: "Awaiting review",
  approved: "Approved",
  rejected: "Rejected",
  changes_requested: "Changes requested",
  withdrawn: "Withdrawn",
};

export const SUBJECT_LABELS: Record<ReviewSubject, string> = { monthly_close: "Monthly close", tax_estimate: "Advance-tax estimate" };

export async function requestReview(ctx: Ctx, input: { subjectType: ReviewSubject; subjectId: string; firmId: string; title: string; periodLabel: string | null; snapshot: Record<string, unknown> }) {
  const grant = await ctx.db.findOne("ca_client_access", [["ca_firm_id", "eq", input.firmId], ["business_id", "eq", ctx.business.id], ["status", "eq", "active"]]);
  if (!grant || grant.access_level === "read") throw new ServiceError("The assigned CA firm does not have review access to this business.");
  // Supersede any earlier open review of the same subject.
  const open = await ctx.db.list("review_requests", { where: [["business_id", "eq", ctx.business.id], ["subject_id", "eq", input.subjectId], ["status", "eq", "pending"]] });
  for (const r of open) await ctx.db.update("review_requests", [["id", "eq", r.id]], { status: "withdrawn", decision_comment: "Superseded by a new submission" });
  const [row] = await ctx.db.insert("review_requests", {
    business_id: ctx.business.id,
    ca_firm_id: input.firmId,
    subject_type: input.subjectType,
    subject_id: input.subjectId,
    title: input.title,
    period_label: input.periodLabel,
    status: "pending",
    requested_by: ctx.user.id,
    decided_by: null,
    decided_at: null,
    decision_comment: null,
    snapshot: input.snapshot,
  });
  await audit(ctx, { action: "review.requested", entityType: "review_request", entityId: row.id, summary: `CA review requested: ${input.title}`, after: input.snapshot });
  const members = await getAdminStore().list("ca_firm_members", { where: [["ca_firm_id", "eq", input.firmId], ["status", "eq", "active"]] });
  await notifyUsers(members.map((m) => m.user_id).filter(Boolean) as string[], {
    businessId: ctx.business.id,
    type: "review_requested",
    title: `Review requested: ${ctx.business.name} — ${input.title}`,
    link: `/reviews/${row.id}`,
  });
  return row;
}

export async function getReview(ctx: Pick<Ctx, "db" | "business">, reviewId: string) {
  const r = await ctx.db.getById("review_requests", reviewId);
  if (!r || r.business_id !== ctx.business.id) throw new ServiceError("Review not found.");
  return r;
}

export async function reviewDetail(ctx: Pick<Ctx, "db" | "business">, reviewId: string) {
  const review = await getReview(ctx, reviewId);
  const comments = await ctx.db.list("review_comments", { where: [["review_id", "eq", review.id]], order: [["created_at", "asc"]] });
  const admin = getAdminStore();
  const ids = [...new Set([review.requested_by, review.decided_by, ...comments.map((c) => c.author_id)].filter(Boolean))] as string[];
  const users = ids.length ? await admin.list("users", { where: [["id", "in", ids]] }) : [];
  const firm = review.ca_firm_id ? await admin.getById("ca_firms", review.ca_firm_id) : null;
  const name = (id: string | null) => (id ? (users.find((u) => u.id === id)?.full_name ?? users.find((u) => u.id === id)?.email ?? "Unknown") : null);
  const history = await ctx.db.list("review_requests", { where: [["business_id", "eq", ctx.business.id], ["subject_id", "eq", review.subject_id]], order: [["created_at", "desc"]] });
  return { review, firm, comments: comments.map((c) => ({ ...c, authorName: name(c.author_id) })), requesterName: name(review.requested_by), deciderName: name(review.decided_by), history };
}

export function canDecide(ctx: Pick<Ctx, "via" | "caFirm" | "can">, review: ReviewRequestRow) {
  return ctx.via === "ca" && ctx.can("approve") && !!ctx.caFirm && ctx.caFirm.id === review.ca_firm_id && review.status === "pending";
}

export async function addReviewComment(ctx: Ctx, reviewId: string, body: string, anchor: string | null) {
  const review = await getReview(ctx, reviewId);
  if (ctx.via === "member") throw new PermissionError("Review comments are between the FinanceOS team and the CA partner. Use messages to reach the team.");
  if (ctx.via === "ca" && (!ctx.caFirm || ctx.caFirm.id !== review.ca_firm_id)) throw new PermissionError("This review is addressed to another CA firm.");
  const text = body.trim();
  if (!text) throw new ServiceError("Write a comment first.");
  const [row] = await ctx.db.insert("review_comments", { business_id: ctx.business.id, review_id: review.id, author_id: ctx.user.id, author_role: authorRole(ctx), anchor: anchor?.trim() || null, body: text.slice(0, 4000) });
  await audit(ctx, { action: "review.commented", entityType: "review_request", entityId: review.id, summary: `Comment on "${review.title}"${anchor ? ` (${anchor})` : ""}: ${text.slice(0, 120)}` });
  return row;
}

/** A CA reviewer approves, rejects or requests changes. */
export async function decideReview(ctx: Ctx, reviewId: string, decision: "approved" | "rejected" | "changes_requested", comment: string) {
  const review = await getReview(ctx, reviewId);
  if (!canDecide(ctx, review)) {
    if (review.status !== "pending") throw new ServiceError(`This review is already ${REVIEW_STATUS_LABELS[review.status].toLowerCase()}.`);
    throw new PermissionError("Only a reviewer from the assigned CA firm can decide this review.");
  }
  if (decision !== "approved" && comment.trim().length < 3) throw new ServiceError("Explain what needs to change.");
  // The subject must still be the one that was submitted.
  if (review.subject_type === "tax_estimate") {
    const { applyTaxReviewDecision } = await import("./tax");
    await applyTaxReviewDecision(ctx, review, decision);
  } else {
    const close = await ctx.db.getById("monthly_closes", review.subject_id);
    if (!close || close.status !== "in_review" || close.review_id !== review.id) throw new ServiceError("This close is no longer awaiting this review.");
    const { applyCloseReviewDecision } = await import("./close");
    await applyCloseReviewDecision(ctx.db, close.id, decision, ctx.user.id);
  }
  const [row] = await ctx.db.update("review_requests", [["id", "eq", review.id]], { status: decision, decided_by: ctx.user.id, decided_at: new Date().toISOString(), decision_comment: comment.trim() || null });
  if (comment.trim()) await ctx.db.insert("review_comments", { business_id: ctx.business.id, review_id: review.id, author_id: ctx.user.id, author_role: "ca", anchor: "Decision", body: comment.trim().slice(0, 4000) });
  await audit(ctx, {
    action: `review.${decision}`,
    entityType: "review_request",
    entityId: review.id,
    summary: `${review.title}: ${REVIEW_STATUS_LABELS[decision]} by ${ctx.caFirm?.name ?? "CA"}${comment.trim() ? ` — ${comment.trim().slice(0, 140)}` : ""}`,
    after: { status: decision, reviewer: ctx.user.id, firm: ctx.caFirm?.id },
  });
  await notifyUsers([review.requested_by], { businessId: ctx.business.id, type: "review_decided", title: `${review.title}: ${REVIEW_STATUS_LABELS[decision]}`, body: comment.trim() || null, link: `/reviews/${review.id}` });
  return row;
}

export async function listReviews(ctx: Pick<Ctx, "db" | "business">) {
  return ctx.db.list("review_requests", { where: [["business_id", "eq", ctx.business.id]], order: [["created_at", "desc"]] });
}

/** Reviews addressed to a CA firm across all of its authorised clients. */
export async function firmReviews(user: SessionUser, firmId: string) {
  await requireFirm(user, firmId);
  const db = await getUserStore();
  const grants = await db.list("ca_client_access", { where: [["ca_firm_id", "eq", firmId], ["status", "eq", "active"]] });
  if (!grants.length) return [];
  const ids = grants.map((g) => g.business_id);
  const [reviews, businesses] = await Promise.all([
    db.list("review_requests", { where: [["ca_firm_id", "eq", firmId], ["business_id", "in", ids]], order: [["created_at", "desc"]] }),
    db.list("businesses", { where: [["id", "in", ids]] }),
  ]);
  return reviews.map((r) => ({ review: r, business: businesses.find((b) => b.id === r.business_id)! })).filter((x) => x.business);
}
