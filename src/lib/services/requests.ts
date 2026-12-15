import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import { getAdminStore } from "@/lib/auth/session";
import type { AuthorRole, DocumentRequestRow, RequestType } from "@/lib/db/schema";
import { audit, notifyBusinessMembers, notifyUsers } from "./audit";
import { ServiceError } from "./engagements";

/**
 * Client requests: the FinanceOS team (or the CA firm) asks the client for a document,
 * information or an approval. The client responds; the team resolves. Requests extend the
 * existing document_requests table so CA document requests keep working unchanged.
 */

export const REQUEST_TYPE_LABELS: Record<RequestType, string> = { document: "Document", information: "Information", approval: "Approval" };
export const REQUEST_STATUS_LABELS: Record<DocumentRequestRow["status"], string> = {
  open: "Waiting for client",
  responded: "Client responded",
  fulfilled: "Resolved",
  cancelled: "Cancelled",
};

export function authorRole(ctx: Pick<BusinessContext, "via" | "role">): AuthorRole {
  if (ctx.via === "staff") return ctx.role === "staff_admin" ? "admin" : "operator";
  if (ctx.via === "ca") return "ca";
  return "client";
}

export function isOverdueRequest(r: Pick<DocumentRequestRow, "status" | "due_date">, today: string) {
  return r.status === "open" && !!r.due_date && r.due_date < today;
}

export async function listRequests(ctx: Pick<BusinessContext, "db" | "business">) {
  const rows = await ctx.db.list("document_requests", { where: [["business_id", "eq", ctx.business.id]], order: [["created_at", "desc"]] });
  const admin = getAdminStore();
  const userIds = [...new Set(rows.flatMap((r) => [r.requested_by, r.responded_by, r.resolved_by]).filter(Boolean))] as string[];
  const firmIds = [...new Set(rows.map((r) => r.ca_firm_id).filter(Boolean))] as string[];
  const [users, firms] = await Promise.all([
    userIds.length ? admin.list("users", { where: [["id", "in", userIds]] }) : [],
    firmIds.length ? admin.list("ca_firms", { where: [["id", "in", firmIds]] }) : [],
  ]);
  const name = (id: string | null | undefined) => (id ? (users.find((u) => u.id === id)?.full_name ?? users.find((u) => u.id === id)?.email ?? "Unknown user") : null);
  return rows.map((r) => ({
    ...r,
    request_type: r.request_type ?? "document",
    requester_role: r.requester_role ?? (r.ca_firm_id ? "ca" : "operator"),
    requesterName: name(r.requested_by),
    responderName: name(r.responded_by),
    firm: firms.find((f) => f.id === r.ca_firm_id) ?? null,
  }));
}

export async function createRequest(
  ctx: BusinessContext,
  input: { type: RequestType; title: string; description: string | null; dueDate: string | null; onboardingItemId?: string | null },
) {
  if (ctx.via === "member") throw new PermissionError("Requests are raised by the FinanceOS team or your CA. Use messages to ask the team something.");
  if (!ctx.can("edit") && !ctx.can("approve")) throw new PermissionError("Your access level cannot raise requests.");
  if (input.onboardingItemId) {
    const item = await ctx.db.getById("onboarding_items", input.onboardingItemId);
    if (!item || item.business_id !== ctx.business.id) throw new ServiceError("Checklist item not found.");
  }
  const [row] = await ctx.db.insert("document_requests", {
    business_id: ctx.business.id,
    ca_firm_id: ctx.via === "ca" ? ctx.caFirm?.id ?? null : null,
    requested_by: ctx.user.id,
    title: input.title,
    description: input.description,
    due_date: input.dueDate,
    status: "open",
    fulfilled_document_id: null,
    request_type: input.type,
    requester_role: authorRole(ctx) === "ca" ? "ca" : authorRole(ctx) === "admin" ? "admin" : "operator",
    onboarding_item_id: input.onboardingItemId ?? null,
    response_text: null,
    responded_by: null,
    responded_at: null,
    resolved_by: null,
    resolved_at: null,
  });
  if (input.onboardingItemId) {
    const item = await ctx.db.getById("onboarding_items", input.onboardingItemId);
    if (item && item.status === "not_requested") await ctx.db.update("onboarding_items", [["id", "eq", item.id]], { status: "requested", updated_by: ctx.user.id });
  }
  await audit(ctx, { action: "request.created", entityType: "client_request", entityId: row.id, summary: `${REQUEST_TYPE_LABELS[input.type]} requested from client: ${input.title}`, after: { due_date: input.dueDate } });
  await notifyBusinessMembers(
    ctx.business.id,
    { type: "client_request", title: `FinanceOS needs: ${input.title}`, body: input.dueDate ? `Due ${input.dueDate}` : input.description, link: "/requests", dedupeKey: `req-${row.id}` },
    ["owner", "admin", "accountant"],
  );
  return row;
}

async function getRequest(ctx: Pick<BusinessContext, "db" | "business">, id: string) {
  const r = await ctx.db.getById("document_requests", id);
  if (!r || r.business_id !== ctx.business.id) throw new ServiceError("Request not found.");
  return r;
}

