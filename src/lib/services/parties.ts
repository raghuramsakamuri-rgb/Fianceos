import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import type { PartyRow } from "@/lib/db/schema";
import { audit } from "./audit";
import { validateGstin } from "@/lib/gst";

type PartyTable = "vendors" | "customers";

export function normaliseName(s: string) {
  return s
    .toLowerCase()
    .replace(/\b(pvt|private|ltd|limited|llp|inc|co|company|the)\b\.?/g, "")
    .replace(/[^a-z0-9]/g, "");
}

export async function listParties(ctx: Pick<BusinessContext, "db" | "business">, table: PartyTable) {
  return ctx.db.list(table, { where: [["business_id", "eq", ctx.business.id]], order: [["name", "asc"]] });
}

/** Find a vendor/customer by GSTIN first, then by normalised name. Never fuzzy-guesses beyond that. */
export async function findParty(
  ctx: Pick<BusinessContext, "db" | "business">,
  table: PartyTable,
  name: string | null,
  gstin: string | null,
): Promise<PartyRow | null> {
  const all = await listParties(ctx, table);
  if (gstin) {
    const byGstin = all.find((p) => p.gstin?.toUpperCase() === gstin.toUpperCase());
    if (byGstin) return byGstin;
  }
  if (name) {
    const n = normaliseName(name);
    const byName = all.find((p) => normaliseName(p.name) === n);
    if (byName) return byName;
  }
  return null;
}

export async function findOrCreateParty(
  ctx: BusinessContext,
  table: PartyTable,
  input: { name: string; gstin: string | null; state?: string | null },
) {
  const existing = await findParty(ctx, table, input.name, input.gstin);
  if (existing) return existing;
  if (!ctx.can("edit")) throw new PermissionError();
  const [row] = await ctx.db.insert(table, {
    business_id: ctx.business.id,
    name: input.name.trim(),
    gstin: input.gstin?.toUpperCase() ?? null,
    email: null,
    phone: null,
    address: null,
    state: input.state ?? null,
    default_account_id: null,
  });
  await audit(ctx, {
    action: `${table === "vendors" ? "vendor" : "customer"}.created`,
    entityType: table === "vendors" ? "vendor" : "customer",
    entityId: row.id,
    summary: `${table === "vendors" ? "Vendor" : "Customer"} "${row.name}" created`,
  });
  return row;
}

export async function upsertParty(
  ctx: BusinessContext,
  table: PartyTable,
  id: string | null,
  input: Pick<PartyRow, "name" | "gstin" | "email" | "phone" | "address" | "state" | "default_account_id">,
) {
  if (!ctx.can("edit")) throw new PermissionError();
  // Never trust a client-supplied account id: it must be an active account of THIS business
  // of a type that makes sense for the party (expenses/assets for vendors, revenue for customers).
  if (input.default_account_id) {
    const acc = await ctx.db.getById("chart_of_accounts", input.default_account_id);
    const okType = table === "vendors" ? acc?.type === "expense" || acc?.subtype === "fixed_asset" || acc?.subtype === "inventory" : acc?.type === "revenue";
    if (!acc || acc.business_id !== ctx.business.id || !acc.is_active || !okType) throw new PermissionError("Choose a valid default account from this business's chart of accounts.");
  }
  if (input.gstin && !validateGstin(input.gstin).valid) throw new PermissionError(`GSTIN looks invalid: ${validateGstin(input.gstin).reason}.`);
  if (id) {
    const current = await ctx.db.getById(table, id);
    if (!current || current.business_id !== ctx.business.id) throw new PermissionError("Not found.");
    const [row] = await ctx.db.update(table, [["id", "eq", id]], input);
    await audit(ctx, {
      action: `${table === "vendors" ? "vendor" : "customer"}.updated`,
      entityType: table === "vendors" ? "vendor" : "customer",
      entityId: id,
      summary: `${row.name} updated`,
    });
    return row;
  }
  const [row] = await ctx.db.insert(table, { ...input, business_id: ctx.business.id });
  await audit(ctx, {
    action: `${table === "vendors" ? "vendor" : "customer"}.created`,
    entityType: table === "vendors" ? "vendor" : "customer",
    entityId: row.id,
    summary: `${row.name} created`,
  });
  return row;
}
