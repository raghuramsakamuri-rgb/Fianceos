"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { z } from "zod";
import { ACTIVE_BUSINESS_COOKIE, listAccessibleBusinesses, requireActionContext } from "@/lib/auth/context";
import { getSessionUser, getUserStore } from "@/lib/auth/session";
import { createBusiness, inviteMember, removeMember, updateBusiness } from "@/lib/services/businesses";
import { grantAccessByCode, respondToAccess, createFirm } from "@/lib/services/ca";
import { createBankAccount } from "@/lib/services/bank";
import { ensureSandbox, isDemoPersonaEmail, resetDemoData } from "@/lib/demo/demo-session";
import { exitDemoAction } from "@/app/actions/auth";
import { validateGstin, validatePan } from "@/lib/gst";
import { runAction, formOptional, formString, type ActionResult } from "@/lib/actions";

const businessSchema = z.object({
  name: z.string().trim().min(2, "Business name is required").max(200),
  business_type: z.string().trim().min(2).max(120),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .nullable()
    .refine((g) => !g || validateGstin(g).valid, "GSTIN is invalid — check the format and checksum digit"),
  pan: z
    .string()
    .trim()
    .toUpperCase()
    .nullable()
    .refine((p) => !p || validatePan(p), "PAN should look like ABCDE1234F"),
  business_email: z.string().trim().toLowerCase().email("Enter a valid business email"),
  address: z.string().trim().max(500).nullable(),
  state: z.string().trim().max(80).nullable(),
  financial_year_start_month: z.coerce.number().int().min(1).max(12),
  currency: z.string().trim().length(3).toUpperCase(),
  accounting_basis: z.enum(["accrual", "cash"]),
});

function readBusiness(fd: FormData) {
  return businessSchema.parse({
    name: formString(fd, "name"),
    business_type: formString(fd, "business_type"),
    gstin: formOptional(fd, "gstin"),
    pan: formOptional(fd, "pan"),
    business_email: formString(fd, "business_email"),
    address: formOptional(fd, "address"),
    state: formOptional(fd, "state"),
    financial_year_start_month: formString(fd, "financial_year_start_month") || "4",
    currency: formString(fd, "currency") || "INR",
    accounting_basis: formString(fd, "accounting_basis") || "accrual",
  });
}

export async function createBusinessAction(fd: FormData): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) redirect("/login?expired=1");
  let businessId = "";
  const r = await runAction(async () => {
    const input = readBusiness(fd);
    if (input.gstin && input.pan && input.gstin.slice(2, 12) !== input.pan) {
      throw new z.ZodError([{ code: "custom", path: ["pan"], message: "PAN does not match the PAN embedded in the GSTIN", input: input.pan }]);
    }
    const business = await createBusiness(await getUserStore(), user, input);
    businessId = business.id;
  });
  if (!r.ok) return r;
  (await cookies()).set(ACTIVE_BUSINESS_COOKIE, businessId, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  redirect("/dashboard");
}

export async function createFirmAction(fd: FormData): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) redirect("/login?expired=1");
  const r = await runAction(async () => {
    const input = z
      .object({ name: z.string().trim().min(2).max(200), email: z.string().trim().email(), registrationNumber: z.string().trim().max(60).nullable(), phone: z.string().trim().max(20).nullable() })
      .parse({ name: formString(fd, "firm_name"), email: formString(fd, "firm_email"), registrationNumber: formOptional(fd, "registration_number"), phone: formOptional(fd, "phone") });
    await createFirm(user, input);
  });
  if (!r.ok) return r;
  redirect("/ca-portal");
}

export async function switchBusinessAction(businessId: string) {
  const all = await listAccessibleBusinesses();
  if (!all.some((a) => a.business.id === businessId)) return { ok: false as const, error: "You do not have access to that business." };
  (await cookies()).set(ACTIVE_BUSINESS_COOKIE, businessId, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  redirect("/dashboard");
}

export async function updateBusinessAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("manage");
    await updateBusiness(ctx, readBusiness(fd));
    refresh();
    return { message: "Business profile updated" };
  });
}

