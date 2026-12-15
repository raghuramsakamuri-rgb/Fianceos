/**
 * Row types for every FinanceOS table. These mirror supabase/migrations/*.sql exactly.
 * Money columns are numeric(18,2) in Postgres and plain numbers (rupees) here;
 * all arithmetic goes through src/lib/money.ts (integer paise) to stay deterministic.
 * Dates are ISO "YYYY-MM-DD" strings, timestamps are ISO-8601 strings.
 */

export type UUID = string;
export type ISODate = string;
export type ISODateTime = string;

interface Timestamps {
  created_at: ISODateTime;
  updated_at: ISODateTime;
}

export type BusinessRole = "owner" | "admin" | "accountant" | "reviewer" | "viewer";
export type FirmRole = "firm_admin" | "accountant" | "reviewer";
export type AccessLevel = "full" | "review" | "read";

export interface UserRow extends Timestamps {
  id: UUID;
  email: string;
  full_name: string | null;
}

/** Local mode only — never created in Supabase (Supabase Auth owns credentials). */
export interface LocalCredentialRow extends Timestamps {
  id: UUID;
  user_id: UUID;
  email: string;
  password_hash: string;
  reset_token_hash: string | null;
  reset_token_expires_at: ISODateTime | null;
}

export interface BusinessRow extends Timestamps {
  id: UUID;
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
  is_demo: boolean;
  created_by: UUID;
  /** Managed-service profile (0005). */
  legal_name?: string | null;
  industry?: string | null;
  existing_software?: string | null;
}

export interface BusinessMemberRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  user_id: UUID | null;
  invited_email: string | null;
  role: BusinessRole;
  status: "active" | "invited";
}

export interface CaFirmRow extends Timestamps {
  id: UUID;
  name: string;
  firm_code: string;
  registration_number: string | null;
  email: string;
  phone: string | null;
  created_by: UUID;
  /** A FinanceOS partner firm (set by a FinanceOS admin). Partner reviewers may approve tax rules. */
  is_partner?: boolean;
}

export interface CaFirmMemberRow extends Timestamps {
  id: UUID;
  ca_firm_id: UUID;
  user_id: UUID | null;
  invited_email: string | null;
  role: FirmRole;
  status: "active" | "invited";
}

export interface CaClientAccessRow extends Timestamps {
  id: UUID;
  ca_firm_id: UUID;
  business_id: UUID;
  access_level: AccessLevel;
  status: "requested" | "active" | "revoked" | "declined";
  requested_by: UUID | null;
  granted_by: UUID | null;
  granted_at: ISODateTime | null;
}

export interface PartyRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  name: string;
  gstin: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  state: string | null;
  default_account_id: UUID | null;
}
export type VendorRow = PartyRow;
export type CustomerRow = PartyRow;

export type AccountType = "asset" | "liability" | "equity" | "revenue" | "expense";
export type AccountSubtype =
  | "cash"
  | "bank"
  | "receivable"
  | "payable"
  | "tax_input"
  | "tax_output"
  | "tax_payable"
  | "current_asset"
  | "inventory"
  | "fixed_asset"
  | "current_liability"
  | "long_term_liability"
  | "equity"
  | "retained_earnings"
  | "drawings"
  | "operating_revenue"
  | "other_income"
  | "cogs"
  | "operating_expense"
  | "other_expense";

export type ExpenseCategory =
  | "revenue"
  | "cogs"
  | "marketing"
  | "salaries"
  | "rent"
  | "software"
  | "travel"
  | "office"
  | "taxes"
  | "other";

export interface AccountRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  category: ExpenseCategory | null;
  description: string | null;
  is_system: boolean;
  is_active: boolean;
}

export type DocType =
  | "purchase_invoice"
  | "sales_invoice"
  | "receipt"
  | "credit_note"
  | "debit_note"
  | "bank_statement"
  | "other";

export type DocStatus =
  | "uploaded"
  | "processing"
  | "needs_review"
  | "approved"
  | "rejected"
  | "failed";

