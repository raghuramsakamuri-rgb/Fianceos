"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { appMode, env } from "@/lib/env";
import { getLocalStore } from "@/lib/db/local-store";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { hashPassword, randomToken, sha256Hex, verifyPassword } from "@/lib/auth/password";
import { LOCAL_SESSION_COOKIE, localSessionCookieOptions, signLocalSession } from "@/lib/auth/local-session";
import { ACTIVE_BUSINESS_COOKIE } from "@/lib/auth/context";
import { getSessionUser } from "@/lib/auth/session";
import { acceptPendingInvitations } from "@/lib/services/businesses";
import { rateLimit } from "@/lib/rate-limit";
import { DemoUnavailableError, startDemoSession } from "@/lib/demo/demo-session";

export type AuthState = { error?: string; message?: string; devResetLink?: string } | null;

const email = z.string().trim().toLowerCase().email("Enter a valid email address.").max(200);
const password = z
  .string()
  .min(10, "Use at least 10 characters.")
  .max(128)
  .regex(/[A-Za-z]/, "Include at least one letter.")
  .regex(/[0-9]/, "Include at least one number.");

async function clientKey(prefix: string) {
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip") ?? "local";
  return `${prefix}:${ip}`;
}

function safeNext(next: FormDataEntryValue | null) {
  const n = typeof next === "string" ? next : "";
  return n.startsWith("/") && !n.startsWith("//") ? n : "/dashboard";
}

