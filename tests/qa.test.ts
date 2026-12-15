/**
 * QA SUITE — drives the real server actions and API route handlers as real users (with real
 * signed session cookies) against the real services and local store. Next.js request APIs
 * (cookies/headers/redirect/refresh) are replaced by an in-memory "browser".
 *
 * Personas: business owner, viewer, reviewer, accountant (same business), a second business
 * owner (cross-tenant attacker), and CA firm members with read / review / full access.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "financeos-qa-"));
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.OPENAI_API_KEY;

// ---- fake browser: cookie jar + request headers ----
const jar = new Map<string, string>();
let ip = 0;
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined),
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    set: (n: string, v: string) => void jar.set(n, v),
    delete: (n: string) => void jar.delete(n),
  }),
  headers: async () => new Map([["x-forwarded-for", `10.0.0.${ip}`]]),
}));
vi.mock("next/cache", () => ({ io: async () => {}, refresh: () => {}, revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    const e = new Error(`NEXT_REDIRECT ${url}`) as Error & { digest: string };
    e.digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw e;
  },
  notFound: () => {
    const e = new Error("NEXT_NOT_FOUND") as Error & { digest: string };
    e.digest = "NEXT_HTTP_ERROR_FALLBACK;404";
    throw e;
  },
}));

/* eslint-disable @typescript-eslint/no-explicit-any */
let A: any; // actions & modules, loaded after mocks
const TODAY = new Date().toISOString().slice(0, 10);

beforeAll(async () => {
  A = {
    auth: await import("@/app/actions/auth"),
    business: await import("@/app/actions/business"),
    docs: await import("@/app/actions/documents"),
    acct: await import("@/app/actions/accounting"),
    recon: await import("@/app/actions/reconciliation"),
    comp: await import("@/app/actions/compliance"),
    ca: await import("@/app/actions/ca"),
    upload: await import("@/app/api/documents/route"),
    file: await import("@/app/api/documents/[id]/file/route"),
    exportRoute: await import("@/app/api/reports/export/route"),
    store: await import("@/lib/db/local-store"),
    session: await import("@/lib/auth/local-session"),
    pdf: await import("@/lib/pdf-writer"),
    gst: await import("@/lib/gst"),
    context: await import("@/lib/auth/context"),
    invoices: await import("@/lib/services/invoices"),
    accounting: await import("@/lib/services/accounting"),
    engine: await import("@/lib/accounting/engine"),
    next: await import("next/server"),
  };
});

const db = () => A.store.getLocalStore();

async function run<T>(fn: () => Promise<T>): Promise<T | { redirect: string }> {
  try {
    return await fn();
  } catch (e: any) {
    if (String(e?.digest).startsWith("NEXT_REDIRECT")) return { redirect: String(e.digest).split(";")[2] };
    throw e;
  }
}

async function signup(email: string, name = email.split("@")[0]) {
  jar.clear();
  ip++;
  const fd = new FormData();
  fd.set("fullName", name);
  fd.set("email", email);
  fd.set("password", "QaTestPass-2026");
  const r = await run(() => A.auth.signupAction(null, fd));
  expect(r, `signup ${email}`).toHaveProperty("redirect");
  return (await db().findOne("users", [["email", "eq", email]]))!;
}

async function as(user: { id: string }, businessId?: string) {
  jar.clear();
  jar.set("fos_session", await A.session.signLocalSession(user.id));
  if (businessId) jar.set("fos_business", businessId);
}

async function createBusiness(name: string, email: string, gstin: string | null) {
  const fd = new FormData();
  Object.entries({ name, business_type: "Private Limited Company", business_email: email, gstin: gstin ?? "", pan: "", address: "", state: "Karnataka", financial_year_start_month: "4", currency: "INR", accounting_basis: "accrual" }).forEach(([k, v]) => fd.set(k, v));
  const r = await run(() => A.business.createBusinessAction(fd));
  expect(r, `create business ${name}`).toHaveProperty("redirect", "/dashboard");
  return (await db().findOne("businesses", [["name", "eq", name]]))!;
}

async function upload(files: { name: string; data: Buffer | string; type?: string }[], opts: Record<string, string> = {}) {
  const fd = new FormData();
  for (const f of files) fd.append("files", new File([typeof f.data === "string" ? Buffer.from(f.data) : new Uint8Array(f.data)], f.name, { type: f.type ?? "application/pdf" }));
  for (const [k, v] of Object.entries(opts)) fd.set(k, v);
  const req = new A.next.NextRequest("http://localhost/api/documents", { method: "POST", body: fd });
  const res = await A.upload.POST(req);
  return { status: res.status, body: await res.json() };
}

