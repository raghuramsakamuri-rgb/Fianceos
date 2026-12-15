import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { BusinessRole, BusinessRow, CaFirmRow, FirmRole, PlatformStaffRow, StaffRole } from "@/lib/db/schema";
import type { Store } from "@/lib/db/store";
import { todayISO, type ISODate } from "@/lib/dates";
import { caCapabilities, ROLE_CAPABILITIES, STAFF_CAPABILITIES, type Capability } from "./permissions";
import { getSessionUser, getUserStore, type SessionUser } from "./session";
import { getStaff } from "./staff";

export const ACTIVE_BUSINESS_COOKIE = "fos_business";

export class PermissionError extends Error {
  constructor(message = "You do not have permission to do that.") {
    super(message);
    this.name = "PermissionError";
  }
}

export interface BusinessAccess {
  business: BusinessRow;
  role: BusinessRole | FirmRole | `staff_${StaffRole}`;
  via: "member" | "ca" | "staff";
  caFirm: CaFirmRow | null;
  capabilities: Capability[];
}

/**
 * Businesses a FinanceOS staff member may open. Admins: every business under a service
 * engagement. Operators: only engagements assigned to them that have not ended.
 * Demo-scoped staff: demo businesses only, never a real client.
 */
async function staffBusinesses(staff: PlatformStaffRow, userId: string) {
  const db = await getUserStore();
  const engagements = await db.list("service_engagements", {
    where: staff.role === "admin" ? [] : [["assigned_operator_id", "eq", userId]],
  });
  const live = engagements.filter((e) => staff.role === "admin" || e.status !== "ended");
  if (!live.length) return [];
  const businesses = await db.list("businesses", { where: [["id", "in", live.map((e) => e.business_id)]] });
  return businesses.filter((b) => staff.scope === "all" || b.is_demo);
}

export interface BusinessContext extends BusinessAccess {
  user: SessionUser;
  db: Store;
  today: ISODate;
  can: (c: Capability) => boolean;
}

/**
 * Every business the user can open: as a member, or through a CA firm that the business
 * has explicitly granted access to (ca_client_access.status = 'active').
 */
export const listAccessibleBusinesses = cache(async (): Promise<BusinessAccess[]> => {
  const user = await getSessionUser();
  if (!user) return [];
  const db = await getUserStore();
  const out = new Map<string, BusinessAccess>();

  // Independent lookups run side by side; only each one's follow-up waits for it.
  const [members, firmSide, staffSide] = await Promise.all([
    (async () => {
      const memberships = await db.list("business_members", {
        where: [
          ["user_id", "eq", user.id],
          ["status", "eq", "active"],
        ],
      });
      const businesses = memberships.length ? await db.list("businesses", { where: [["id", "in", memberships.map((m) => m.business_id)]] }) : [];
      return { memberships, businesses };
    })(),
    (async () => {
      const firmMemberships = await db.list("ca_firm_members", {
        where: [
          ["user_id", "eq", user.id],
          ["status", "eq", "active"],
        ],
      });
      if (!firmMemberships.length) return null;
      const firmIds = firmMemberships.map((f) => f.ca_firm_id);
      const [firms, grants] = await Promise.all([
        db.list("ca_firms", { where: [["id", "in", firmIds]] }),
        db.list("ca_client_access", {
          where: [
            ["ca_firm_id", "in", firmIds],
            ["status", "eq", "active"],
          ],
        }),
      ]);
      const clientIds = [...new Set(grants.map((g) => g.business_id))];
      const clients = clientIds.length ? await db.list("businesses", { where: [["id", "in", clientIds]] }) : [];
      return { firmMemberships, firms, grants, clients };
    })(),
    (async () => {
      const staff = await getStaff();
      return staff ? { staff, businesses: await staffBusinesses(staff, user.id) } : null;
    })(),
  ]);

  for (const m of members.memberships) {
    const b = members.businesses.find((x) => x.id === m.business_id);
    if (b) out.set(b.id, { business: b, role: m.role, via: "member", caFirm: null, capabilities: ROLE_CAPABILITIES[m.role] });
  }
  if (firmSide) {
    const { firmMemberships, firms, grants, clients } = firmSide;
    for (const g of grants) {
      const b = clients.find((x) => x.id === g.business_id);
      const fm = firmMemberships.find((f) => f.ca_firm_id === g.ca_firm_id);
      const firm = firms.find((f) => f.id === g.ca_firm_id) ?? null;
      if (!b || !fm || out.has(b.id)) continue;
      out.set(b.id, {
        business: b,
        role: fm.role,
        via: "ca",
        caFirm: firm,
        capabilities: caCapabilities(fm.role, g.access_level),
      });
    }
  }
  if (staffSide) {
    const { staff } = staffSide;
    for (const b of staffSide.businesses) {
      const existing = out.get(b.id);
      // A staff member who is also a client member keeps whichever access is broader.
      if (existing && existing.capabilities.length >= STAFF_CAPABILITIES[staff.role].length) continue;
      out.set(b.id, { business: b, role: `staff_${staff.role}`, via: "staff", caFirm: null, capabilities: STAFF_CAPABILITIES[staff.role] });
    }
  }
  return [...out.values()].sort((a, b) => a.business.name.localeCompare(b.business.name));
});

