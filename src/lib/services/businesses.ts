import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import type { SessionUser } from "@/lib/auth/session";
import { getAdminStore } from "@/lib/auth/session";
import type { BusinessRole, BusinessRow } from "@/lib/db/schema";
import type { Store } from "@/lib/db/store";
import { DEFAULT_CHART_OF_ACCOUNTS, SYSTEM_CODES } from "@/lib/accounting/chart-of-accounts";
import { todayISO } from "@/lib/dates";
import { audit, notifyUsers } from "./audit";

export interface BusinessInput {
  name: string;
  business_type: string;
  gstin: string | null;
  pan: string | null;
  business_email: string;
  address: string | null;
  state: string | null;
  financial_year_start_month: number;
  currency: string;
  accounting_basis: "accrual" | "cash";
}

/**
 * Create a business, make the creator its owner, and seed the default chart of accounts
 * and a primary bank account. In Supabase an AFTER INSERT trigger on businesses creates
 * the owner membership atomically (so RLS lets the creator read the row back); locally
 * we create it here.
 */
export async function createBusiness(
  db: Store,
  user: SessionUser,
  input: BusinessInput & { legal_name?: string | null; industry?: string | null; existing_software?: string | null },
  opts: { isDemo?: boolean; creatorIsOwner?: boolean } = {},
) {
  const [business] = await db.insert("businesses", { ...input, is_demo: opts.isDemo ?? false, created_by: user.id });
  if (opts.creatorIsOwner === false) {
    // Created by FinanceOS staff for a client: the staff member is not the owner
    // (in Supabase the membership trigger added them; remove it with the same store).
    await db.remove("business_members", [["business_id", "eq", business.id], ["user_id", "eq", user.id]]);
  } else if (db.kind === "local") {
    await db.insert("business_members", {
      business_id: business.id,
      user_id: user.id,
      invited_email: null,
      role: "owner",
      status: "active",
    });
  }
  const accounts = await db.insert(
    "chart_of_accounts",
    DEFAULT_CHART_OF_ACCOUNTS.map((a) => ({
      business_id: business.id,
      code: a.code,
      name: a.name,
      type: a.type,
      subtype: a.subtype,
      category: a.category,
      description: a.description ?? null,
      is_system: Object.values(SYSTEM_CODES).includes(a.code as never),
      is_active: true,
    })),
  );
  const bankLedger = accounts.find((a) => a.code === SYSTEM_CODES.bank)!;
  await db.insert("bank_accounts", {
    business_id: business.id,
    name: "Primary current account",
    bank_name: null,
    account_number_masked: null,
    ifsc: null,
    ledger_account_id: bankLedger.id,
    opening_balance: 0,
    opening_balance_date: todayISO(),
    currency: input.currency,
  });
  await db.insert("audit_logs", {
    business_id: business.id,
    actor_id: user.id,
    actor_type: "user",
    action: "business.created",
    entity_type: "business",
    entity_id: business.id,
    summary: `Business "${business.name}" created${opts.isDemo ? " (synthetic demo data)" : ""}`,
    before: null,
    after: { name: business.name, gstin: business.gstin },
    metadata: null,
  });
  return business;
}

export async function updateBusiness(ctx: BusinessContext, input: Partial<BusinessInput>) {
  if (!ctx.can("manage")) throw new PermissionError("Only owners and admins can edit business settings.");
  const [updated] = await ctx.db.update("businesses", [["id", "eq", ctx.business.id]], input);
  await audit(ctx, {
    action: "business.updated",
    entityType: "business",
    entityId: ctx.business.id,
    summary: "Business profile updated",
    before: pick(ctx.business, Object.keys(input)),
    after: input as Record<string, unknown>,
  });
  return updated;
}

function pick(row: BusinessRow, keys: string[]) {
  return Object.fromEntries(keys.map((k) => [k, (row as unknown as Record<string, unknown>)[k]]));
}

