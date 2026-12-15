"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireActionContext, requireContextFor } from "@/lib/auth/context";
import { requireStaff } from "@/lib/auth/staff";
import { runAction, formOptional, formString, type ActionResult } from "@/lib/actions";
import { validateGstin, validatePan } from "@/lib/gst";
import { createClient, inviteStaff, setStaffStatus, updateEngagement, updateOnboardingItem } from "@/lib/services/engagements";
import { createRequest, postMessage, resolveRequest, respondToRequest } from "@/lib/services/requests";

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date");
const lines = (v: string) => v.split("\n").map((s) => s.trim()).filter(Boolean);

const clientSchema = z
  .object({
    name: z.string().trim().min(2, "Business name is required").max(200),
    legal_name: z.string().trim().max(200).nullable(),
    business_type: z.string().trim().min(2, "Entity type is required").max(120),
    industry: z.string().trim().max(120).nullable(),
    gstin: z.string().trim().toUpperCase().nullable().refine((g) => !g || validateGstin(g).valid, "GSTIN is invalid — check the format and checksum digit"),
    pan: z.string().trim().toUpperCase().nullable().refine((p) => !p || validatePan(p), "PAN should look like ABCDE1234F"),
    business_email: z.string().trim().toLowerCase().email("Enter a valid business email"),
    address: z.string().trim().max(500).nullable(),
    state: z.string().trim().max(80).nullable(),
    financial_year_start_month: z.coerce.number().int().min(1).max(12),
    accounting_basis: z.enum(["accrual", "cash"]),
    existing_software: z.string().trim().max(120).nullable(),
    plan_id: uuid,
    start_date: isoDate,
    operator_user_id: uuid.nullable(),
    ca_firm_id: uuid.nullable(),
    owner_email: z.string().trim().toLowerCase().email("Enter the owner's email"),
    owner_name: z.string().trim().max(120).nullable(),
    notes: z.string().trim().max(2000).nullable(),
  })
  .refine((v) => !v.gstin || !v.pan || v.gstin.slice(2, 12) === v.pan, { path: ["pan"], message: "PAN does not match the PAN embedded in the GSTIN" });

export async function createClientAction(fd: FormData): Promise<ActionResult> {
  let id = "";
  const r = await runAction(async () => {
    const actor = await requireStaff(["admin"]);
    const v = clientSchema.parse({
      name: formString(fd, "name"),
      legal_name: formOptional(fd, "legal_name"),
      business_type: formString(fd, "business_type"),
      industry: formOptional(fd, "industry"),
      gstin: formOptional(fd, "gstin"),
      pan: formOptional(fd, "pan"),
      business_email: formString(fd, "business_email"),
      address: formOptional(fd, "address"),
      state: formOptional(fd, "state"),
      financial_year_start_month: formString(fd, "financial_year_start_month") || "4",
      accounting_basis: formString(fd, "accounting_basis") || "accrual",
      existing_software: formOptional(fd, "existing_software"),
      plan_id: formString(fd, "plan_id"),
      start_date: formString(fd, "start_date"),
      operator_user_id: formOptional(fd, "operator_user_id"),
      ca_firm_id: formOptional(fd, "ca_firm_id"),
      owner_email: formString(fd, "owner_email"),
      owner_name: formOptional(fd, "owner_name"),
      notes: formOptional(fd, "notes"),
    });
    const business = await createClient(actor, { ...v, currency: "INR", inclusions: lines(formString(fd, "inclusions")), exclusions: lines(formString(fd, "exclusions")) });
    id = business.id;
  });
  if (!r.ok) return r;
  redirect(`/clients/${id}?created=1`);
}