export interface DocumentRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  uploaded_by: UUID;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  storage_path: string;
  sha256: string;
  doc_type: DocType;
  status: DocStatus;
  extraction_method: "openai" | "heuristic" | "parser" | "manual" | null;
  overall_confidence: number | null;
  error_message: string | null;
  compliance_task_id: UUID | null;
  document_request_id: UUID | null;
  is_synthetic: boolean;
}

export interface ExtractedDocumentDataRow extends Timestamps {
  id: UUID;
  document_id: UUID;
  business_id: UUID;
  version: number;
  agent: string;
  model: string | null;
  data: Record<string, unknown>;
  warnings: string[];
  raw_text_excerpt: string | null;
  is_current: boolean;
  reviewed_by: UUID | null;
  reviewed_at: ISODateTime | null;
}

export interface InvoiceLineItem {
  description: string;
  hsn_sac: string | null;
  quantity: number | null;
  rate: number | null;
  amount: number | null;
  tax_rate: number | null;
}

export type InvoiceDirection = "sales" | "purchase";
export type InvoiceStatus = "unpaid" | "partially_paid" | "paid" | "cancelled";

export interface InvoiceRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  direction: InvoiceDirection;
  kind: "invoice" | "credit_note" | "debit_note";
  document_id: UUID | null;
  vendor_id: UUID | null;
  customer_id: UUID | null;
  counterparty_name: string;
  counterparty_gstin: string | null;
  invoice_number: string;
  invoice_date: ISODate;
  due_date: ISODate | null;
  place_of_supply: string | null;
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  total_tax: number;
  total: number;
  amount_paid: number;
  status: InvoiceStatus;
  line_items: InvoiceLineItem[];
  journal_entry_id: UUID | null;
  notes: string | null;
  is_synthetic: boolean;
}

export interface PaymentRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  invoice_id: UUID;
  payment_date: ISODate;
  amount: number;
  method: string | null;
  reference: string | null;
  bank_transaction_id: UUID | null;
  journal_entry_id: UUID | null;
  created_by: UUID;
}

export type EntryStatus = "draft" | "pending_approval" | "posted" | "rejected";
export type EntrySource = "manual" | "document" | "bank" | "payment" | "opening" | "reclassification" | "reversal";

export interface JournalEntryRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  entry_number: number;
  entry_date: ISODate;
  description: string;
  status: EntryStatus;
  source_type: EntrySource;
  source_document_id: UUID | null;
  source_bank_transaction_id: UUID | null;
  reversal_of_entry_id: UUID | null;
  reversed_by_entry_id: UUID | null;
  ai_suggested: boolean;
  ai_confidence: number | null;
  ai_rationale: string | null;
  created_by: UUID;
  approved_by: UUID | null;
  posted_at: ISODateTime | null;
  rejected_reason: string | null;
  is_synthetic: boolean;
}

export interface JournalLineRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  journal_entry_id: UUID;
  account_id: UUID;
  debit: number;
  credit: number;
  description: string | null;
  vendor_id: UUID | null;
  customer_id: UUID | null;
  line_order: number;
}

export interface BankAccountRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  name: string;
  bank_name: string | null;
  account_number_masked: string | null;
  ifsc: string | null;
  ledger_account_id: UUID;
  opening_balance: number;
  opening_balance_date: ISODate | null;
  currency: string;
}

export interface BankTransactionRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  bank_account_id: UUID;
  document_id: UUID | null;
  import_batch_id: UUID | null;
  txn_date: ISODate;
  description: string;
  reference: string | null;
  debit: number;
  credit: number;
  balance: number | null;
  status: "unmatched" | "matched" | "excluded";
  dedupe_hash: string;
  possible_duplicate_of: UUID | null;
  is_synthetic: boolean;
}

export interface ReconciliationMatchRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  bank_transaction_id: UUID;
  journal_entry_id: UUID;
  match_type: "rule" | "ai_suggested" | "manual" | "created";
  score: number;
  status: "suggested" | "confirmed" | "rejected";
  reasons: string[];
  created_by: UUID | null;
  confirmed_by: UUID | null;
  confirmed_at: ISODateTime | null;
}