const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
function invoicePdf(o: { seller?: string; sellerGstin?: string | null; buyer?: string; buyerGstin?: string | null; number?: string; date?: string; rate?: number; mode?: "intra" | "inter"; taxRate?: number; title?: string }) {
  return A.pdf.renderInvoicePdf({
    title: o.title,
    seller: { name: o.seller ?? "Deccan Supplies Pvt Ltd", address: "Bengaluru", gstin: o.sellerGstin === undefined ? A.gst.makeGstin("29", "AAICD1111K") : o.sellerGstin },
    buyer: { name: o.buyer ?? "Owner Co Pvt Ltd", address: "Bengaluru", gstin: o.buyerGstin === undefined ? OWNER_GSTIN() : o.buyerGstin },
    number: o.number ?? "DS/001",
    date: dmy(o.date ?? TODAY),
    placeOfSupply: "Karnataka",
    items: [{ description: "Office supplies", hsn: "4802", qty: 1, rate: o.rate ?? 10000 }],
    taxMode: o.mode ?? "intra",
    taxRate: o.taxRate ?? 18,
  }).pdf as Buffer;
}
let OWNER_GSTIN = () => "";

// ---------------- shared world ----------------
const W: any = {};
beforeAll(async () => {
  OWNER_GSTIN = () => A.gst.makeGstin("29", "AABCO1234D");
  W.owner = await signup("owner@qa.test", "Olivia Owner");
  W.biz = await createBusiness("Owner Co Pvt Ltd", "accounts@ownerco.test", OWNER_GSTIN());
  W.attacker = await signup("attacker@qa.test", "Other Owner");
  W.other = await createBusiness("Other Co Pvt Ltd", "accounts@otherco.test", null);
});

const ownerCtx = () => as(W.owner, W.biz.id);

// =====================================================================
describe("1. invalid invoices", () => {
  test("empty, spoofed, oversized and unsupported files are rejected", async () => {
    await ownerCtx();
    const r = await upload([
      { name: "empty.pdf", data: "" },
      { name: "evil.pdf", data: "MZ\x90\x00 this is an exe" },
      { name: "virus.exe", data: "%PDF-1.4 hello" },
      { name: "big.pdf", data: Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(11 * 1024 * 1024)]) },
    ]);
    expect(r.status).toBe(200);
    expect(r.body.results.map((x: any) => x.ok)).toEqual([false, false, false, false]);
    expect(await db().count("documents", [["business_id", "eq", W.biz.id]])).toBe(0);
  });

  test("totals that don't add up can be reviewed but never approved", async () => {
    await ownerCtx();
    // Build an invoice and tamper the grand total in the PDF text.
    const pdf = invoicePdf({ number: "BAD/1" }).toString("latin1").replace("11,800.00", "12,800.00");
    const r = await upload([{ name: "bad-total.pdf", data: Buffer.from(pdf, "latin1") }]);
    const id = r.body.results[0].id;
    expect(r.body.results[0].status).toBe("needs_review");
    const acc = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "6500"]]))!;
    const res = await A.docs.approveDocumentAction(id, { accountId: acc.id, post: true, settlement: "credit", bankAccountId: null });
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).toMatch(/does not match grand total/);
    expect(await db().count("journal_entries", [["business_id", "eq", W.biz.id]])).toBe(0);
  });

  test("a PDF that isn't an invoice cannot be approved (no fields invented)", async () => {
    await ownerCtx();
    const pdf = A.pdf.buildPdf([{ x: 40, y: 800, text: "Minutes of the board meeting held on 3rd March" }]);
    const r = await upload([{ name: "minutes.pdf", data: pdf }]);
    const id = r.body.results[0].id;
    const ex = await db().findOne("extracted_document_data", [["document_id", "eq", id]]);
    expect(ex.data.invoice_number.value).toBeNull();
    expect(ex.data.grand_total.value).toBeNull();
    const acc = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "6500"]]))!;
    const res = await A.docs.approveDocumentAction(id, { accountId: acc.id, post: true, settlement: "credit", bankAccountId: null });
    expect(res.ok).toBe(false);
  });

  test("a bank statement must be CSV/XLSX — a PDF marked as statement is not treated as an invoice", async () => {
    await ownerCtx();
    const r = await upload([{ name: "statement.pdf", data: invoicePdf({ number: "STMT/9" }) }], { hintedType: "bank_statement" });
    expect(r.body.results[0].ok).toBe(true);
    const doc = await db().getById("documents", r.body.results[0].id);
    expect(doc.status).toBe("failed");
    expect(doc.error_message).toMatch(/CSV or XLSX/);
  });

  test("invoice dated in the future is flagged", async () => {
    await ownerCtx();
    const future = new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 10);
    const r = await upload([{ name: "future.pdf", data: invoicePdf({ number: "FUT/1", date: future }) }]);
    const ex = await db().findOne("extracted_document_data", [["document_id", "eq", r.body.results[0].id]]);
    expect(ex.warnings.join(" ")).toMatch(/future/);
  });
});

