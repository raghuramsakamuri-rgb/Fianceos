"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { z } from "zod";
import { ACTIVE_BUSINESS_COOKIE, requireContextFor } from "@/lib/auth/context";
import { getSessionUser } from "@/lib/auth/session";
import { runAction, type ActionResult } from "@/lib/actions";
import { createDocumentRequest, inviteFirmMember, requestClientAccess } from "@/lib/services/ca";
import { postEntry, rejectEntry } from "@/lib/services/accounting";

async function user() {
  const u = await getSessionUser();
  if (!u) redirect("/login?expired=1");
  return u;
}

export async function requestAccessAction(firmId: string, fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const u = await user();
    const v = z.object({ email: z.string().trim().email(), level: z.enum(["full", "review", "read"]) }).parse({ email: fd.get("email"), level: fd.get("level") });
    await requestClientAccess(u, z.string().uuid().parse(firmId), v.email, v.level);
    refresh();
    // Same response whether or not the business exists (prevents account enumeration).
    return { message: "If a business with that email uses FinanceOS, its owner has been asked to approve your request." };
  });
}

export async function inviteFirmMemberAction(firmId: string, fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const u = await user();
    const v = z.object({ email: z.string().trim().email(), role: z.enum(["firm_admin", "accountant", "reviewer"]) }).parse({ email: fd.get("email"), role: fd.get("role") });
    await inviteFirmMember(u, z.string().uuid().parse(firmId), v.email, v.role);
    refresh();
    return { message: "Team member invited" };
  });
}

export async function createDocumentRequestAction(firmId: string, fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const u = await user();
    const v = z
      .object({ businessId: z.string().uuid(), title: z.string().trim().min(3).max(200), description: z.string().trim().max(1000).nullable(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() })
      .parse({ businessId: fd.get("businessId"), title: fd.get("title"), description: (fd.get("description") as string) || null, dueDate: (fd.get("dueDate") as string) || null });
    await createDocumentRequest(u, z.string().uuid().parse(firmId), v);
    refresh();
    return { message: "Request sent to the client" };
  });
}

export async function caApproveEntryAction(businessId: string, entryId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireContextFor(z.string().uuid().parse(businessId), "approve");
    await postEntry(ctx, z.string().uuid().parse(entryId));
    refresh();
    return { message: `Entry approved for ${ctx.business.name}` };
  });
}

export async function caRejectEntryAction(businessId: string, entryId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireContextFor(z.string().uuid().parse(businessId), "approve");
    await rejectEntry(ctx, z.string().uuid().parse(entryId), reason.slice(0, 300));
    refresh();
    return { message: "Entry rejected" };
  });
}

export async function openClientAction(businessId: string, next = "/dashboard"): Promise<ActionResult> {
  const r = await runAction(async () => {
    await requireContextFor(z.string().uuid().parse(businessId), "view");
  });
  if (!r.ok) return r;
  (await cookies()).set(ACTIVE_BUSINESS_COOKIE, businessId, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  // Only same-app relative paths are allowed as a destination.
  redirect(next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard");
}