/** The client answers a request with text and/or a document they uploaded. */
export async function respondToRequest(ctx: BusinessContext, id: string, input: { text: string | null; documentId: string | null }) {
  if (ctx.via !== "member" || !(ctx.can("upload") || ctx.can("edit") || ctx.can("manage"))) throw new PermissionError("Only the client's team can respond to requests.");
  const r = await getRequest(ctx, id);
  if (r.status === "fulfilled" || r.status === "cancelled") throw new ServiceError("This request is already closed.");
  if (!input.text?.trim() && !input.documentId) throw new ServiceError("Add a reply or attach a document.");
  if (input.documentId) {
    const doc = await ctx.db.getById("documents", input.documentId);
    if (!doc || doc.business_id !== ctx.business.id) throw new ServiceError("Document not found.");
  }
  // Responding is not an approval of anything financial; it is recorded verbatim.
  const db = ctx.db.kind === "supabase" ? getAdminStore() : ctx.db;
  const [row] = await db.update("document_requests", [["id", "eq", id]], {
    status: "responded",
    response_text: input.text?.trim() || null,
    fulfilled_document_id: input.documentId ?? r.fulfilled_document_id,
    responded_by: ctx.user.id,
    responded_at: new Date().toISOString(),
  });
  if (r.onboarding_item_id) await getAdminStore().update("onboarding_items", [["id", "eq", r.onboarding_item_id]], { status: "received", document_id: input.documentId ?? null });
  await audit(ctx, { action: "request.responded", entityType: "client_request", entityId: id, summary: `Client responded to "${r.title}"`, after: { text: row.response_text, document_id: row.fulfilled_document_id } });
  await notifyUsers([r.requested_by], { businessId: ctx.business.id, type: "request_responded", title: `${ctx.business.name} responded: ${r.title}`, link: "/requests" });
  return row;
}

export async function resolveRequest(ctx: BusinessContext, id: string, outcome: "fulfilled" | "cancelled" | "reopen") {
  if (ctx.via === "member") throw new PermissionError("Requests are resolved by the team that raised them.");
  if (!ctx.can("edit") && !ctx.can("approve")) throw new PermissionError("Your access level cannot resolve requests.");
  const r = await getRequest(ctx, id);
  const patch: Partial<DocumentRequestRow> =
    outcome === "reopen" ? { status: "open", resolved_by: null, resolved_at: null } : { status: outcome, resolved_by: ctx.user.id, resolved_at: new Date().toISOString() };
  const [row] = await ctx.db.update("document_requests", [["id", "eq", id]], patch);
  await audit(ctx, { action: `request.${outcome}`, entityType: "client_request", entityId: id, summary: `Request "${r.title}" ${outcome === "reopen" ? "re-opened — more needed from client" : outcome === "fulfilled" ? "resolved" : "cancelled"}`, before: { status: r.status }, after: { status: row.status } });
  if (outcome === "reopen") await notifyBusinessMembers(ctx.business.id, { type: "client_request", title: `More needed: ${r.title}`, link: "/requests" }, ["owner", "admin", "accountant"]);
  return row;
}

// ── Messages ────────────────────────────────────────────────────────────────────────────

export async function listMessages(ctx: Pick<BusinessContext, "db" | "business">, limit = 100) {
  const rows = await ctx.db.list("messages", { where: [["business_id", "eq", ctx.business.id]], order: [["created_at", "asc"]] });
  const recent = rows.slice(-limit);
  const ids = [...new Set(recent.map((m) => m.author_id))];
  const users = ids.length ? await getAdminStore().list("users", { where: [["id", "in", ids]] }) : [];
  return recent.map((m) => ({ ...m, authorName: users.find((u) => u.id === m.author_id)?.full_name ?? users.find((u) => u.id === m.author_id)?.email ?? "Unknown" }));
}

export async function postMessage(ctx: BusinessContext, body: string) {
  const text = body.trim();
  if (!text) throw new ServiceError("Write a message first.");
  if (text.length > 4000) throw new ServiceError("Messages are limited to 4,000 characters.");
  // Read-only CA access can read the thread but not write to the client.
  if (ctx.via === "ca" && !ctx.can("approve")) throw new PermissionError("Your access level is read-only.");
  const role = authorRole(ctx);
  const [row] = await ctx.db.insert("messages", { business_id: ctx.business.id, author_id: ctx.user.id, author_role: role, body: text });
  const admin = getAdminStore();
  if (role === "client") {
    const engagement = await admin.findOne("service_engagements", [["business_id", "eq", ctx.business.id]]);
    if (engagement?.assigned_operator_id) await notifyUsers([engagement.assigned_operator_id], { businessId: ctx.business.id, type: "message", title: `New message from ${ctx.business.name}`, body: text.slice(0, 140), link: "/requests" });
  } else {
    await notifyBusinessMembers(ctx.business.id, { type: "message", title: "New message from your FinanceOS team", body: text.slice(0, 140), link: "/requests" }, ["owner", "admin"]);
  }
  return row;
}
