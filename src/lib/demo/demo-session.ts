import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { cookies } from "next/headers";
import { appMode, env } from "@/lib/env";
import { getLocalStore, localUploadsDir } from "@/lib/db/local-store";
import { SupabaseStore } from "@/lib/db/supabase-store";
import type { Store } from "@/lib/db/store";
import type { TableName } from "@/lib/db/schema";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { LOCAL_SESSION_COOKIE, localSessionCookieOptions, signLocalSession } from "@/lib/auth/local-session";
import { ACTIVE_BUSINESS_COOKIE, type BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import { randomToken } from "@/lib/auth/password";
import { todayISO } from "@/lib/dates";
import { seedDemoBusiness, seedDemoFirm, DEMO_FIRM_NAME } from "./seed";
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

async function ensureDemoData(db: Store, personas: DemoPersonas) {
  const user = personas.owner;
  const memberships = await db.list("business_members", { where: [["user_id", "eq", user.id]] });
  const businesses = memberships.length ? await db.list("businesses", { where: [["id", "in", memberships.map((m) => m.business_id)]] }) : [];
  let demo = businesses.find((b) => b.is_demo);
  if (!demo) {
    demo = await seedDemoBusiness(db, user, todayISO());
    await seedDemoFirm(db, user, demo);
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

export { randomToken };
