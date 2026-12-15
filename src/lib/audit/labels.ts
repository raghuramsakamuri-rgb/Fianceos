/** Plain-English labels for audit-log event codes ("journal_entry.posted" -> "Journal entry posted"). */

export const AUDIT_CATEGORIES = ["Accounting", "Documents", "Bank & reconciliation", "Tax", "Compliance", "Monthly close", "Requests & reviews", "Team & access", "Service", "Settings"] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

const SUBJECTS: Record<string, [string, AuditCategory]> = {
  journal_entry: ["Journal entry", "Accounting"],
  journal_line: ["Journal line", "Accounting"],
  account: ["Account", "Accounting"],
  invoice: ["Invoice", "Accounting"],
  payment: ["Payment", "Accounting"],
  document: ["Document", "Documents"],
  import: ["Import", "Documents"],
  bank_account: ["Bank account", "Bank & reconciliation"],
  bank_statement: ["Bank statement", "Bank & reconciliation"],
  reconciliation: ["Reconciliation", "Bank & reconciliation"],
  tax_estimate: ["Advance-tax estimate", "Tax"],
  tax_payment: ["Tax payment", "Tax"],
  tax_rule: ["Tax rule", "Tax"],
  tds_credit: ["TDS credit", "Tax"],
  compliance: ["Compliance task", "Compliance"],
  close: ["Monthly close", "Monthly close"],
  request: ["Request", "Requests & reviews"],
  review: ["CA review", "Requests & reviews"],
  member: ["Team member", "Team & access"],
  ca_access: ["CA access", "Team & access"],
  staff: ["FinanceOS staff member", "Team & access"],
  engagement: ["Service engagement", "Service"],
  onboarding: ["Onboarding checklist", "Service"],
  client: ["Client", "Service"],
  business: ["Business", "Settings"],
};

const VERBS: Record<string, string> = {
  matching_run: "matching run",
  match_confirmed: "match confirmed",
  match_undone: "match undone",
  manual_match: "matched manually",
  entry_created: "transaction created",
  extraction_edited: "fields corrected",
  ca_assigned: "CA firm assigned",
  ca_unassigned: "CA firm removed",
  recategorised: "re-categorised",
  status: "status changed",
};

export function auditLabel(action: string): { label: string; category: AuditCategory | "Other" } {
  const [subject, verb = ""] = action.split(".");
  const s = SUBJECTS[subject];
  const v = VERBS[verb] ?? verb.replace(/_/g, " ");
  const noun = s?.[0] ?? subject.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return { label: v ? `${noun} ${v}` : noun, category: s?.[1] ?? "Other" };
}

/** Where an event's record can be opened (business-scoped views only). */
export function auditHref(entityType: string, entityId: string | null): string | null {
  if (!entityId) return null;
  switch (entityType) {
    case "journal_entry":
      return `/accounting/entries/${entityId}`;
    case "document":
      return `/documents/${entityId}`;
    case "review_request":
      return `/reviews/${entityId}`;
    case "monthly_close":
      return "/close";
    case "compliance_task":
      return "/compliance";
    default:
      return null;
  }
}