export async function listMembers(ctx: BusinessContext) {
  const members = await ctx.db.list("business_members", { where: [["business_id", "eq", ctx.business.id]] });
  const userIds = members.map((m) => m.user_id).filter(Boolean) as string[];
  const users = userIds.length ? await getAdminStore().list("users", { where: [["id", "in", userIds]] }) : [];
  return members.map((m) => ({ ...m, user: users.find((u) => u.id === m.user_id) ?? null }));
}

/**
 * Invite a teammate by email. If they already have an account they are added directly;
 * otherwise a pending invitation is stored and accepted automatically when they sign up.
 * (Email delivery is not wired up in the MVP — the invite is accepted on sign-in.)
 */
export async function inviteMember(ctx: BusinessContext, email: string, role: BusinessRole) {
  if (!ctx.can("manage")) throw new PermissionError("Only owners and admins can invite members.");
  if (role === "owner") throw new PermissionError("Ownership cannot be granted by invitation.");
  const normalized = email.trim().toLowerCase();
  const admin = getAdminStore();
  const existingUser = await admin.findOne("users", [["email", "eq", normalized]]);
  const members = await ctx.db.list("business_members", { where: [["business_id", "eq", ctx.business.id]] });
  if (members.some((m) => (existingUser && m.user_id === existingUser.id) || m.invited_email === normalized)) {
    throw new PermissionError("That person is already a member or has a pending invitation.");
  }
  const [row] = await ctx.db.insert("business_members", {
    business_id: ctx.business.id,
    user_id: existingUser?.id ?? null,
    invited_email: existingUser ? null : normalized,
    role,
    status: existingUser ? "active" : "invited",
  });
  await audit(ctx, {
    action: "member.invited",
    entityType: "business_member",
    entityId: row.id,
    summary: `${normalized} invited as ${role}`,
    after: { email: normalized, role },
  });
  if (existingUser) {
    await notifyUsers([existingUser.id], {
      businessId: ctx.business.id,
      type: "member_added",
      title: `You were added to ${ctx.business.name}`,
      body: `Role: ${role}`,
      link: "/dashboard",
    });
  }
  return row;
}

export async function removeMember(ctx: BusinessContext, memberId: string) {
  if (!ctx.can("manage")) throw new PermissionError();
  const m = await ctx.db.getById("business_members", memberId);
  if (!m || m.business_id !== ctx.business.id) throw new PermissionError("Member not found.");
  if (m.role === "owner") throw new PermissionError("The owner cannot be removed.");
  await ctx.db.remove("business_members", [["id", "eq", m.id]]);
  await audit(ctx, {
    action: "member.removed",
    entityType: "business_member",
    entityId: m.id,
    summary: `Member removed (${m.invited_email ?? m.user_id})`,
    before: { role: m.role },
  });
}

/**
 * Convert pending invitations addressed to this user's email into active memberships.
 * Runs with the privileged store because the invitee is not yet a member (RLS would hide
 * the invitation from them); it only ever touches rows whose invited_email equals the
 * authenticated user's verified email.
 */
export async function acceptPendingInvitations(user: SessionUser) {
  const db = getAdminStore();
  const email = user.email.toLowerCase();
  const invites = await db.list("business_members", {
    where: [
      ["invited_email", "eq", email],
      ["status", "eq", "invited"],
    ],
  });
  for (const inv of invites) {
    await db.update("business_members", [["id", "eq", inv.id]], { user_id: user.id, status: "active", invited_email: null });
  }
  const firmInvites = await db.list("ca_firm_members", {
    where: [
      ["invited_email", "eq", email],
      ["status", "eq", "invited"],
    ],
  });
  for (const inv of firmInvites) {
    await db.update("ca_firm_members", [["id", "eq", inv.id]], { user_id: user.id, status: "active", invited_email: null });
  }
  return invites.length + firmInvites.length;
}

/** Ensure the public.users profile row exists (local mode; Supabase uses a trigger). */
export async function ensureUserProfile(db: Store, user: { id: string; email: string; full_name: string | null }) {
  const existing = await db.getById("users", user.id);
  if (!existing) await db.insert("users", { id: user.id, email: user.email.toLowerCase(), full_name: user.full_name });
}