/** Current business context for this request, or null (no user / no accessible business). */
export const getBusinessContext = cache(async (): Promise<BusinessContext | null> => {
  const user = await getSessionUser();
  if (!user) return null;
  const all = await listAccessibleBusinesses();
  if (!all.length) return null;
  const wanted = (await cookies()).get(ACTIVE_BUSINESS_COOKIE)?.value;
  // Without a choice, prefer the user's real books over a test-mode sandbox.
  const access =
    all.find((a) => a.business.id === wanted) ??
    all.find((a) => a.via === "member" && !a.business.is_demo) ??
    all.find((a) => a.via === "member") ??
    all[0];
  const db = await getUserStore();
  const caps = new Set(access.capabilities);
  return { ...access, user, db, today: todayISO(), can: (c) => caps.has(c) };
});

/** For pages: redirect to login/onboarding when there is no usable context. */
export async function requirePageContext(capability: Capability = "view"): Promise<BusinessContext> {
  const user = await getSessionUser();
  if (!user) redirect("/login?expired=1");
  const ctx = await getBusinessContext();
  if (!ctx) {
    // Staff without clients go to operations; CA firm members without clients to the CA portal.
    if (await getStaff()) redirect("/operations");
    const db = await getUserStore();
    const firms = await db.count("ca_firm_members", [
      ["user_id", "eq", user.id],
      ["status", "eq", "active"],
    ]);
    redirect(firms ? "/ca-portal" : "/onboarding");
  }
  // Explained on arrival by the layout's DeniedNotice (a thrown error would show a blank error page).
  if (!ctx.can(capability)) redirect(`/dashboard?denied=${capability}`);
  return ctx;
}

/** For server actions and route handlers: throw instead of redirecting. */
export async function requireActionContext(capability: Capability): Promise<BusinessContext> {
  const ctx = await getBusinessContext();
  if (!ctx) throw new PermissionError("Your session has expired. Please sign in again.");
  if (!ctx.can(capability)) {
    throw new PermissionError(`Your role (${ctx.role.replace("staff_", "FinanceOS ").replace("_", " ")}) cannot perform this action.`);
  }
  return ctx;
}

/** Context for a specific business (e.g. a CA acting from the multi-client portal). */
export async function requireContextFor(businessId: string, capability: Capability): Promise<BusinessContext> {
  const user = await getSessionUser();
  if (!user) throw new PermissionError("Your session has expired. Please sign in again.");
  const access = (await listAccessibleBusinesses()).find((a) => a.business.id === businessId);
  if (!access) throw new PermissionError("You do not have access to this business.");
  const caps = new Set(access.capabilities);
  if (!caps.has(capability)) throw new PermissionError("Your access level does not allow this action.");
  return { ...access, user, db: await getUserStore(), today: todayISO(), can: (c) => caps.has(c) };
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect("/login?expired=1");
  return user;
}