// =====================================================================
describe("2. missing GST information", () => {
  test("GST charged by a supplier with no GSTIN is not booked as input tax credit", async () => {
    await ownerCtx();
    const r = await upload([{ name: "no-gstin.pdf", data: invoicePdf({ seller: "Ravi Electricals", sellerGstin: null, number: "RE-55", rate: 5000 }) }]);
    const id = r.body.results[0].id;
    const ex = await db().findOne("extracted_document_data", [["document_id", "eq", id]]);
    expect(ex.data.doc_type.value).toBe("purchase_invoice");
    expect(ex.warnings.join(" ")).toMatch(/input tax credit/i);
    const acc = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "6500"]]))!;
    const res = await A.docs.approveDocumentAction(id, { accountId: acc.id, post: true, settlement: "credit", bankAccountId: null });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    const lines = await db().list("journal_entry_lines", { where: [["journal_entry_id", "eq", res.data.entryId]] });
    const accounts = await db().list("chart_of_accounts", { where: [["business_id", "eq", W.biz.id]] });
    const code = (l: any) => accounts.find((a: any) => a.id === l.account_id).code;
    expect(lines.some((l: any) => ["1200", "1201", "1202"].includes(code(l)))).toBe(false); // no ITC
    expect(lines.find((l: any) => code(l) === "6500").debit).toBe(5900); // tax is part of the cost
  });

  test("a bill with no GST at all posts cleanly", async () => {
    await ownerCtx();
    const r = await upload([{ name: "no-tax.pdf", data: invoicePdf({ number: "NT-1", rate: 2500, taxRate: 0 }) }]);
    const acc = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "6500"]]))!;
    const res = await A.docs.approveDocumentAction(r.body.results[0].id, { accountId: acc.id, post: true, settlement: "credit", bankAccountId: null });
    expect(res.ok, JSON.stringify(res)).toBe(true);
  });
});

// =====================================================================
describe("3. duplicates", () => {
  test("the same file twice is refused; the same invoice in a different file can't be approved twice", async () => {
    await ownerCtx();
    const pdf = invoicePdf({ number: "DUP-7", rate: 7000 });
    const first = await upload([{ name: "dup.pdf", data: pdf }]);
    const again = await upload([{ name: "dup-copy.pdf", data: pdf }]);
    expect(again.body.results[0].ok).toBe(false);
    expect(again.body.results[0].error).toMatch(/already uploaded/);
    const acc = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "6500"]]))!;
    expect((await A.docs.approveDocumentAction(first.body.results[0].id, { accountId: acc.id, post: true, settlement: "credit", bankAccountId: null })).ok).toBe(true);
    // Same invoice re-rendered (different bytes: different title) → still the same invoice.
    const second = await upload([{ name: "dup-scan.pdf", data: invoicePdf({ number: "DUP-7", rate: 7000, title: "TAX INVOICE (COPY)" }) }]);
    const res = await A.docs.approveDocumentAction(second.body.results[0].id, { accountId: acc.id, post: true, settlement: "credit", bankAccountId: null });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/already recorded/);
  });

  test("re-importing an overlapping bank statement doesn't double count; duplicate lines are flagged", async () => {
    await ownerCtx();
    const rows = (extra = "") =>
      `Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance\n01/12/2026,OPENING CAPITAL,UTR1,,100000.00,100000.00\n02/12/2026,BANK CHARGES,,59.00,,99941.00\n02/12/2026,BANK CHARGES,,59.00,,99882.00\n${extra}`;
    const a = await upload([{ name: "dec.csv", data: rows(), type: "text/csv" }], { hintedType: "bank_statement" });
    expect(a.body.results[0].status).toBe("approved");
    const b = await upload([{ name: "dec-updated.csv", data: rows("05/12/2026,NEFT CR-CUSTOMER,UTR9,,5000.00,104882.00\n"), type: "text/csv" }], { hintedType: "bank_statement" });
    expect(b.body.results[0].ok).toBe(true);
    const txns = await db().list("bank_transactions", { where: [["business_id", "eq", W.biz.id]] });
    expect(txns).toHaveLength(4); // 3 + 1 new, overlap skipped
    expect(txns.filter((t: any) => t.possible_duplicate_of)).toHaveLength(1);
  });
});

