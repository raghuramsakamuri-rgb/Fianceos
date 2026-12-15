import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { cookies } from "next/headers";
import { appMode, env } from "@/lib/env";
import { getLocalStore, localUploadsDir } from "@/lib/db/local-store";
import { SupabaseStore } from "@/lib/db/supabase-store";
import type { Store } from "@/lib/db/store";
import type { BusinessRow, TableName } from "@/lib/db/schema";
import type { SessionUser } from "@/lib/auth/session";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { LOCAL_SESSION_COOKIE, localSessionCookieOptions, signLocalSession } from "@/lib/auth/local-session";
import { ACTIVE_BUSINESS_COOKIE, type BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import { randomToken } from "@/lib/auth/password";
import { todayISO } from "@/lib/dates";
import { seedDemoBusiness, DEMO_FIRM_NAME } from "./seed";
import { DEMO_PARTNER_FIRM_NAME, DEMO_SECOND_CLIENT, seedManagedService, seedSecondClient, type DemoPersonas } from "./managed-seed";

const LOCAL_DEMO_EMAIL = "demo@financeos.local";

export type DemoPersona = "owner" | "operator" | "ca" | "admin";

/** Fictional demo people. Local mode uses these addresses; Supabase plus-addresses DEMO_USER_EMAIL. */
const PERSONA_NAMES: Record<DemoPersona, string> = {
  owner: "Demo User",
  operator: "Priya Nair (demo operator)",
  ca: "CA Kavya Iyer (demo reviewer)",
  admin: "Arjun Mehta (demo admin)",
};

function personaEmail(base: string, p: DemoPersona) {
  if (p === "owner") return base;
  const [local, domain] = base.split("@");
  return `${local}+${p}@${domain}`;
}

export class DemoUnavailableError extends Error {}

/** True for the shared demo personas (demo owner, operator, CA, admin), never a real account. */
export function isDemoPersonaEmail(email: string): boolean {
  const e = email.toLowerCase();
  return (["owner", "operator", "ca", "admin"] as DemoPersona[]).some(
    (p) => e === personaEmail(LOCAL_DEMO_EMAIL, p).toLowerCase() || e === personaEmail(env.demoEmail, p).toLowerCase(),
  );
}

/** Store that may seed a sandbox: the local store, or the service role (server-side only, for this user's own sandbox). */
function seedingStore(): Store {
  return appMode() === "local" ? getLocalStore() : new SupabaseStore(createSupabaseAdminClient());
}

/**
 * Test mode for a real account: the user's own private sandbox, a demo business with synthetic
 * data that only they belong to. Created on first use; never shared with the public demo.
 */
export async function ensureSandbox(user: SessionUser): Promise<BusinessRow> {
  if (isDemoPersonaEmail(user.email)) throw new PermissionError("The public demo is already a test workspace.");
  const db = seedingStore();
  const memberships = await db.list("business_members", { where: [["user_id", "eq", user.id], ["role", "eq", "owner"], ["status", "eq", "active"]] });
  const owned = memberships.length ? await db.list("businesses", { where: [["id", "in", memberships.map((m) => m.business_id)]] }) : [];
  const existing = owned.find((b) => b.is_demo && b.created_by === user.id);
  if (existing) return existing;
  return seedDemoBusiness(db, user, todayISO());
}

async function ensureDemoData(db: Store, personas: DemoPersonas) {
  const user = personas.owner;
  const memberships = await db.list("business_members", { where: [["user_id", "eq", user.id]] });
  const businesses = memberships.length ? await db.list("businesses", { where: [["id", "in", memberships.map((m) => m.business_id)]] }) : [];
  let demo = businesses.find((b) => b.is_demo);
  if (!demo) {
    // The owner persona is only a business owner; the demo's CA firm is seeded with the CA persona.
    demo = await seedDemoBusiness(db, user, todayISO());
  }
  // Managed-service layer (idempotent): staff personas, engagement, close, tax draft, review.
  const firm = await seedManagedService(db, personas, demo, todayISO());
  const partner = firm ?? (await db.findOne("ca_firms", [["name", "eq", DEMO_PARTNER_FIRM_NAME]]));
  if (partner) await seedSecondClient(db, personas, partner, todayISO());
  return demo;
}

/** Sign the visitor into the clearly-labelled demo workspace as one of the demo personas. */
export async function startDemoSession(persona: DemoPersona = "owner"): Promise<void> {
  const jar = await cookies();
  if (appMode() === "local") {
    const db = getLocalStore();
    const users = {} as Record<DemoPersona, { id: string; email: string; full_name: string | null }>;
    for (const p of ["owner", "operator", "ca", "admin"] as DemoPersona[]) {
      const email = personaEmail(LOCAL_DEMO_EMAIL, p);
      let u = await db.findOne("users", [["email", "eq", email]]);
      if (!u) [u] = await db.insert("users", { email, full_name: PERSONA_NAMES[p] });
      users[p] = u;
    }
    const business = await ensureDemoData(db, users);
    jar.set(LOCAL_SESSION_COOKIE, await signLocalSession(users[persona].id), localSessionCookieOptions);
    jar.set(ACTIVE_BUSINESS_COOKIE, business.id, { ...localSessionCookieOptions, httpOnly: true });
    return;
  }

  if (!env.demoPassword || !env.supabaseServiceRoleKey) {
    throw new DemoUnavailableError("Demo access is not configured. Set DEMO_USER_EMAIL, DEMO_USER_PASSWORD and SUPABASE_SERVICE_ROLE_KEY.");
  }
  const client = await createSupabaseServerClient();
  const admin = createSupabaseAdminClient();
  const users = {} as Record<DemoPersona, { id: string; email: string; full_name: string | null }>;
  for (const p of ["owner", "operator", "ca", "admin"] as DemoPersona[]) {
    const email = personaEmail(env.demoEmail, p);
    let signIn = await client.auth.signInWithPassword({ email, password: env.demoPassword });
    if (signIn.error) {
      const created = await admin.auth.admin.createUser({ email, password: env.demoPassword, email_confirm: true, user_metadata: { full_name: PERSONA_NAMES[p] } });
      if (created.error) throw new DemoUnavailableError(`Could not create demo user: ${created.error.message}`);
      signIn = await client.auth.signInWithPassword({ email, password: env.demoPassword });
      if (signIn.error) throw new DemoUnavailableError(signIn.error.message);
    }
    users[p] = { id: signIn.data.user!.id, email, full_name: PERSONA_NAMES[p] };
  }
  // Seed with the service role (one-off, server-side, for the demo personas only).
  const business = await ensureDemoData(new SupabaseStore(admin), users);
  // Leave the chosen persona signed in (the loop above signed each one in turn).
  const final = await client.auth.signInWithPassword({ email: users[persona].email, password: env.demoPassword });
  if (final.error) throw new DemoUnavailableError(final.error.message);
  jar.set(ACTIVE_BUSINESS_COOKIE, business.id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
}

const BUSINESS_TABLES: TableName[] = [
  "review_comments",
  "tax_estimates",
  "review_requests",
  "close_tasks",
  "monthly_closes",
  "messages",
  "onboarding_items",
  "service_engagements",
  "tax_payments",
  "tds_credits",
  "integration_imports",
  "reconciliation_matches",
  "payments",
  "invoices",
  "bank_transactions",
  "journal_entry_lines",
  "journal_entries",
  "extracted_document_data",
  "documents",
  "document_requests",
  "compliance_tasks",
  "bank_accounts",
  "vendors",
  "customers",
  "chart_of_accounts",
  "agent_runs",
  "notifications",
  "audit_logs",
  "ca_client_access",
  "business_members",
];

/** Delete and re-create the demo business. Refuses for anything that is not a demo business. */
export async function resetDemoData(ctx: BusinessContext) {
  if (!ctx.business.is_demo) throw new PermissionError("Only demo workspaces can be reset.");
  if (ctx.via !== "member") throw new PermissionError("Sign in as the demo business owner to reset the demo.");
  if (!ctx.can("manage")) throw new PermissionError();
  const businessId = ctx.business.id;
  if (!isDemoPersonaEmail(ctx.user.email)) return resetSandbox(ctx);
  if (appMode() === "local") {
    const db = getLocalStore();
    const firms = await db.list("ca_firms", { where: [["created_by", "eq", ctx.user.id]] });
    const second = await db.findOne("businesses", [["name", "eq", DEMO_SECOND_CLIENT], ["is_demo", "eq", true]]);
    for (const bid of [businessId, ...(second ? [second.id] : [])]) {
      for (const t of BUSINESS_TABLES) await db.remove(t, [["business_id", "eq", bid] as never]);
      await db.remove("tax_rule_versions", [["scope_business_id", "eq", bid]]);
      await db.remove("businesses", [["id", "eq", bid]]);
      await fs.rm(path.join(localUploadsDir(), bid), { recursive: true, force: true });
    }
    const partner = await db.list("ca_firms", { where: [["name", "eq", DEMO_PARTNER_FIRM_NAME]] });
    for (const f of [...firms.filter((f) => f.name === DEMO_FIRM_NAME), ...partner]) {
      await db.remove("ca_firm_members", [["ca_firm_id", "eq", f.id]]);
      await db.remove("ca_client_access", [["ca_firm_id", "eq", f.id]]);
      await db.remove("ca_firms", [["id", "eq", f.id]]);
    }
    const owner = (await db.findOne("users", [["email", "eq", LOCAL_DEMO_EMAIL]])) ?? (await db.getById("users", ctx.user.id))!;
    const personas = { owner } as unknown as DemoPersonas;
    for (const p of ["operator", "ca", "admin"] as const) {
      const email = personaEmail(LOCAL_DEMO_EMAIL, p);
      personas[p] = (await db.findOne("users", [["email", "eq", email]])) ?? (await db.insert("users", { email, full_name: PERSONA_NAMES[p] }))[0];
    }
    const business = await ensureDemoData(db, personas);
    (await cookies()).set(ACTIVE_BUSINESS_COOKIE, business.id, { ...localSessionCookieOptions });
    return business;
  }
  const admin = createSupabaseAdminClient();
  const store = new SupabaseStore(admin);
  const firms = await store.list("ca_firms", { where: [["created_by", "eq", ctx.user.id]] });
  const ownerEmail = env.demoEmail;
  const { data: files } = await admin.storage.from(env.storageBucket).list(businessId, { limit: 1000 });
  for (const folder of files ?? []) {
    const { data: inner } = await admin.storage.from(env.storageBucket).list(`${businessId}/${folder.name}`);
    if (inner?.length) await admin.storage.from(env.storageBucket).remove(inner.map((f) => `${businessId}/${folder.name}/${f.name}`));
  }
  // ON DELETE CASCADE removes all tenant rows; the integrity triggers allow this only for demo businesses.
  await admin.from("businesses").delete().eq("id", businessId).eq("is_demo", true);
  await admin.from("businesses").delete().eq("name", DEMO_SECOND_CLIENT).eq("is_demo", true);
  for (const f of firms.filter((f) => f.name === DEMO_FIRM_NAME)) await admin.from("ca_firms").delete().eq("id", f.id);
  await admin.from("ca_firms").delete().eq("name", DEMO_PARTNER_FIRM_NAME);
  const personas = {} as DemoPersonas;
  for (const p of ["owner", "operator", "ca", "admin"] as DemoPersona[]) {
    const u = await store.findOne("users", [["email", "eq", personaEmail(ownerEmail, p)]]);
    if (!u) throw new PermissionError("Demo personas are missing — start the demo again from the sign-in page.");
    personas[p] = u;
  }
  const business = await ensureDemoData(store, personas);
  (await cookies()).set(ACTIVE_BUSINESS_COOKIE, business.id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  return business;
}

/** Reset a real user's own test-mode sandbox: delete just that business and seed a fresh one. */
async function resetSandbox(ctx: BusinessContext) {
  const b = ctx.business;
  if (!b.is_demo || b.created_by !== ctx.user.id) throw new PermissionError("Only your own test-mode workspace can be reset.");
  if (appMode() === "local") {
    const db = getLocalStore();
    for (const t of BUSINESS_TABLES) await db.remove(t, [["business_id", "eq", b.id] as never]);
    await db.remove("tax_rule_versions", [["scope_business_id", "eq", b.id]]);
    await db.remove("businesses", [["id", "eq", b.id]]);
    await fs.rm(path.join(localUploadsDir(), b.id), { recursive: true, force: true });
  } else {
    const admin = createSupabaseAdminClient();
    const { data: files } = await admin.storage.from(env.storageBucket).list(b.id, { limit: 1000 });
    for (const folder of files ?? []) {
      const { data: inner } = await admin.storage.from(env.storageBucket).list(`${b.id}/${folder.name}`);
      if (inner?.length) await admin.storage.from(env.storageBucket).remove(inner.map((f) => `${b.id}/${folder.name}/${f.name}`));
    }
    await admin.from("businesses").delete().eq("id", b.id).eq("is_demo", true).eq("created_by", ctx.user.id);
  }
  const fresh = await ensureSandbox(ctx.user);
  (await cookies()).set(ACTIVE_BUSINESS_COOKIE, fresh.id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  return fresh;
}

export { randomToken };
