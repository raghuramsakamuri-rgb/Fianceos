import type { AccessLevel, BusinessRole, FirmRole, StaffRole } from "@/lib/db/schema";

/**
 * Capability model (enforced server-side in every action, and again by Postgres RLS):
 *  view     read the business's financial data
 *  upload   upload documents and bank statements
 *  edit     create drafts, correct extractions, categorise, manage parties & compliance tasks
 *  approve  approve documents, post/reject journal entries, confirm reconciliation matches
 *  manage   business settings, team members and CA firm access
 */
export type Capability = "view" | "upload" | "edit" | "approve" | "manage";

export const ROLE_CAPABILITIES: Record<BusinessRole, Capability[]> = {
  owner: ["view", "upload", "edit", "approve", "manage"],
  admin: ["view", "upload", "edit", "approve", "manage"],
  accountant: ["view", "upload", "edit", "approve"],
  reviewer: ["view", "approve"],
  viewer: ["view"],
};

/**
 * FinanceOS staff on a client they may access. Operators run the books (prepare, review and
 * approve entries) but cannot change the client's settings, team or CA access; admins can.
 */
export const STAFF_CAPABILITIES: Record<StaffRole, Capability[]> = {
  admin: ["view", "upload", "edit", "approve", "manage"],
  operator: ["view", "upload", "edit", "approve"],
};

const FIRM_ROLE_CAPABILITIES: Record<FirmRole, Capability[]> = {
  firm_admin: ["view", "upload", "edit", "approve"],
  accountant: ["view", "upload", "edit", "approve"],
  reviewer: ["view", "approve"],
};

const ACCESS_LEVEL_CAPABILITIES: Record<AccessLevel, Capability[]> = {
  full: ["view", "upload", "edit", "approve"],
  review: ["view", "approve"],
  read: ["view"],
};

/** A CA firm member's effective capabilities = firm role ∩ access level granted by the business. */
export function caCapabilities(firmRole: FirmRole, level: AccessLevel): Capability[] {
  const allowed = new Set(ACCESS_LEVEL_CAPABILITIES[level]);
  return FIRM_ROLE_CAPABILITIES[firmRole].filter((c) => allowed.has(c));
}

export const ROLE_LABELS: Record<BusinessRole | FirmRole | "staff_admin" | "staff_operator", string> = {
  staff_admin: "FinanceOS admin",
  staff_operator: "FinanceOS operator",
  owner: "Business Owner",
  admin: "Admin",
  accountant: "Accountant",
  reviewer: "Reviewer",
  viewer: "Viewer",
  firm_admin: "Firm Admin",
};

export const ACCESS_LEVEL_LABELS: Record<AccessLevel, string> = {
  full: "Full bookkeeping",
  review: "Review & approve",
  read: "Read only",
};
