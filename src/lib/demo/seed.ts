import "server-only";
import { randomUUID } from "node:crypto";
import type { BusinessContext } from "@/lib/auth/context";
import type { SessionUser } from "@/lib/auth/session";
import type { BusinessRow, PartyRow } from "@/lib/db/schema";
import type { Store } from "@/lib/db/store";
import { ROLE_CAPABILITIES } from "@/lib/auth/permissions";
import { addDays, lastDayOfMonth, makeDate, parseISODate, type ISODate } from "@/lib/dates";
import { fromPaise, toPaise } from "@/lib/money";
import { makeGstin, GST_STATES } from "@/lib/gst";
import { buildInvoicePosting } from "@/lib/accounting/posting-rules";
import { renderInvoicePdf } from "@/lib/pdf-writer";
import { extractInvoiceHeuristically } from "@/lib/parsing/invoice-heuristics";
import { validateExtraction } from "@/lib/agents/validate-extraction";
import { sha256Hex } from "@/lib/auth/password";
import { saveFile, storagePathFor } from "@/lib/storage";
import { bankTxnFingerprint } from "@/lib/reconciliation/engine";
import { COMPLIANCE_RULES, STATUTORY_DISCLAIMER } from "@/config/compliance-rules";
import { createBusiness } from "@/lib/services/businesses";
import { createJournalEntry, listAccounts } from "@/lib/services/accounting";
import { recordPayment } from "@/lib/services/invoices";
import { expandRules } from "@/lib/services/compliance";

/**
 * SYNTHETIC demo data for "Acme Commerce Pvt. Ltd." — a fictional Bengaluru homeware
 * brand. All names, GSTINs and documents are invented (GSTINs are checksum-valid but
 * fabricated); nothing here is real customer data. Dates are generated relative to the
 * seeding date so the dashboard always shows the last three months.
 */
export const DEMO_BUSINESS_NAME = "Acme Commerce Pvt. Ltd.";
export const DEMO_FIRM_NAME = "Sharma & Associates (Demo CA firm)";

const ACME_GSTIN = makeGstin("29", "AACCA1234F");

const VENDORS = [
  { key: "northwind", name: "Northwind Packaging Pvt Ltd", state: "29", pan: "AABCN5521K", account: "5000" },
  { key: "brightline", name: "Brightline Digital Media LLP", state: "27", pan: "AAKFB4821Q", account: "6000" },
  { key: "cloudnest", name: "CloudNest Technologies Pvt Ltd", state: "29", pan: "AAECC7310M", account: "6300" },
  { key: "workspaces", name: "Indiranagar Workspaces Pvt Ltd", state: "29", pan: "AADCI6602P", account: "6200" },
  { key: "swift", name: "Swift Logistics Pvt Ltd", state: "33", pan: "AAGCS3391R", account: "5000" },
] as const;

const CUSTOMERS = [
  { key: "urbannest", name: "Urban Nest Retail Pvt Ltd", state: "29", pan: "AABCU1001A" },
  { key: "kaveri", name: "Kaveri Home Stores", state: "29", pan: "AAFFK2002B" },
  { key: "lotus", name: "Lotus Lifestyle Pvt Ltd", state: "27", pan: "AACCL3003C" },
  { key: "coastal", name: "Coastal Living Traders", state: "32", pan: "AAFFC4004D" },
  { key: "greenleaf", name: "Greenleaf Interiors LLP", state: "33", pan: "AAKFG5005E" },
  { key: "metromart", name: "Metro Mart Hypermarkets Pvt Ltd", state: "07", pan: "AAECM6006F" },
  { key: "saffron", name: "Saffron Decor Co", state: "24", pan: "AAFFS7007G" },
  { key: "haven", name: "Haven & Co Retail", state: "36", pan: "AAFFH8008H" },
] as const;

type VendorKey = (typeof VENDORS)[number]["key"];
type CustomerKey = (typeof CUSTOMERS)[number]["key"];