// =====================================================================
describe("4. unmatched transactions & payments", () => {
  test("bad reconciliation actions are refused", async () => {
    await ownerCtx();
    const txns = await db().list("bank_transactions", { where: [["business_id", "eq", W.biz.id], ["status", "eq", "unmatched"]] });
    const inflow = txns.find((t: any) => t.credit === 5000);
    const charge = txns.find((t: any) => t.debit === 59);
    const payable = (await A.invoices.openInvoices({ db: db(), business: W.biz, today: TODAY }, "purchase"))[0];
    // Money coming in cannot pay a vendor bill.
    const wrongDir = await A.recon.createFromBankAction({ txnId: inflow.id, mode: "invoice", invoiceId: payable.id });
    expect(wrongDir.ok).toBe(false);
    // A manual match must have the same amount.
    const anyEntry = (await db().list("journal_entries", { where: [["business_id", "eq", W.biz.id], ["status", "eq", "posted"]] }))[0];
    expect((await A.recon.manualMatchAction(charge.id, anyEntry.id)).ok).toBe(false);
    // Book the charge, then try to book it again / exclude it.
    const bankCharges = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "6800"]]))!;
    expect((await A.recon.createFromBankAction({ txnId: charge.id, mode: "account", accountId: bankCharges.id })).ok).toBe(true);
    expect((await A.recon.createFromBankAction({ txnId: charge.id, mode: "account", accountId: bankCharges.id })).ok).toBe(false);
    expect((await A.recon.excludeTxnAction(charge.id, true)).ok).toBe(false);
    // Booking straight back to the bank account itself is refused.
    const bankLedger = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "1010"]]))!;
    expect((await A.recon.createFromBankAction({ txnId: inflow.id, mode: "account", accountId: bankLedger.id })).ok).toBe(false);
  });

  test("payments: no overpayment, no payment dated before the invoice, no future-dated payment", async () => {
    await ownerCtx();
    const payable = (await A.invoices.openInvoices({ db: db(), business: W.biz, today: TODAY }, "purchase"))[0];
    const bank = (await db().list("bank_accounts", { where: [["business_id", "eq", W.biz.id]] }))[0];
    const pay = (amount: number, date: string) => {
      const fd = new FormData();
      fd.set("invoiceId", payable.id);
      fd.set("amount", String(amount));
      fd.set("paymentDate", date);
      fd.set("bankAccountId", bank.id);
      return A.acct.recordPaymentAction(fd);
    };
    expect((await pay(payable.outstanding + 1, TODAY)).ok).toBe(false);
    expect((await pay(10, "2020-01-01")).ok).toBe(false);
    const future = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    expect((await pay(10, future)).ok).toBe(false);
    expect((await pay(-5, TODAY)).ok).toBe(false);
  });
});

// =====================================================================
describe("5. ledger integrity after rejections and reversals", () => {
  test("an invoice whose entry is rejected leaves the books and can be re-submitted", async () => {
    await ownerCtx();
    const r = await upload([{ name: "pending.pdf", data: invoicePdf({ number: "PEND-1", rate: 3000 }) }]);
    const acc = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "6500"]]))!;
    const res = await A.docs.approveDocumentAction(r.body.results[0].id, { accountId: acc.id, post: false, settlement: "credit", bankAccountId: null });
    expect(res.ok).toBe(true);
    const ctx = { db: db(), business: W.biz, today: TODAY };
    // While the entry awaits approval it is NOT in payables (it's not in the books yet).
    expect((await A.invoices.openInvoices(ctx, "purchase")).some((i: any) => i.invoice_number === "PEND-1")).toBe(false);
    expect((await A.acct.rejectEntryAction(res.data.entryId, "wrong vendor")).ok).toBe(true);
    const inv = await db().findOne("invoices", [["business_id", "eq", W.biz.id], ["invoice_number", "eq", "PEND-1"]]);
    expect(inv.status).toBe("cancelled");
    const doc = await db().getById("documents", r.body.results[0].id);
    expect(doc.status).toBe("needs_review");
    // It can be approved again after correction.
    const again = await A.docs.approveDocumentAction(doc.id, { accountId: acc.id, post: true, settlement: "credit", bankAccountId: null });
    expect(again.ok, JSON.stringify(again)).toBe(true);
  });

  test("receivables/payables always equal the ledger control accounts", async () => {
    const L = await A.accounting.loadLedger(db(), W.biz.id);
    const bal = A.engine.computeBalances(L.accounts, L.posted);
    const ap = L.accounts.find((a: any) => a.code === "2000");
    const open = await A.invoices.openInvoices({ db: db(), business: W.biz, today: TODAY }, "purchase");
    const total = Math.round(open.reduce((s: number, i: any) => s + i.outstanding * 100, 0)) / 100;
    expect(total).toBe(bal.get(ap.id).balance);
  });

  test("reversing a payment reopens the invoice and un-reconciles its bank line", async () => {
    await ownerCtx();
    const ctx = { db: db(), business: W.biz, today: TODAY };
    const inv = (await A.invoices.openInvoices(ctx, "purchase"))[0];
    const bank = (await db().list("bank_accounts", { where: [["business_id", "eq", W.biz.id]] }))[0];
    const fd = new FormData();
    fd.set("invoiceId", inv.id);
    fd.set("amount", String(inv.outstanding));
    fd.set("paymentDate", TODAY);
    fd.set("bankAccountId", bank.id);
    expect((await A.acct.recordPaymentAction(fd)).ok).toBe(true);
    const paid = await db().getById("invoices", inv.id);
    expect(paid.status).toBe("paid");
    const payment = await db().findOne("payments", [["invoice_id", "eq", inv.id]]);
    expect((await A.acct.reverseEntryAction(payment.journal_entry_id, TODAY, "bounced")).ok).toBe(true);
    const reopened = await db().getById("invoices", inv.id);
    expect(reopened.status).toBe("unpaid");
    expect(reopened.amount_paid).toBe(0);
    // An invoice can't be reversed while payments are still recorded against it.
    const withPay = (await A.invoices.openInvoices(ctx, "purchase"))[0];
    const fd2 = new FormData();
    fd2.set("invoiceId", withPay.id);
    fd2.set("amount", "1");
    fd2.set("paymentDate", TODAY);
    fd2.set("bankAccountId", bank.id);
    expect((await A.acct.recordPaymentAction(fd2)).ok).toBe(true);
    const r = await A.acct.reverseEntryAction(withPay.journal_entry_id, TODAY, "x");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/payment/i);
  });

  test("reversing a reconciled entry returns its bank line to unmatched", async () => {
    await ownerCtx();
    const matched = await db().findOne("bank_transactions", [["business_id", "eq", W.biz.id], ["status", "eq", "matched"]]);
    const m = await db().findOne("reconciliation_matches", [["bank_transaction_id", "eq", matched.id], ["status", "eq", "confirmed"]]);
    expect((await A.acct.reverseEntryAction(m.journal_entry_id, TODAY, "booked to wrong account")).ok).toBe(true);
    expect((await db().getById("bank_transactions", matched.id)).status).toBe("unmatched");
  });
});