export type ComplianceCategory = "gst" | "tds" | "advance_tax" | "income_tax" | "roc" | "other";
export type ComplianceStatus = "pending" | "in_progress" | "completed" | "not_applicable";

export interface ComplianceTaskRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  title: string;
  description: string | null;
  category: ComplianceCategory;
  form_name: string | null;
  period_label: string | null;
  due_date: ISODate;
  source: "statutory_rule" | "manual";
  rule_id: string | null;
  status: ComplianceStatus;
  assigned_ca_firm_id: UUID | null;
  assigned_user_id: UUID | null;
  reminder_days_before: number;
  completed_at: ISODateTime | null;
  completed_by: UUID | null;
  created_by: UUID;
  is_synthetic: boolean;
}

export type RequestType = "document" | "information" | "approval";
export type RequesterRole = "ca" | "operator" | "admin";

/** A request to the client — from the CA firm or the FinanceOS team — that needs a response. */
export interface DocumentRequestRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  ca_firm_id: UUID | null;
  requested_by: UUID;
  title: string;
  description: string | null;
  due_date: ISODate | null;
  status: "open" | "responded" | "fulfilled" | "cancelled";
  fulfilled_document_id: UUID | null;
  request_type?: RequestType;
  requester_role?: RequesterRole;
  onboarding_item_id?: UUID | null;
  response_text?: string | null;
  responded_by?: UUID | null;
  responded_at?: ISODateTime | null;
  resolved_by?: UUID | null;
  resolved_at?: ISODateTime | null;
}

// ── Managed service (0005) ─────────────────────────────────────────────────────────────

export type StaffRole = "admin" | "operator";

/** FinanceOS employees. scope 'demo' staff can only reach demo businesses. */
export interface PlatformStaffRow extends Timestamps {
  id: UUID;
  user_id: UUID | null;
  invited_email: string | null;
  full_name: string | null;
  role: StaffRole;
  status: "active" | "invited" | "disabled";
  scope: "all" | "demo";
  created_by: UUID | null;
}

export interface ServicePlanRow extends Timestamps {
  id: UUID;
  code: string;
  name: string;
  description: string | null;
  inclusions: string[];
  exclusions: string[];
  monthly_fee: number | null;
  close_requires_ca_review: boolean;
  is_active: boolean;
}

export type EngagementStatus = "onboarding" | "active" | "paused" | "ended";

export interface ServiceEngagementRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  plan_id: UUID | null;
  status: EngagementStatus;
  start_date: ISODate;
  inclusions: string[];
  exclusions: string[];
  client_responsibilities: string[];
  financeos_responsibilities: string[];
  ca_responsibilities: string[];
  assigned_operator_id: UUID | null;
  assigned_ca_firm_id: UUID | null;
  close_requires_ca_review: boolean;
  notes: string | null;
  created_by: UUID;
}

export type OnboardingStatus = "not_requested" | "requested" | "received" | "under_review" | "accepted";

export interface OnboardingItemRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  key: string;
  title: string;
  description: string | null;
  sort_order: number;
  applicable: boolean;
  status: OnboardingStatus;
  document_id: UUID | null;
  notes: string | null;
  updated_by: UUID | null;
}

export type AuthorRole = "client" | "operator" | "admin" | "ca";

export interface MessageRow {
  id: UUID;
  business_id: UUID;
  author_id: UUID;
  author_role: AuthorRole;
  body: string;
  created_at: ISODateTime;
}

export type CloseStatus = "open" | "in_review" | "changes_requested" | "closed";

export interface MonthlyCloseRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  period: string; // YYYY-MM
  status: CloseStatus;
  assigned_to: UUID | null;
  requires_ca_review: boolean;
  submitted_by: UUID | null;
  submitted_at: ISODateTime | null;
  review_id: UUID | null;
  closed_by: UUID | null;
  closed_at: ISODateTime | null;
  reopened_reason: string | null;
  /** Figures at the moment the close was submitted for review (trial-balance fingerprint). */
  snapshot: Record<string, unknown> | null;
  is_synthetic: boolean;
}