export async function updateEngagementAction(businessId: string, fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const actor = await requireStaff(["admin"]);
    const has = (k: string) => fd.has(k);
    await updateEngagement(actor, uuid.parse(businessId), {
      status: has("status") ? z.enum(["onboarding", "active", "paused", "ended"]).parse(fd.get("status")) : undefined,
      plan_id: has("plan_id") ? uuid.parse(fd.get("plan_id")) : undefined,
      operator_user_id: has("operator_user_id") ? uuid.nullable().parse(formOptional(fd, "operator_user_id")) : undefined,
      ca_firm_id: has("ca_firm_id") ? uuid.nullable().parse(formOptional(fd, "ca_firm_id")) : undefined,
      close_requires_ca_review: has("close_requires_ca_review") ? fd.get("close_requires_ca_review") === "true" : undefined,
      inclusions: has("inclusions") ? lines(formString(fd, "inclusions")) : undefined,
      exclusions: has("exclusions") ? lines(formString(fd, "exclusions")) : undefined,
      client_responsibilities: has("client_responsibilities") ? lines(formString(fd, "client_responsibilities")) : undefined,
      financeos_responsibilities: has("financeos_responsibilities") ? lines(formString(fd, "financeos_responsibilities")) : undefined,
      ca_responsibilities: has("ca_responsibilities") ? lines(formString(fd, "ca_responsibilities")) : undefined,
      notes: has("notes") ? formOptional(fd, "notes") : undefined,
    });
    refresh();
    return { message: "Engagement updated" };
  });
}

export async function inviteStaffAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const actor = await requireStaff(["admin"]);
    const v = z.object({ email: z.string().trim().email(), fullName: z.string().trim().max(120).nullable(), role: z.enum(["admin", "operator"]) }).parse({ email: formString(fd, "email"), fullName: formOptional(fd, "full_name"), role: formString(fd, "role") });
    const row = await inviteStaff(actor, v);
    refresh();
    return { message: row.status === "active" ? "Added to the FinanceOS team" : "Invitation saved — it activates when they sign up with that email" };
  });
}

export async function setStaffStatusAction(staffId: string, status: "active" | "disabled"): Promise<ActionResult> {
  return runAction(async () => {
    const actor = await requireStaff(["admin"]);
    await setStaffStatus(actor, uuid.parse(staffId), z.enum(["active", "disabled"]).parse(status));
    refresh();
    return { message: status === "disabled" ? "Access disabled" : "Access restored" };
  });
}

export async function updateOnboardingAction(businessId: string, itemId: string, patch: { status?: string; applicable?: boolean }): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireContextFor(uuid.parse(businessId), "edit");
    const v = z.object({ status: z.enum(["not_requested", "requested", "received", "under_review", "accepted"]).optional(), applicable: z.boolean().optional() }).parse(patch);
    await updateOnboardingItem(ctx, uuid.parse(itemId), v);
    refresh();
    return { message: "Checklist updated" };
  });
}

const requestSchema = z.object({
  type: z.enum(["document", "information", "approval"]),
  title: z.string().trim().min(3, "Give the request a title").max(160),
  description: z.string().trim().max(2000).nullable(),
  dueDate: isoDate.nullable(),
  onboardingItemId: uuid.nullable(),
});

export async function createRequestAction(businessId: string, fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireContextFor(uuid.parse(businessId), "view");
    const v = requestSchema.parse({ type: formString(fd, "type") || "document", title: formString(fd, "title"), description: formOptional(fd, "description"), dueDate: formOptional(fd, "due_date"), onboardingItemId: formOptional(fd, "onboarding_item_id") });
    await createRequest(ctx, v);
    refresh();
    return { message: "Request sent to the client" };
  });
}

export async function respondRequestAction(requestId: string, fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("view");
    const v = z.object({ text: z.string().trim().max(4000).nullable(), documentId: uuid.nullable() }).parse({ text: formOptional(fd, "text"), documentId: formOptional(fd, "document_id") });
    await respondToRequest(ctx, uuid.parse(requestId), v);
    refresh();
    return { message: "Response sent to your FinanceOS team" };
  });
}

export async function resolveRequestAction(requestId: string, outcome: "fulfilled" | "cancelled" | "reopen"): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("view");
    await resolveRequest(ctx, uuid.parse(requestId), z.enum(["fulfilled", "cancelled", "reopen"]).parse(outcome));
    refresh();
    return { message: outcome === "reopen" ? "Request re-opened" : outcome === "fulfilled" ? "Request resolved" : "Request cancelled" };
  });
}

export async function postMessageAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("view");
    await postMessage(ctx, formString(fd, "body"));
    refresh();
    return { message: "Message sent" };
  });
}

export async function validateImportAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    const { validateImport } = await import("@/lib/services/imports");
    const [source, kind] = formString(fd, "adapter").split(":");
    const row = await validateImport(ctx, source, kind, fd.get("file") as File);
    refresh();
    return { message: row.status === "validated" ? `Validated ${row.row_count} rows — nothing was posted` : `Validation found ${row.error_count} issue(s)` };
  });
}