// =====================================================================
describe("6. role permissions inside one business", () => {
  beforeAll(async () => {
    await ownerCtx();
    for (const [email, role] of [["viewer@qa.test", "viewer"], ["reviewer@qa.test", "reviewer"], ["accountant@qa.test", "accountant"]]) {
      const fd = new FormData();
      fd.set("email", email);
      fd.set("role", role);
      expect((await A.business.inviteMemberAction(fd)).ok).toBe(true);
    }
    W.viewer = await signup("viewer@qa.test");
    W.reviewer = await signup("reviewer@qa.test");
    W.accountant = await signup("accountant@qa.test");
  });

  test("invitations are accepted on sign-up with the right role", async () => {
    const members = await db().list("business_members", { where: [["business_id", "eq", W.biz.id]] });
    expect(members.find((m: any) => m.user_id === W.viewer.id)?.role).toBe("viewer");
    expect(members.find((m: any) => m.user_id === W.reviewer.id)?.status).toBe("active");
  });

  test("viewer can read but cannot change anything", async () => {
    await as(W.viewer, W.biz.id);
    expect((await upload([{ name: "v.pdf", data: invoicePdf({ number: "V1" }) }])).status).toBe(403);
    const acc = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "6500"]]))!;
    const bank = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "1010"]]))!;
    const entry = { entryDate: TODAY, description: "viewer entry", mode: "draft", lines: [{ account_id: acc.id, debit: 1, credit: 0 }, { account_id: bank.id, debit: 0, credit: 1 }] };
    expect((await run(() => A.acct.createEntryAction(entry))) as any).toMatchObject({ ok: false });
    const fd = new FormData();
    fd.set("name", "Hacked");
    expect((await A.business.updateBusinessAction(fd)).ok).toBe(false);
    const inv = new FormData();
    inv.set("email", "x@qa.test");
    inv.set("role", "admin");
    expect((await A.business.inviteMemberAction(inv)).ok).toBe(false);
    const res = await A.exportRoute.GET(new A.next.NextRequest(`http://localhost/api/reports/export?type=pnl`));
    expect(res.status).toBe(200);
  });

  test("reviewer can approve or reject but not create or upload", async () => {
    await as(W.owner, W.biz.id);
    const acc = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "6500"]]))!;
    const bank = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "1010"]]))!;
    const r = await run(() => A.acct.createEntryAction({ entryDate: TODAY, description: "for review", mode: "pending_approval", lines: [{ account_id: acc.id, debit: 50, credit: 0 }, { account_id: bank.id, debit: 0, credit: 50 }] }));
    const pendingId = (r as any).redirect.split("/").pop();
    await as(W.reviewer, W.biz.id);
    expect((await upload([{ name: "r.pdf", data: invoicePdf({ number: "R1" }) }])).status).toBe(403);
    expect(((await run(() => A.acct.createEntryAction({ entryDate: TODAY, description: "rev", mode: "draft", lines: [{ account_id: acc.id, debit: 1, credit: 0 }, { account_id: bank.id, debit: 0, credit: 1 }] }))) as any).ok).toBe(false);
    expect((await A.acct.postEntryAction(pendingId)).ok).toBe(true);
    expect((await A.comp.deleteTaskAction("00000000-0000-4000-8000-000000000000")).ok).toBe(false);
  });

  test("accountant can do bookkeeping but not manage the business", async () => {
    await as(W.accountant, W.biz.id);
    expect((await upload([{ name: "a.pdf", data: invoicePdf({ number: "ACC-1" }) }])).body.results[0].ok).toBe(true);
    const fd = new FormData();
    fd.set("code", "CA-XXXXXXXX");
    fd.set("level", "full");
    expect((await A.business.grantCaAccessAction(fd)).ok).toBe(false);
    const members = await db().list("business_members", { where: [["business_id", "eq", W.biz.id]] });
    expect((await A.business.removeMemberAction(members.find((m: any) => m.role === "viewer").id)).ok).toBe(false);
  });

  test("nobody can remove the owner or invite a second owner", async () => {
    await ownerCtx();
    const owner = await db().findOne("business_members", [["business_id", "eq", W.biz.id], ["role", "eq", "owner"]]);
    expect((await A.business.removeMemberAction(owner.id)).ok).toBe(false);
    const fd = new FormData();
    fd.set("email", "second-owner@qa.test");
    fd.set("role", "owner");
    expect((await A.business.inviteMemberAction(fd)).ok).toBe(false);
  });
});