export interface CloseTaskRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  close_id: UUID;
  step: number;
  key: string;
  title: string;
  mandatory: boolean;
  check_type: "auto" | "manual" | "workflow";
  status: "pending" | "done" | "not_applicable";
  completed_by: UUID | null;
  completed_at: ISODateTime | null;
  note: string | null;
}

export type ReviewSubject = "monthly_close" | "tax_estimate";
export type ReviewStatus = "pending" | "approved" | "rejected" | "changes_requested" | "withdrawn";

export interface ReviewRequestRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  ca_firm_id: UUID | null;
  subject_type: ReviewSubject;
  subject_id: UUID;
  title: string;
  period_label: string | null;
  status: ReviewStatus;
  requested_by: UUID;
  decided_by: UUID | null;
  decided_at: ISODateTime | null;
  decision_comment: string | null;
  snapshot: Record<string, unknown> | null;
}

export interface ReviewCommentRow {
  id: UUID;
  business_id: UUID;
  review_id: UUID;
  author_id: UUID;
  author_role: AuthorRole;
  anchor: string | null;
  body: string;
  created_at: ISODateTime;
}

export type TaxEntityCategory = "domestic_company" | "firm_llp" | "individual_huf";
export type TaxRuleStatus = "draft" | "pending_review" | "approved" | "retired";

export interface TaxRuleVersionRow extends Timestamps {
  id: UUID;
  rule_key: string;
  version: number;
  label: string;
  tax_year: string; // e.g. "2026-27"
  effective_from: ISODate;
  effective_to: ISODate;
  entity_category: TaxEntityCategory;
  regime: string;
  config: Record<string, unknown>;
  source_references: string[];
  last_verified_on: ISODate | null;
  status: TaxRuleStatus;
  created_by: UUID | null;
  submitted_by: UUID | null;
  approved_by: UUID | null;
  approved_at: ISODateTime | null;
  approver_firm_id: UUID | null;
  approver_membership_no: string | null;
  approval_note: string | null;
  /** Demo rule sets are visible to, and usable by, one demo business only. */
  scope_business_id: UUID | null;
}

export type TaxEstimateStatus = "draft" | "in_review" | "approved" | "changes_requested" | "rejected" | "superseded";

export interface TaxEstimateRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  tax_year: string;
  revision: number;
  status: TaxEstimateStatus;
  entity_category: TaxEntityCategory;
  regime: string | null;
  inputs: Record<string, unknown>;
  rule_version_id: UUID | null;
  result: Record<string, unknown> | null;
  engine_version: string | null;
  computed_at: ISODateTime | null;
  prepared_by: UUID;
  review_id: UUID | null;
  approved_by: UUID | null;
  approved_at: ISODateTime | null;
  is_synthetic: boolean;
}

export type TaxPaymentType = "advance_tax" | "self_assessment" | "tds_deposit" | "other";

export interface TaxPaymentRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  tax_year: string;
  tax_type: TaxPaymentType;
  payment_date: ISODate;
  amount: number;
  challan_reference: string | null;
  document_id: UUID | null;
  notes: string | null;
  recorded_by: UUID;
  verified_by: UUID | null;
  verified_at: ISODateTime | null;
  is_synthetic: boolean;
}

export interface TdsCreditRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  tax_year: string;
  kind: "tds" | "tcs";
  deductor_name: string;
  deductor_tan: string | null;
  section: string | null;
  quarter: string | null;
  gross_amount: number;
  tax_amount: number;
  source: "form_26as" | "ais" | "certificate" | "client_provided";
  status: "unverified" | "verified" | "mismatch";
  document_id: UUID | null;
  recorded_by: UUID;
  verified_by: UUID | null;
  is_synthetic: boolean;
}