export async function loginAction(_: AuthState, fd: FormData): Promise<AuthState> {
  const parsed = z.object({ email, password: z.string().min(1, "Enter your password.") }).safeParse({ email: fd.get("email"), password: fd.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  if (!rateLimit(await clientKey(`login:${parsed.data.email}`), 8, 10 * 60_000).ok) return { error: "Too many sign-in attempts. Try again in a few minutes." };

  if (appMode() === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signInWithPassword(parsed.data);
    if (error) return { error: "Incorrect email or password." };
  } else {
    const db = getLocalStore();
    const cred = await db.findOne("local_credentials", [["email", "eq", parsed.data.email]]);
    if (!cred || !(await verifyPassword(parsed.data.password, cred.password_hash))) return { error: "Incorrect email or password." };
    (await cookies()).set(LOCAL_SESSION_COOKIE, await signLocalSession(cred.user_id), localSessionCookieOptions);
  }
  const user = await getSessionUser();
  if (user) await acceptPendingInvitations(user);
  redirect(safeNext(fd.get("next")));
}

export async function signupAction(_: AuthState, fd: FormData): Promise<AuthState> {
  const parsed = z
    .object({ fullName: z.string().trim().min(2, "Enter your name.").max(120), email, password })
    .safeParse({ fullName: fd.get("fullName"), email: fd.get("email"), password: fd.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  if (!rateLimit(await clientKey("signup"), 5, 60 * 60_000).ok) return { error: "Too many sign-ups from this network. Try again later." };
  const { fullName, email: em, password: pw } = parsed.data;

  if (appMode() === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signUp({
      email: em,
      password: pw,
      options: { data: { full_name: fullName }, emailRedirectTo: `${env.appUrl}/auth/callback?next=/onboarding` },
    });
    if (error) return { error: error.message };
    if (!data.session) return { message: "Check your inbox to confirm your email address, then sign in." };
  } else {
    const db = getLocalStore();
    if (await db.findOne("local_credentials", [["email", "eq", em]])) return { error: "An account with this email already exists. Sign in instead." };
    const [user] = await db.insert("users", { email: em, full_name: fullName });
    await db.insert("local_credentials", { user_id: user.id, email: em, password_hash: await hashPassword(pw), reset_token_hash: null, reset_token_expires_at: null });
    (await cookies()).set(LOCAL_SESSION_COOKIE, await signLocalSession(user.id), localSessionCookieOptions);
  }
  const user = await getSessionUser();
  const accepted = user ? await acceptPendingInvitations(user) : 0;
  redirect(accepted ? "/dashboard" : "/onboarding");
}

export async function forgotPasswordAction(_: AuthState, fd: FormData): Promise<AuthState> {
  const parsed = email.safeParse(fd.get("email"));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  if (!rateLimit(await clientKey("forgot"), 5, 15 * 60_000).ok) return { error: "Too many requests. Try again later." };
  const generic = "If an account exists for that email, a reset link has been sent.";
  if (appMode() === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.resetPasswordForEmail(parsed.data, { redirectTo: `${env.appUrl}/auth/callback?next=/reset-password` });
    if (error) {
      console.error("[auth] password reset email failed", error.status, error.code, error.message);
      if (error.status === 429 || /rate limit/i.test(error.message)) {
        return { error: "Too many reset emails have been sent recently. Please wait an hour and try again." };
      }
      return { error: "We couldn't send the reset email right now. Please try again in a few minutes." };
    }
    return {
      message: `If an account exists for ${parsed.data}, a reset link is on its way. It can take a few minutes — check your spam folder too. No email? Make sure this is the address you signed up with.`,
    };
  }
  // Local mode has no email delivery. In development only, show the link on screen.
  const db = getLocalStore();
  const cred = await db.findOne("local_credentials", [["email", "eq", parsed.data]]);
  if (!cred) return { message: generic };
  if (process.env.NODE_ENV === "production") {
    return { message: "Password reset emails need Supabase Auth. Ask your administrator to reset your account." };
  }
  const token = randomToken();
  await db.update("local_credentials", [["id", "eq", cred.id]], {
    reset_token_hash: sha256Hex(token),
    reset_token_expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  });
  return { message: "Development mode: email delivery is not configured, so the reset link is shown below.", devResetLink: `/reset-password?token=${token}&email=${encodeURIComponent(parsed.data)}` };
}

export async function resetPasswordAction(_: AuthState, fd: FormData): Promise<AuthState> {
  const parsed = password.safeParse(fd.get("password"));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  if (fd.get("password") !== fd.get("confirm")) return { error: "Passwords do not match." };
  if (appMode() === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.updateUser({ password: parsed.data });
    if (error) return { error: "Your reset link has expired. Request a new one." };
    redirect("/dashboard");
  }
  const em = String(fd.get("email") ?? "").toLowerCase();
  const token = String(fd.get("token") ?? "");
  const db = getLocalStore();
  const cred = await db.findOne("local_credentials", [["email", "eq", em]]);
  if (!cred || !cred.reset_token_hash || cred.reset_token_hash !== sha256Hex(token) || !cred.reset_token_expires_at || cred.reset_token_expires_at < new Date().toISOString()) {
    return { error: "This reset link is invalid or has expired." };
  }
  await db.update("local_credentials", [["id", "eq", cred.id]], { password_hash: await hashPassword(parsed.data), reset_token_hash: null, reset_token_expires_at: null });
  (await cookies()).set(LOCAL_SESSION_COOKIE, await signLocalSession(cred.user_id), localSessionCookieOptions);
  redirect("/dashboard");
}

async function clearSession() {
  const jar = await cookies();
  if (appMode() === "supabase") {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut();
  }
  jar.delete(LOCAL_SESSION_COOKIE);
  jar.delete(ACTIVE_BUSINESS_COOKIE);
}

export async function logoutAction() {
  await clearSession();
  redirect("/login");
}

/** Leaving the public demo (test-mode switch turned off): sign out and offer a real account. */
export async function exitDemoAction() {
  await clearSession();
  redirect("/signup");
}

export async function startDemoAction(_prev: AuthState, fd?: FormData): Promise<AuthState> {
  if (!rateLimit(await clientKey("demo"), 20, 10 * 60_000).ok) return { error: "Too many demo requests. Try again shortly." };
  const persona = z.enum(["owner", "operator", "ca", "admin"]).catch("owner").parse(fd?.get("persona") ?? "owner");
  try {
    await startDemoSession(persona);
  } catch (err) {
    // The demo signs each persona in while it sets them up. If it fails part-way, do not
    // leave the visitor signed in as whichever persona came last, with no workspace.
    await clearSession().catch((e) => console.error("[demo] could not clear session", e));
    if (err instanceof DemoUnavailableError) return { error: err.message };
    console.error("[demo] failed to start", err);
    return { error: "Could not start the demo. Check the server logs." };
  }
  redirect("/dashboard");
}
