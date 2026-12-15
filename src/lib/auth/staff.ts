import "server-only";
import { cache } from "react";
import type { PlatformStaffRow } from "@/lib/db/schema";
import { getAdminStore, getSessionUser, getUserStore, type SessionUser } from "./session";

/**
 * FinanceOS staff (admins and finance operators). Staff rows are created by an existing
 * admin; the very first admin is bootstrapped from PLATFORM_ADMIN_EMAILS (server-only env).
 * Staff with scope 'demo' can only ever reach demo businesses.
 */
function bootstrapAdminEmails(): string[] {
  return (process.env.PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

async function bootstrap(user: SessionUser): Promise<PlatformStaffRow | null> {
  if (!bootstrapAdminEmails().includes(user.email.toLowerCase())) return null;
  const admin = getAdminStore();
  const existing = await admin.findOne("platform_staff", [["user_id", "eq", user.id]]);
  if (existing) return existing;
  const [row] = await admin.insert("platform_staff", {
    user_id: user.id,
    invited_email: null,
    full_name: user.full_name,
    role: "admin",
    status: "active",
    scope: "all",
    created_by: null,
  });
  return row;
}

/** The signed-in user's active staff record, or null for clients and CA firms. */
export const getStaff = cache(async (): Promise<PlatformStaffRow | null> => {
  const user = await getSessionUser();
  if (!user) return null;
  const db = await getUserStore();
  const admin = getAdminStore();
  // Both lookups at once: most users are not staff, and waiting for the first before
  // checking for an invitation added a round trip to every page.
  const [own, invited] = await Promise.all([
    db.findOne("platform_staff", [["user_id", "eq", user.id]]),
    admin.findOne("platform_staff", [["invited_email", "eq", user.email.toLowerCase()]]),
  ]);
  let row = own;
  if (!row) {
    // Pending invitation by email becomes active on first sign-in.
    if (invited && invited.status === "invited") {
      [row] = await admin.update("platform_staff", [["id", "eq", invited.id]], { user_id: user.id, invited_email: null, status: "active", full_name: invited.full_name ?? user.full_name });
    } else {
      row = await bootstrap(user);
    }
  }
  return row && row.status === "active" ? row : null;
});

export type Persona = "admin" | "operator" | "ca" | "client";

/** Which home experience the user gets. Staff outrank CA membership, which outranks client membership. */
export const getPersona = cache(async (): Promise<Persona> => {
  const user = await getSessionUser();
  if (!user) return "client";
  const db = await getUserStore();
  const [staff, firms, memberships] = await Promise.all([
    getStaff(),
    db.count("ca_firm_members", [
      ["user_id", "eq", user.id],
      ["status", "eq", "active"],
    ]),
    db.count("business_members", [
      ["user_id", "eq", user.id],
      ["status", "eq", "active"],
    ]),
  ]);
  if (staff) return staff.role;
  if (!firms) return "client";
  return memberships ? "client" : "ca";
});

export class StaffPermissionError extends Error {}

export async function requireStaff(roles: ("admin" | "operator")[] = ["admin", "operator"]): Promise<{ user: SessionUser; staff: PlatformStaffRow }> {
  const user = await getSessionUser();
  const staff = await getStaff();
  if (!user || !staff || !roles.includes(staff.role)) {
    const { PermissionError } = await import("./context");
    throw new PermissionError(roles.length === 1 && roles[0] === "admin" ? "Only FinanceOS administrators can do this." : "Only the FinanceOS team can do this.");
  }
  return { user, staff };
}