export async function inviteMemberAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("manage");
    const { email, role } = z
      .object({ email: z.string().trim().email(), role: z.enum(["admin", "accountant", "reviewer", "viewer"]) })
      .parse({ email: formString(fd, "email"), role: formString(fd, "role") });
    const row = await inviteMember(ctx, email, role);
    refresh();
    return { message: row.status === "active" ? "Member added" : "Invitation saved — it will be accepted when they sign up with this email" };
  });
}

export async function removeMemberAction(memberId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("manage");
    await removeMember(ctx, memberId);
    refresh();
    return { message: "Member removed" };
  });
}

export async function grantCaAccessAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("manage");
    const { code, level } = z.object({ code: z.string().trim().min(4).max(20), level: z.enum(["full", "review", "read"]) }).parse({ code: formString(fd, "code"), level: formString(fd, "level") });
    const firm = await grantAccessByCode(ctx, code, level);
    refresh();
    return { message: `${firm.name} now has ${level} access` };
  });
}

export async function respondCaAccessAction(accessId: string, decision: "approve" | "decline" | "revoke", level?: "full" | "review" | "read"): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("manage");
    await respondToAccess(ctx, accessId, decision, level);
    refresh();
    return { message: decision === "approve" ? "Access granted" : decision === "decline" ? "Request declined" : "Access revoked" };
  });
}

export async function createBankAccountAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    const input = z
      .object({
        name: z.string().trim().min(2).max(80),
        bankName: z.string().trim().max(80).nullable(),
        last4: z.string().trim().regex(/^\d{4}$/, "Last 4 digits only").nullable(),
        ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "IFSC looks invalid").nullable(),
        openingBalance: z.coerce.number().finite(),
        openingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      })
      .parse({
        name: formString(fd, "name"),
        bankName: formOptional(fd, "bank_name"),
        last4: formOptional(fd, "last4"),
        ifsc: formOptional(fd, "ifsc"),
        openingBalance: formString(fd, "opening_balance") || "0",
        openingDate: formString(fd, "opening_date") || ctx.today,
      });
    await createBankAccount(ctx, input);
    refresh();
    return { message: "Bank account added" };
  });
}

export async function resetDemoAction(): Promise<ActionResult> {
  const r = await runAction(async () => {
    const ctx = await requireActionContext("manage");
    await resetDemoData(ctx);
  });
  if (!r.ok) return r;
  redirect("/dashboard");
}

const activeCookie = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" };

/**
 * The top-bar test-mode switch. On: open the user's private sandbox (synthetic data, created on
 * first use). Off: back to their real business. Demo visitors switching off leave the demo.
 */
export async function setTestModeAction(on: boolean): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return { ok: false, error: "Your session has expired. Please sign in again." };
  if (isDemoPersonaEmail(user.email)) {
    if (on) return { ok: true };
    await exitDemoAction();
    return { ok: true };
  }
  const jar = await cookies();
  if (on) {
    const r = await runAction(async () => {
      const sandbox = await ensureSandbox(user);
      jar.set(ACTIVE_BUSINESS_COOKIE, sandbox.id, activeCookie);
    });
    if (!r.ok) return r;
    redirect("/dashboard");
  }
  const all = await listAccessibleBusinesses();
  const real = all.find((a) => a.via === "member" && !a.business.is_demo) ?? all.find((a) => !a.business.is_demo);
  if (!real) {
    jar.delete(ACTIVE_BUSINESS_COOKIE);
    redirect("/onboarding");
  }
  jar.set(ACTIVE_BUSINESS_COOKIE, real.business.id, activeCookie);
  redirect(real.via === "ca" ? "/ca-portal" : real.via === "staff" ? "/operations" : "/dashboard");
}