// =====================================================================
describe("7. cross-business access (attacker owns Other Co)", () => {
  const A_ = () => W.biz.id;
  test("pointing the active-business cookie at another tenant falls back to your own business", async () => {
    await as(W.attacker, A_());
    const ctx = await A.context.getBusinessContext();
    expect(ctx.business.id).toBe(W.other.id);
    expect((await run(() => A.business.switchBusinessAction(A_()))) as any).toMatchObject({ ok: false });
  });

  test("files, entries, documents, matches, invoices, tasks and members of another tenant are untouchable", async () => {
    const doc = await db().findOne("documents", [["business_id", "eq", A_()]]);
    const entry = await db().findOne("journal_entries", [["business_id", "eq", A_()], ["status", "eq", "posted"]]);
    const line = await db().findOne("journal_entry_lines", [["business_id", "eq", A_()]]);
    const txn = await db().findOne("bank_transactions", [["business_id", "eq", A_()]]);
    const inv = await db().findOne("invoices", [["business_id", "eq", A_()]]);
    const member = await db().findOne("business_members", [["business_id", "eq", A_()], ["role", "eq", "viewer"]]);
    const vendor = await db().findOne("vendors", [["business_id", "eq", A_()]]);
    const account = await db().findOne("chart_of_accounts", [["business_id", "eq", A_()], ["code", "eq", "6500"]]);
    await as(W.attacker, A_());
    const file = await A.file.GET(new A.next.NextRequest("http://localhost/x"), { params: Promise.resolve({ id: doc.id }) });
    expect(file.status).toBe(404);
    const results = [
      await A.docs.approveDocumentAction(doc.id, { accountId: account.id, post: true, settlement: "credit", bankAccountId: null }),
      await A.docs.rejectDocumentAction(doc.id, "x"),
      await run(() => A.docs.deleteDocumentAction(doc.id)),
      await A.acct.postEntryAction(entry.id),
      await A.acct.reverseEntryAction(entry.id, TODAY, "x"),
      await A.acct.reclassifyLineAction(line.id, account.id, TODAY),
      await A.acct.toggleAccountAction(account.id, false),
      await A.recon.excludeTxnAction(txn.id, true),
      await A.recon.manualMatchAction(txn.id, entry.id),
      await A.business.removeMemberAction(member.id),
    ];
    const fd = new FormData();
    fd.set("invoiceId", inv.id);
    fd.set("amount", "1");
    fd.set("paymentDate", TODAY);
    fd.set("bankAccountId", (await db().list("bank_accounts", { where: [["business_id", "eq", W.other.id]] }))[0].id);
    results.push(await A.acct.recordPaymentAction(fd));
    const party = new FormData();
    party.set("name", "Hijacked vendor");
    results.push(await A.acct.savePartyAction("vendors", vendor.id, party));
    for (const r of results) expect((r as any).ok, JSON.stringify(r)).toBe(false);
    expect((await db().getById("journal_entries", entry.id)).reversed_by_entry_id).toBeNull();
    expect((await db().getById("vendors", vendor.id)).name).not.toBe("Hijacked vendor");
  });

  test("your own records cannot be wired to another tenant's ids", async () => {
    await as(W.attacker, W.other.id);
    const foreignAccount = await db().findOne("chart_of_accounts", [["business_id", "eq", A_()], ["code", "eq", "6500"]]);
    const party = new FormData();
    party.set("name", "My vendor");
    party.set("default_account_id", foreignAccount.id);
    const r = await A.acct.savePartyAction("vendors", null, party);
    expect(r.ok).toBe(false);
    const foreignUser = W.owner.id;
    const task = new FormData();
    Object.entries({ title: "Pay GST", category: "gst", dueDate: TODAY, reminderDays: "3", assignee: `user:${foreignUser}` }).forEach(([k, v]) => task.set(k, v));
    expect((await A.comp.createTaskAction(task)).ok).toBe(false);
    const own = await db().findOne("chart_of_accounts", [["business_id", "eq", W.other.id], ["code", "eq", "1010"]]);
    const entry = await run(() => A.acct.createEntryAction({ entryDate: TODAY, description: "x", mode: "draft", lines: [{ account_id: foreignAccount.id, debit: 1, credit: 0 }, { account_id: own.id, debit: 0, credit: 1 }] }));
    expect((entry as any).ok).toBe(false);
  });

  test("the report export only ever contains your own business", async () => {
    await as(W.attacker, A_());
    const res = await A.exportRoute.GET(new A.next.NextRequest("http://localhost/api/reports/export?type=payables"));
    const csv = await res.text();
    expect(csv).toContain("Other Co Pvt Ltd");
    expect(csv).not.toContain("Owner Co Pvt Ltd");
    expect(csv).not.toContain("Deccan Supplies");
  });
});

