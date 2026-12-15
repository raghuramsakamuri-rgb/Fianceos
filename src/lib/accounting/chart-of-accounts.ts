import type { AccountSubtype, AccountType, ExpenseCategory } from "@/lib/db/schema";

export interface AccountTemplate {
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  category: ExpenseCategory | null;
  description?: string;
}

/**
 * Default chart of accounts for an Indian SME (GST-registered, accrual basis).
 * Codes follow a conventional 4-digit layout: 1xxx assets, 2xxx liabilities,
 * 3xxx equity, 4xxx revenue, 5xxx cost of goods sold, 6xxx operating expenses.
 * System accounts (is_system) are referenced by the posting rules and can't be deleted.
 */
export const DEFAULT_CHART_OF_ACCOUNTS: AccountTemplate[] = [
  { code: "1000", name: "Cash in Hand", type: "asset", subtype: "cash", category: null },
  { code: "1010", name: "Bank - Current Account", type: "asset", subtype: "bank", category: null },
  { code: "1100", name: "Accounts Receivable", type: "asset", subtype: "receivable", category: null },
  { code: "1200", name: "GST Input Credit - CGST", type: "asset", subtype: "tax_input", category: null },
  { code: "1201", name: "GST Input Credit - SGST", type: "asset", subtype: "tax_input", category: null },
  { code: "1202", name: "GST Input Credit - IGST", type: "asset", subtype: "tax_input", category: null },
  { code: "1300", name: "TDS Receivable", type: "asset", subtype: "current_asset", category: null },
  { code: "1400", name: "Prepaid Expenses & Advances", type: "asset", subtype: "current_asset", category: null },
  { code: "1500", name: "Inventory", type: "asset", subtype: "inventory", category: null },
  { code: "1600", name: "Office Equipment", type: "asset", subtype: "fixed_asset", category: null },
  { code: "1610", name: "Computers & IT Equipment", type: "asset", subtype: "fixed_asset", category: null },

  { code: "2000", name: "Accounts Payable", type: "liability", subtype: "payable", category: null },
  { code: "2100", name: "GST Output - CGST", type: "liability", subtype: "tax_output", category: null },
  { code: "2101", name: "GST Output - SGST", type: "liability", subtype: "tax_output", category: null },
  { code: "2102", name: "GST Output - IGST", type: "liability", subtype: "tax_output", category: null },
  { code: "2200", name: "TDS Payable", type: "liability", subtype: "tax_payable", category: null },
  { code: "2300", name: "Salaries Payable", type: "liability", subtype: "current_liability", category: null },
  { code: "2400", name: "Accrued Expenses", type: "liability", subtype: "current_liability", category: null },
  { code: "2500", name: "Term Loans", type: "liability", subtype: "long_term_liability", category: null },

  { code: "3000", name: "Share Capital", type: "equity", subtype: "equity", category: null },
  { code: "3100", name: "Retained Earnings", type: "equity", subtype: "retained_earnings", category: null },
  { code: "3200", name: "Owner Drawings", type: "equity", subtype: "drawings", category: null },

  { code: "4000", name: "Sales Revenue", type: "revenue", subtype: "operating_revenue", category: "revenue" },
  { code: "4100", name: "Service Revenue", type: "revenue", subtype: "operating_revenue", category: "revenue" },
  { code: "4900", name: "Other Income", type: "revenue", subtype: "other_income", category: "revenue" },

  { code: "5000", name: "Cost of Goods Sold", type: "expense", subtype: "cogs", category: "cogs" },
  { code: "6000", name: "Marketing & Advertising", type: "expense", subtype: "operating_expense", category: "marketing" },
  { code: "6100", name: "Salaries & Wages", type: "expense", subtype: "operating_expense", category: "salaries" },
  { code: "6200", name: "Rent", type: "expense", subtype: "operating_expense", category: "rent" },
  { code: "6300", name: "Software & Subscriptions", type: "expense", subtype: "operating_expense", category: "software" },
  { code: "6400", name: "Travel & Conveyance", type: "expense", subtype: "operating_expense", category: "travel" },
  { code: "6500", name: "Office Expenses", type: "expense", subtype: "operating_expense", category: "office" },
  { code: "6600", name: "Taxes & Duties", type: "expense", subtype: "operating_expense", category: "taxes" },
  { code: "6700", name: "Professional Fees", type: "expense", subtype: "operating_expense", category: "other" },
  { code: "6800", name: "Bank Charges", type: "expense", subtype: "operating_expense", category: "other" },
  { code: "6900", name: "Other Expenses", type: "expense", subtype: "other_expense", category: "other" },
];

/** Codes the posting rules rely on. */
export const SYSTEM_CODES = {
  cash: "1000",
  bank: "1010",
  receivable: "1100",
  gstInputCgst: "1200",
  gstInputSgst: "1201",
  gstInputIgst: "1202",
  payable: "2000",
  gstOutputCgst: "2100",
  gstOutputSgst: "2101",
  gstOutputIgst: "2102",
  capital: "3000",
  retainedEarnings: "3100",
  salesRevenue: "4000",
  serviceRevenue: "4100",
  otherIncome: "4900",
  otherExpenses: "6900",
  bankCharges: "6800",
} as const;

export const SYSTEM_CODE_SET = new Set<string>(Object.values(SYSTEM_CODES));

export const CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  revenue: "Revenue",
  cogs: "Cost of goods sold",
  marketing: "Marketing",
  salaries: "Salaries",
  rent: "Rent",
  software: "Software",
  travel: "Travel",
  office: "Office expenses",
  taxes: "Taxes",
  other: "Other expenses",
};

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  asset: "Assets",
  liability: "Liabilities",
  equity: "Equity",
  revenue: "Revenue",
  expense: "Expenses",
};

/** Default expense account code for each category (used by categorisation). */
export const CATEGORY_DEFAULT_CODE: Record<ExpenseCategory, string> = {
  revenue: "4000",
  cogs: "5000",
  marketing: "6000",
  salaries: "6100",
  rent: "6200",
  software: "6300",
  travel: "6400",
  office: "6500",
  taxes: "6600",
  other: "6900",
};