export interface IntegrationImportRow extends Timestamps {
  id: UUID;
  business_id: UUID;
  source: "tally" | "zoho_books";
  kind: string;
  file_name: string;
  status: "validated" | "failed" | "applied";
  row_count: number;
  error_count: number;
  errors: string[];
  preview: Record<string, unknown>[];
  created_by: UUID;
  applied_at: ISODateTime | null;
}

export interface AuditLogRow {
  id: UUID;
  business_id: UUID | null;
  actor_id: UUID | null;
  actor_type: "user" | "agent" | "system";
  action: string;
  entity_type: string;
  entity_id: UUID | null;
  summary: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  created_at: ISODateTime;
}

export interface NotificationRow {
  id: UUID;
  user_id: UUID;
  business_id: UUID | null;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  dedupe_key: string | null;
  read_at: ISODateTime | null;
  created_at: ISODateTime;
}

export interface AgentRunRow {
  id: UUID;
  business_id: UUID;
  agent: "document" | "accounting" | "reconciliation" | "analyst" | "compliance" | "tax" | "operations";
  status: "succeeded" | "failed" | "fallback";
  model: string | null;
  input_summary: string;
  output: Record<string, unknown> | null;
  confidence: number | null;
  error: string | null;
  duration_ms: number;
  created_by: UUID | null;
  created_at: ISODateTime;
}

export interface Tables {
  users: UserRow;
  local_credentials: LocalCredentialRow;
  businesses: BusinessRow;
  business_members: BusinessMemberRow;
  ca_firms: CaFirmRow;
  ca_firm_members: CaFirmMemberRow;
  ca_client_access: CaClientAccessRow;
  vendors: VendorRow;
  customers: CustomerRow;
  chart_of_accounts: AccountRow;
  documents: DocumentRow;
  extracted_document_data: ExtractedDocumentDataRow;
  invoices: InvoiceRow;
  payments: PaymentRow;
  journal_entries: JournalEntryRow;
  journal_entry_lines: JournalLineRow;
  bank_accounts: BankAccountRow;
  bank_transactions: BankTransactionRow;
  reconciliation_matches: ReconciliationMatchRow;
  compliance_tasks: ComplianceTaskRow;
  document_requests: DocumentRequestRow;
  audit_logs: AuditLogRow;
  notifications: NotificationRow;
  agent_runs: AgentRunRow;
  platform_staff: PlatformStaffRow;
  service_plans: ServicePlanRow;
  service_engagements: ServiceEngagementRow;
  onboarding_items: OnboardingItemRow;
  messages: MessageRow;
  monthly_closes: MonthlyCloseRow;
  close_tasks: CloseTaskRow;
  review_requests: ReviewRequestRow;
  review_comments: ReviewCommentRow;
  tax_rule_versions: TaxRuleVersionRow;
  tax_estimates: TaxEstimateRow;
  tax_payments: TaxPaymentRow;
  tds_credits: TdsCreditRow;
  integration_imports: IntegrationImportRow;
}

export type TableName = keyof Tables;
export type Row<T extends TableName> = Tables[T];

/** Tables that carry created_at/updated_at; the stores fill these automatically. */
export const TABLES_WITH_UPDATED_AT: ReadonlySet<TableName> = new Set<TableName>([
  "users",
  "local_credentials",
  "businesses",
  "business_members",
  "ca_firms",
  "ca_firm_members",
  "ca_client_access",
  "vendors",
  "customers",
  "chart_of_accounts",
  "documents",
  "extracted_document_data",
  "invoices",
  "payments",
  "journal_entries",
  "journal_entry_lines",
  "bank_accounts",
  "bank_transactions",
  "reconciliation_matches",
  "compliance_tasks",
  "document_requests",
  "platform_staff",
  "service_plans",
  "service_engagements",
  "onboarding_items",
  "monthly_closes",
  "close_tasks",
  "review_requests",
  "tax_rule_versions",
  "tax_estimates",
  "tax_payments",
  "tds_credits",
  "integration_imports",
]);