// =====================================================================
describe("8. CA firm access levels", () => {
  beforeAll(async () => {
    W.ca = await signup("partner@cafirm.test", "Priya Partner");
    const fd = new FormData();
    Object.entries({ firm_name: "QA & Co", firm_email: "partner@cafirm.test" }).forEach(([k, v]) => fd.set(k, v));
    await as(W.ca);
    expect(await run(() => A.business.createFirmAction(fd))).toMatchObject({ redirect: "/ca-portal" });
    W.firm = await db().findOne("ca_firms", [["name", "eq", "QA & Co"]]);
  });

  test("a CA sees nothing until the business approves, and can't approve its own request", async () => {
    await as(W.ca);
    expect(await A.context.getBusinessContext()).toBeNull();
    const fd = new FormData();
    fd.set("email", "accounts@ownerco.test");
    fd.set("level", "full");
    const r1 = await A.ca.requestAccessAction(W.firm.id, fd);
    const fd2 = new FormData();
    fd2.set("email", "nobody@nowhere.test");
    fd2.set("level", "full");
    const r2 = await A.ca.requestAccessAction(W.firm.id, fd2);
    expect(r1.message).toBe(r2.message); // no account enumeration
    const access = await db().findOne("ca_client_access", [["ca_firm_id", "eq", W.firm.id]]);
    expect(access.status).toBe("requested");
    expect(await A.context.getBusinessContext()).toBeNull();
    expect((await A.business.respondCaAccessAction(access.id, "approve", "full")).ok).toBe(false);
    expect((await run(() => A.ca.openClientAction(W.biz.id))) as any).not.toHaveProperty("redirect", "/dashboard");
  });

  test("read access: can view, cannot upload or approve", async () => {
    await ownerCtx();
    const access = await db().findOne("ca_client_access", [["ca_firm_id", "eq", W.firm.id]]);
    expect((await A.business.respondCaAccessAction(access.id, "approve", "read")).ok).toBe(true);
    await as(W.ca, W.biz.id);
    const ctx = await A.context.getBusinessContext();
    expect(ctx.business.id).toBe(W.biz.id);
    expect(ctx.capabilities).toEqual(["view"]);
    expect((await upload([{ name: "ca.pdf", data: invoicePdf({ number: "CA-1" }) }])).status).toBe(403);
    const pending = await db().findOne("journal_entries", [["business_id", "eq", W.biz.id], ["status", "eq", "pending_approval"]]);
    if (pending) expect((await A.ca.caApproveEntryAction(W.biz.id, pending.id)).ok).toBe(false);
    const req = new FormData();
    Object.entries({ businessId: W.biz.id, title: "Send invoices" }).forEach(([k, v]) => req.set(k, v));
    expect((await A.ca.createDocumentRequestAction(W.firm.id, req)).ok).toBe(true); // asking is allowed
  });

  test("full access: bookkeeping yes, business settings no; revoke cuts access immediately", async () => {
    await ownerCtx();
    const access = await db().findOne("ca_client_access", [["ca_firm_id", "eq", W.firm.id]]);
    await A.business.respondCaAccessAction(access.id, "revoke");
    expect((await A.business.respondCaAccessAction(access.id, "approve", "full")).ok).toBe(true);
    await as(W.ca, W.biz.id);
    expect((await upload([{ name: "ca-full.pdf", data: invoicePdf({ number: "CA-2" }) }])).body.results[0].ok).toBe(true);
    const fd = new FormData();
    fd.set("name", "CA renamed it");
    expect((await A.business.updateBusinessAction(fd)).ok).toBe(false);
    expect((await run(() => A.business.resetDemoAction())) as any).toMatchObject({ ok: false });
    await ownerCtx();
    await A.business.respondCaAccessAction(access.id, "revoke");
    await as(W.ca, W.biz.id);
    expect(await A.context.getBusinessContext()).toBeNull();
    expect((await upload([{ name: "ca-revoked.pdf", data: invoicePdf({ number: "CA-3" }) }])).status).toBe(403);
  });

  test("a CA can't request documents from, or approve entries of, a business without access", async () => {
    await as(W.ca);
    const req = new FormData();
    Object.entries({ businessId: W.other.id, title: "Send invoices" }).forEach(([k, v]) => req.set(k, v));
    expect((await A.ca.createDocumentRequestAction(W.firm.id, req)).ok).toBe(false);
    const entry = await db().findOne("journal_entries", [["business_id", "eq", W.other.id]]);
    if (entry) expect((await A.ca.caApproveEntryAction(W.other.id, entry.id)).ok).toBe(false);
    // Non-members can't act for the firm.
    await as(W.attacker);
    const inv = new FormData();
    inv.set("email", "mole@qa.test");
    inv.set("role", "firm_admin");
    expect((await A.ca.inviteFirmMemberAction(W.firm.id, inv)).ok).toBe(false);
  });
});