function fullCtx(db: Store, user: SessionUser, business: BusinessRow, today: ISODate): BusinessContext {
  return {
    user,
    db,
    business,
    role: "owner",
    via: "member",
    caFirm: null,
    capabilities: ROLE_CAPABILITIES.owner,
    today,
    can: () => true,
  };
}

/** Month references: R = current month if we are past the 12th, else the previous month. */
function monthRefs(today: ISODate) {
  const { y, m, d } = parseISODate(today);
  const ref = d >= 12 ? { y, m } : { y: m === 1 ? y - 1 : y, m: m === 1 ? 12 : m - 1 };
  const shift = (k: number) => {
    const idx = ref.y * 12 + (ref.m - 1) - k;
    return { y: Math.floor(idx / 12), m: (idx % 12) + 1 };
  };
  const at = (k: number, day: number): ISODate => {
    const mm = shift(k);
    const date = makeDate(mm.y, mm.m, Math.min(day, lastDayOfMonth(mm.y, mm.m)));
    return date > today ? today : date;
  };
  return { M2: (d: number) => at(2, d), M1: (d: number) => at(1, d), M0: (d: number) => at(0, d), endOf: (k: number) => at(k, 31) };
}

const ddmmyyyy = (iso: ISODate) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export async function seedDemoBusiness(db: Store, user: SessionUser, today: ISODate): Promise<BusinessRow> {
  const business = await createBusiness(
    db,
    user,
    {
      name: DEMO_BUSINESS_NAME,
      business_type: "Private Limited Company — D2C & wholesale homeware",
      gstin: ACME_GSTIN,
      pan: "AACCA1234F",
      business_email: `demo+${randomUUID().slice(0, 8)}@acme-commerce.example`,
      address: "SYNTHETIC ADDRESS — 4th Floor, 100 Feet Road, Indiranagar, Bengaluru 560038",
      state: "Karnataka",
      financial_year_start_month: 4,
      currency: "INR",
      accounting_basis: "accrual",
    },
    { isDemo: true },
  );
  const ctx = fullCtx(db, user, business, today);
  const accounts = await listAccounts(db, business.id);
  const acc = (code: string) => accounts.find((a) => a.code === code)!;
  const [bank] = await db.list("bank_accounts", { where: [["business_id", "eq", business.id]] });
  await db.update("bank_accounts", [["id", "eq", bank.id]], {
    name: "HDFC Current Account",
    bank_name: "HDFC Bank (synthetic)",
    account_number_masked: "XXXX4821",
    ifsc: "HDFC0000123",
  });
  const { M2, M1, M0, endOf } = monthRefs(today);

  // ---- parties ----
  const vendors = {} as Record<VendorKey, PartyRow>;
  for (const v of VENDORS) {
    const [row] = await db.insert("vendors", {
      business_id: business.id,
      name: v.name,
      gstin: makeGstin(v.state, v.pan),
      email: `accounts@${v.key}.example`,
      phone: null,
      address: `${GST_STATES[v.state]} (synthetic)`,
      state: GST_STATES[v.state],
      default_account_id: acc(v.account).id,
    });
    vendors[v.key] = row;
  }
  const customers = {} as Record<CustomerKey, PartyRow>;
  for (const c of CUSTOMERS) {
    const [row] = await db.insert("customers", {
      business_id: business.id,
      name: c.name,
      gstin: makeGstin(c.state, c.pan),
      email: `finance@${c.key}.example`,
      phone: null,
      address: `${GST_STATES[c.state]} (synthetic)`,
      state: GST_STATES[c.state],
      default_account_id: null,
    });
    customers[c.key] = row;
  }

  // ---- 1. capital introduction ----
  await createJournalEntry(ctx, {
    entryDate: M2(1),
    description: "Share capital infusion from founders",
    lines: [
      { account_id: bank.ledger_account_id, debit: 1500000, credit: 0, description: "Capital received" },
      { account_id: acc("3000").id, debit: 0, credit: 1500000, description: "Equity shares issued" },
    ],
    status: "posted",
    sourceType: "opening",
    isSynthetic: true,
  });

  // ---- invoices (9 sales + 6 purchase) ----
  const invoiceIds: Record<string, string> = {};
  async function invoice(
    key: string,
    dir: "sales" | "purchase",
    partyKey: string,
    number: string,
    date: ISODate,
    subtotal: number,
    mainCode: string,
    description: string,
  ) {
    const party = dir === "sales" ? customers[partyKey as CustomerKey] : vendors[partyKey as VendorKey];
    const intra = party.gstin!.slice(0, 2) === "29";
    const taxP = Math.round(toPaise(subtotal) * 0.18);
    const half = Math.round(taxP / 2);
    const cgst = intra ? fromPaise(half) : 0;
    const sgst = intra ? fromPaise(taxP - half) : 0;
    const igst = intra ? 0 : fromPaise(taxP);
    const total = fromPaise(toPaise(subtotal) + taxP);
    const label = `${dir === "sales" ? "Sales" : "Purchase"} invoice ${number} — ${party.name}`;
    const posting = buildInvoicePosting(
      { direction: dir, kind: "invoice", subtotal, cgst, sgst, igst, total, mainAccountId: acc(mainCode).id, vendorId: dir === "purchase" ? party.id : null, customerId: dir === "sales" ? party.id : null, label },
      accounts,
    );
    const entry = await createJournalEntry(ctx, { entryDate: date, description: label, lines: posting.lines, status: "posted", sourceType: "document", isSynthetic: true });
    const [inv] = await db.insert("invoices", {
      business_id: business.id,
      direction: dir,
      kind: "invoice",
      document_id: null,
      vendor_id: dir === "purchase" ? party.id : null,
      customer_id: dir === "sales" ? party.id : null,
      counterparty_name: party.name,
      counterparty_gstin: party.gstin,
      invoice_number: number,
      invoice_date: date,
      due_date: addDays(date, 30),
      place_of_supply: dir === "sales" ? party.state : "Karnataka",
      subtotal,
      cgst,
      sgst,
      igst,
      total_tax: fromPaise(taxP),
      total,
      amount_paid: 0,
      status: "unpaid",
      line_items: [{ description, hsn_sac: dir === "sales" ? "9403" : null, quantity: null, rate: null, amount: subtotal, tax_rate: 18 }],
      journal_entry_id: entry.id,
      notes: "Synthetic demo invoice",
      is_synthetic: true,
    });
    invoiceIds[key] = inv.id;
    return inv;
  }

  await invoice("S1", "sales", "urbannest", "ACME/S/0101", M2(5), 240000, "4000", "Ceramic dinnerware sets — wholesale");
  await invoice("S2", "sales", "lotus", "ACME/S/0102", M2(12), 185000, "4000", "Handwoven cushion covers");
  await invoice("S3", "sales", "kaveri", "ACME/S/0103", M2(20), 95000, "4000", "Brass table lamps");
  await invoice("S4", "sales", "metromart", "ACME/S/0104", M1(3), 310000, "4000", "Festive homeware range — bulk order");
  await invoice("S5", "sales", "greenleaf", "ACME/S/0105", M1(14), 120000, "4000", "Teak wall shelves");
  await invoice("S6", "sales", "coastal", "ACME/S/0106", M1(22), 78000, "4100", "Store styling & merchandising service");
  await invoice("S7", "sales", "urbannest", "ACME/S/0107", M0(2), 265000, "4000", "Ceramic dinnerware sets — repeat order");
  await invoice("S8", "sales", "saffron", "ACME/S/0108", M0(6), 142000, "4000", "Embroidered table linen");
  await invoice("S9", "sales", "haven", "ACME/S/0109", M0(9), 88000, "4000", "Scented candle gift boxes");
  await invoice("P1", "purchase", "northwind", "NW/2026/0412", M2(8), 110000, "5000", "Corrugated boxes & packaging");
  await invoice("P2", "purchase", "brightline", "BD/2026/1874", M2(15), 60000, "6000", "Performance marketing retainer");
  await invoice("P3", "purchase", "northwind", "NW/2026/0457", M1(6), 135000, "5000", "Packaging & raw materials");
  await invoice("P4", "purchase", "brightline", "BD/2026/2093", M1(18), 75000, "6000", "Festive campaign — social media ads");
  await invoice("P5", "purchase", "swift", "SL/TN/88213", M0(3), 42000, "5000", "Inbound freight — November consignments");
  await invoice("P6", "purchase", "cloudnest", "CN-INV-30551", M0(5), 28000, "6300", "Cloud hosting & storefront subscription");

  // ---- payments against invoices (each a posted entry) ----
  const pay = (key: string, date: ISODate, ref: string) =>
    db.getById("invoices", invoiceIds[key]).then((inv) =>
      recordPayment(ctx, { invoiceId: inv!.id, amount: Number(inv!.total), paymentDate: date, bankAccountId: bank.id, reference: ref }),
    );
  await pay("S1", M2(25), "UTR HDFCN52611208");
  await pay("P1", M2(28), "UTR HDFCR77320145");
  await pay("P2", M1(2), "UTR HDFCR77399012");
  const s2 = await pay("S2", M1(26), "UTR ICICN40088731");
  const s4 = await pay("S4", M1(27), "UTR SBINN61230977");
  const p3 = await pay("P3", M1(28), "UTR HDFCR78110364");
  const p6 = await pay("P6", M0(8), "UTR HDFCR78550219");
  const s7 = await pay("S7", M0(10), "UTR HDFCN53390475");

  // ---- recurring operating expenses paid from the bank ----
  const bankExpense = (date: ISODate, description: string, code: string, amount: number, vendorId: string | null = null) =>
    createJournalEntry(ctx, {
      entryDate: date,
      description,
      lines: [
        { account_id: acc(code).id, debit: amount, credit: 0, description, vendor_id: vendorId },
        { account_id: bank.ledger_account_id, debit: 0, credit: amount, description, vendor_id: vendorId },
      ],
      status: "posted",
      sourceType: "bank",
      isSynthetic: true,
    });
  await bankExpense(M2(1), "Office rent — Indiranagar Workspaces", "6200", 85000, vendors.workspaces.id);
  await bankExpense(M1(1), "Office rent — Indiranagar Workspaces", "6200", 85000, vendors.workspaces.id);
  const rentM0 = await bankExpense(M0(1), "Office rent — Indiranagar Workspaces", "6200", 85000, vendors.workspaces.id);
  await bankExpense(endOf(2), "Salaries — payroll for the month", "6100", 320000);
  const salaryM1 = await bankExpense(endOf(1), "Salaries — payroll for the month", "6100", 320000);
  await bankExpense(M1(19), "Founder travel — Mumbai buyer meetings (flights & hotel)", "6400", 18500);

  // ---- one AI-suggested entry awaiting approval ----
  await createJournalEntry(ctx, {
    entryDate: M0(11),
    description: "Google Workspace annual renewal (receipt) — suggested by Accounting Agent",
    lines: [
      { account_id: acc("6300").id, debit: 10169.49, credit: 0, description: "Software subscription" },
      { account_id: acc("1202").id, debit: 1830.51, credit: 0, description: "IGST input credit" },
      { account_id: bank.ledger_account_id, debit: 0, credit: 12000, description: "Paid by card" },
    ],
    status: "pending_approval",
    sourceType: "document",
    aiSuggested: true,
    aiConfidence: 0.72,
    aiRationale: "Matched software/subscription keywords → Software & Subscriptions. Tax split inferred from 18% IGST — please verify against the receipt.",
    isSynthetic: true,
  });

  // ---- bank statement: 10 transactions (7 matched, 3 unmatched) ----
  const statementLines = [
    { entry: s2.entry, date: M1(26), desc: "NEFT CR-ICIC0000045-LOTUS LIFESTYLE PVT LTD-ACME S 0102", ref: "ICICN40088731", amount: 218300 },
    { entry: s4.entry, date: M1(27), desc: "RTGS CR-SBIN0001234-METRO MART HYPERMARKETS-INV 0104", ref: "SBINN61230977", amount: 365800 },
    { entry: p3.entry, date: M1(28), desc: "NEFT DR-UTIB0000321-NORTHWIND PACKAGING PVT LTD-NW 0457", ref: "HDFCR78110364", amount: -159300 },
    { entry: salaryM1, date: endOf(1), desc: "BULK NEFT DR-SALARY PAYOUT-ACME COMMERCE", ref: "HDFCB90211873", amount: -320000 },
    { entry: rentM0, date: M0(1), desc: "IMPS DR-INDIRANAGAR WORKSPACES-RENT", ref: "HDFCI66502117", amount: -85000 },
    { entry: null, date: M0(4), desc: "BANK CHARGES - SMS ALERTS & NEFT FEES INCL GST", ref: null, amount: -590 },
    { entry: null, date: M0(7), desc: "NEFT CR-TMBL0000088-GREENLEAF INTERIORS LLP-PART PAYMENT ACME S 0105", ref: "TMBLN20019455", amount: 60000 },
    { entry: p6.entry, date: M0(8), desc: "NEFT DR-HDFC0000999-CLOUDNEST TECHNOLOGIES-CN-INV-30551", ref: "HDFCR78550219", amount: -33040 },
    { entry: s7.entry, date: M0(10), desc: "NEFT CR-HDFC0000555-URBAN NEST RETAIL PVT LTD-ACME S 0107", ref: "HDFCN53390475", amount: 312700 },
    { entry: null, date: M0(11), desc: "CARD POS 4821 GOOGLE ADS INDIA BANGALORE", ref: "POS811920033", amount: -23600 },
  ];
  // Opening balance of the statement = ledger cash balance the day before it starts.
  const allLines = await db.list("journal_entry_lines", { where: [["business_id", "eq", business.id], ["account_id", "eq", bank.ledger_account_id]] });
  const entries = await db.list("journal_entries", { where: [["business_id", "eq", business.id], ["status", "eq", "posted"]] });
  const entryDate = new Map(entries.map((e) => [e.id, e.entry_date]));
  const statementStart = statementLines[0].date;
  let running = allLines
    .filter((l) => (entryDate.get(l.journal_entry_id) ?? "9999") < statementStart)
    .reduce((s, l) => s + toPaise(l.debit) - toPaise(l.credit), 0);
  const csvRows = [["Date", "Narration", "Chq./Ref.No.", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"]];
  const docId = randomUUID();
  // Build the statement file first and store it, so the transactions can reference it
  // (Postgres enforces bank_transactions.document_id → documents.id).
  const pendingTxns: { s: (typeof statementLines)[number]; debit: number; credit: number; balance: number }[] = [];
  for (const s of statementLines) {
    running += toPaise(s.amount);
    const debit = s.amount < 0 ? -s.amount : 0;
    const credit = s.amount > 0 ? s.amount : 0;
    const balance = fromPaise(running);
    csvRows.push([ddmmyyyy(s.date), s.desc, s.ref ?? "", debit ? debit.toFixed(2) : "", credit ? credit.toFixed(2) : "", balance.toFixed(2)]);
    pendingTxns.push({ s, debit, credit, balance });
  }
  const csv = Buffer.from(csvRows.map((r) => r.map((c) => (/[,"]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n") + "\n");
  await storeDemoDocument(db, business, user, {
    id: docId,
    fileName: "HDFC_statement_synthetic.csv",
    mime: "text/csv",
    data: csv,
    docType: "bank_statement",
    status: "approved",
    method: "parser",
    confidence: 1,
  });
  for (const { s, debit, credit, balance } of pendingTxns) {
    const base = bankTxnFingerprint({ txn_date: s.date, description: s.desc, debit, credit, reference: s.ref, balance });
    const [txn] = await db.insert("bank_transactions", {
      business_id: business.id,
      bank_account_id: bank.id,
      document_id: docId,
      import_batch_id: null,
      txn_date: s.date,
      description: s.desc,
      reference: s.ref,
      debit,
      credit,
      balance,
      status: s.entry ? "matched" : "unmatched",
      dedupe_hash: sha256Hex(`${base}#1`),
      possible_duplicate_of: null,
      is_synthetic: true,
    });
    if (s.entry) {
      await db.insert("reconciliation_matches", {
        business_id: business.id,
        bank_transaction_id: txn.id,
        journal_entry_id: s.entry.id,
        match_type: "rule",
        score: 95,
        status: "confirmed",
        reasons: ["Exact amount match", "Reference number matches"],
        created_by: user.id,
        confirmed_by: user.id,
        confirmed_at: new Date().toISOString(),
      });
    }
  }

  // ---- documents awaiting review (real PDFs through the real extraction pipeline) ----
  const pending = [
    {
      file: "Brightline_Digital_BD-2026-2291.pdf",
      inv: {
        seller: { name: "Brightline Digital Media LLP", address: "Synthetic address, Andheri East, Mumbai 400069", gstin: makeGstin("27", "AAKFB4821Q") },
        buyer: { name: DEMO_BUSINESS_NAME, address: "Indiranagar, Bengaluru 560038", gstin: ACME_GSTIN },
        number: "BD/2026/2291",
        date: ddmmyyyy(M0(10)),
        dueDate: ddmmyyyy(addDays(M0(10), 30)),
        placeOfSupply: "Karnataka",
        items: [
          { description: "Performance marketing retainer", hsn: "998365", qty: 1, rate: 35000 },
          { description: "Creative production (6 ad sets)", hsn: "998361", qty: 2, rate: 5000 },
        ],
        taxMode: "inter" as const,
        taxRate: 18,
      },
    },
    {
      file: "Kaveri_Electricals_invoice.pdf",
      inv: {
        seller: { name: "Kaveri Electricals", address: "Synthetic address, Jayanagar, Bengaluru 560011", gstin: null },
        buyer: { name: DEMO_BUSINESS_NAME, address: "Indiranagar, Bengaluru 560038", gstin: ACME_GSTIN },
        number: "KE-7781",
        date: ddmmyyyy(M0(11)),
        placeOfSupply: "Karnataka",
        items: [{ description: "Warehouse lighting repair & wiring", hsn: "995461", qty: 1, rate: 14500 }],
        taxMode: "intra" as const,
        taxRate: 18,
        footer: "Thank you for your business.",
      },
    },
  ];
  for (const p of pending) {
    const { pdf } = renderInvoicePdf(p.inv);
    const id = randomUUID();
    const extraction = extractInvoiceHeuristically(
      (await import("@/lib/parsing/pdf").then((m) => m.extractPdfText(pdf))).text,
      { businessName: DEMO_BUSINESS_NAME, businessGstin: ACME_GSTIN },
    );
    const validation = validateExtraction(extraction, { today, businessGstin: ACME_GSTIN, businessName: DEMO_BUSINESS_NAME });
    await storeDemoDocument(db, business, user, {
      id,
      fileName: p.file,
      mime: "application/pdf",
      data: pdf,
      docType: validation.extraction.doc_type.value,
      status: "needs_review",
      method: "heuristic",
      confidence: validation.overallConfidence,
    });
    await db.insert("extracted_document_data", {
      document_id: id,
      business_id: business.id,
      version: 1,
      agent: "document",
      model: null,
      data: validation.extraction as unknown as Record<string, unknown>,
      warnings: [...validation.blocking, ...validation.warnings, ...extraction.notes],
      raw_text_excerpt: null,
      is_current: true,
      reviewed_by: null,
      reviewed_at: null,
    });
  }

  // ---- compliance: statutory tasks from rules (3 pending) + completed history ----
  const occ = expandRules(
    COMPLIANCE_RULES.filter((r) => ["gstr1-monthly", "gstr3b-monthly", "tds-payment", "advance-tax", "tds-return-quarterly"].includes(r.id)),
    addDays(today, -40),
    addDays(today, 75),
  );
  const past = occ.filter((o) => o.dueDate < today).slice(-3);
  const future = occ.filter((o) => o.dueDate >= today).slice(0, 3);
  for (const o of [...past, ...future]) {
    const done = o.dueDate < today;
    await db.insert("compliance_tasks", {
      business_id: business.id,
      title: `${o.rule.title} — ${o.periodLabel}`,
      description: `${o.rule.description} ${STATUTORY_DISCLAIMER}`,
      category: o.rule.category,
      form_name: o.rule.form,
      period_label: o.periodLabel,
      due_date: o.dueDate,
      source: "statutory_rule",
      rule_id: o.rule.id,
      status: done ? "completed" : "pending",
      assigned_ca_firm_id: null,
      assigned_user_id: null,
      reminder_days_before: 5,
      completed_at: done ? new Date().toISOString() : null,
      completed_by: done ? user.id : null,
      created_by: user.id,
      is_synthetic: true,
    });
  }
  await db.insert("compliance_tasks", {
    business_id: business.id,
    title: "Share signed board minutes for Q2 with CA",
    description: "Manual reminder created by the business (not a statutory deadline).",
    category: "other",
    form_name: null,
    period_label: null,
    due_date: M1(15),
    source: "manual",
    rule_id: null,
    status: "completed",
    assigned_ca_firm_id: null,
    assigned_user_id: user.id,
    reminder_days_before: 3,
    completed_at: new Date().toISOString(),
    completed_by: user.id,
    created_by: user.id,
    is_synthetic: true,
  });
  return business;
}

async function storeDemoDocument(
  db: Store,
  business: BusinessRow,
  user: SessionUser,
  d: { id: string; fileName: string; mime: string; data: Buffer; docType: BusinessDocType; status: "approved" | "needs_review"; method: "parser" | "heuristic"; confidence: number },
) {
  const storagePath = storagePathFor(business.id, d.id, d.fileName);
  await saveFile(storagePath, d.data, d.mime, { admin: db.kind === "supabase" });
  await db.insert("documents", {
    id: d.id,
    business_id: business.id,
    uploaded_by: user.id,
    file_name: d.fileName,
    mime_type: d.mime,
    size_bytes: d.data.length,
    storage_path: storagePath,
    sha256: sha256Hex(d.data),
    doc_type: d.docType,
    status: d.status,
    extraction_method: d.method,
    overall_confidence: d.confidence,
    error_message: null,
    compliance_task_id: null,
    document_request_id: null,
    is_synthetic: true,
  });
}

type BusinessDocType = import("@/lib/db/schema").DocType;

/**
 * A demo CA firm with the demo user as Firm Admin and full access to the demo business,
 * so one demo login can show both the business-owner and the CA-portal experience.
 */
export async function seedDemoFirm(db: Store, user: SessionUser, business: BusinessRow) {
  const [firm] = await db.insert("ca_firms", {
    name: DEMO_FIRM_NAME,
    firm_code: `CA-DEMO${randomUUID().slice(0, 4).toUpperCase()}`,
    registration_number: "FRN 000000S (synthetic)",
    email: `ca+${randomUUID().slice(0, 6)}@sharma-associates.example`,
    phone: null,
    created_by: user.id,
  });
  if (db.kind === "local") {
    await db.insert("ca_firm_members", { ca_firm_id: firm.id, user_id: user.id, invited_email: null, role: "firm_admin", status: "active" });
  }
  await db.insert("ca_client_access", {
    ca_firm_id: firm.id,
    business_id: business.id,
    access_level: "full",
    status: "active",
    requested_by: user.id,
    granted_by: user.id,
    granted_at: new Date().toISOString(),
  });
  await db.insert("document_requests", {
    business_id: business.id,
    ca_firm_id: firm.id,
    requested_by: user.id,
    title: "Purchase invoices for GSTR-3B reconciliation",
    description: "Please upload all purchase invoices for last month so we can reconcile input tax credit with GSTR-2B.",
    due_date: addDays(new Date().toISOString().slice(0, 10), 5),
    status: "open",
    fulfilled_document_id: null,
  });
  return firm;
}