// =====================================================================
describe("9. more hostile input", () => {
  test("a photo with no OCR provider needs manual entry before it can be approved", async () => {
    await ownerCtx();
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    const r = await upload([{ name: "receipt-photo.png", data: png, type: "image/png" }]);
    const id = r.body.results[0].id;
    const doc = await db().getById("documents", id);
    expect(doc.extraction_method).toBe("manual");
    const acc = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "6400"]]))!;
    expect((await A.docs.approveDocumentAction(id, { accountId: acc.id, post: true, settlement: "paid", bankAccountId: null })).ok).toBe(false);
    const ex = (await db().findOne("extracted_document_data", [["document_id", "eq", id], ["is_current", "eq", true]])).data;
    const f = (value: unknown) => ({ value, confidence: 1 });
    const filled = { ...ex, doc_type: f("receipt"), seller_name: f("City Cabs"), invoice_number: f("CC-881"), invoice_date: f(TODAY), subtotal: f(400), cgst: f(0), sgst: f(0), igst: f(0), total_tax: f(0), grand_total: f(400) };
    expect((await A.docs.saveExtractionAction(id, filled)).ok).toBe(true);
    const res = await A.docs.approveDocumentAction(id, { accountId: acc.id, post: true, settlement: "paid", bankAccountId: null });
    expect(res.ok, JSON.stringify(res)).toBe(true);
  });

  test("hostile file names are sanitised", async () => {
    await ownerCtx();
    const r = await upload([{ name: "../../<script>alert(1)</script>.pdf", data: invoicePdf({ number: "XSS-1" }) }]);
    const doc = await db().getById("documents", r.body.results[0].id);
    expect(doc.file_name).not.toMatch(/[<>/]/);
    expect(doc.storage_path.startsWith(`${W.biz.id}/`)).toBe(true);
  });

  test("CSV exports neutralise spreadsheet formulas in names", async () => {
    await ownerCtx();
    const fd = new FormData();
    fd.set("name", '=HYPERLINK("http://evil.test","click")');
    expect((await A.acct.savePartyAction("vendors", null, fd)).ok).toBe(true);
    const r = await upload([{ name: "formula.pdf", data: invoicePdf({ seller: '=HYPERLINK("http://evil.test","click")', sellerGstin: null, number: "F-1", rate: 100 }) }]);
    const acc = (await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "6500"]]))!;
    await A.docs.approveDocumentAction(r.body.results[0].id, { accountId: acc.id, post: true, settlement: "credit", bankAccountId: null });
    const res = await A.exportRoute.GET(new A.next.NextRequest("http://localhost/api/reports/export?type=payables"));
    const csv = await res.text();
    expect(csv).not.toMatch(/(^|,)"?=HYPERLINK/m);
  });
});
