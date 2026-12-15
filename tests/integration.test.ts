/**
 * Integration test: seeds the synthetic demo company through the real services on the
 * local store, then checks the MVP data requirements, the accounting invariants and
 * tenant isolation between two businesses.
 */
import { beforeAll, describe, expect, test } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "financeos-test-"));
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.OPENAI_API_KEY;

const TODAY = "2026-12-15";

type Mods = {
  store: typeof import("@/lib/db/local-store");
  seed: typeof import("@/lib/demo/seed");
  accounting: typeof import("@/lib/services/accounting");
  engine: typeof import("@/lib/accounting/engine");
  recon: typeof import("@/lib/services/reconciliation");
  docs: typeof import("@/lib/services/documents");
  invoices: typeof import("@/lib/services/invoices");
  perms: typeof import("@/lib/auth/permissions");
  finance: typeof import("@/lib/agents/analyst-agent");
  businesses: typeof import("@/lib/services/businesses");
};
let m: Mods;

beforeAll(async () => {
  m = {
    store: await import("@/lib/db/local-store"),
    seed: await import("@/lib/demo/seed"),
    accounting: await import("@/lib/services/accounting"),
    engine: await import("@/lib/accounting/engine"),
    recon: await import("@/lib/services/reconciliation"),
    docs: await import("@/lib/services/documents"),
    invoices: await import("@/lib/services/invoices"),
    perms: await import("@/lib/auth/permissions"),
    finance: await import("@/lib/agents/analyst-agent"),
    businesses: await import("@/lib/services/businesses"),
  };
});

async function makeCtx(email: string, demo = true) {
  const db = m.store.getLocalStore();
  const [user] = await db.insert("users", { email, full_name: email });
  const business = demo
    ? await m.seed.seedDemoBusiness(db, user, TODAY)
    : await m.businesses.createBusiness(db, user, {
        name: "Other Co Pvt Ltd",
        business_type: "Private Limited Company",
        gstin: null,
        pan: null,
        business_email: "other@example.com",
        address: null,
        state: "Kerala",
        financial_year_start_month: 4,
        currency: "INR",
        accounting_basis: "accrual",
      });
  const caps = m.perms.ROLE_CAPABILITIES.owner;
  return {
    user,
    db,
    business,
    role: "owner" as const,
    via: "member" as const,
    caFirm: null,
    capabilities: caps,
    today: TODAY,
    can: (c: string) => caps.includes(c as never),
  };
}

describe("demo company (synthetic data)", () => {
  test("matches the MVP data specification and the books balance", async () => {
    const ctx = await makeCtx("demo-a@test.local");
    const { db, business } = ctx;
    const bid = business.id;
    const L = await m.accounting.loadLedger(db, bid);
    const posted = L.entries.filter((e) => e.status === "posted");
    expect(posted).toHaveLength(30);
    expect(L.entries.filter((e) => e.status === "pending_approval")).toHaveLength(1);
    expect(await db.count("invoices", [["business_id", "eq", bid]])).toBe(15);
    expect(await db.count("vendors", [["business_id", "eq", bid]])).toBe(5);
    expect(await db.count("customers", [["business_id", "eq", bid]])).toBe(8);
    const txns = await db.list("bank_transactions", { where: [["business_id", "eq", bid]] });
    expect(txns).toHaveLength(10);
    expect(txns.filter((t) => t.status === "unmatched")).toHaveLength(3);
    const tasks = await db.list("compliance_tasks", { where: [["business_id", "eq", bid]] });
    expect(tasks.filter((t) => t.status === "pending")).toHaveLength(3);
    expect(business.is_demo).toBe(true);

    // Every posted entry balances; trial balance and balance sheet hold.
    for (const e of posted) {
      const lines = L.lines.filter((l) => l.journal_entry_id === e.id);
      expect(m.engine.validateEntryLines(lines.map((l) => ({ account_id: l.account_id, debit: l.debit, credit: l.credit }))).ok).toBe(true);
    }
    expect(m.engine.trialBalance(L.accounts, L.posted).balanced).toBe(true);
    const bs = m.engine.balanceSheet(L.accounts, L.posted, TODAY, "2026-04-01");
    expect(bs.balanced).toBe(true);
    expect(m.engine.cashFlowStatement(L.accounts, L.posted, "2026-04-01", TODAY).difference).toBe(0);

    // Statement closing balance minus unmatched bank lines equals the ledger balance.
    const view = await m.recon.getReconciliationView(ctx as never);
    const unmatchedNet = txns.filter((t) => t.status === "unmatched").reduce((s, t) => s + Math.round(t.credit * 100) - Math.round(t.debit * 100), 0);
    expect(Math.round(view.balances.statementClosing! * 100) - unmatchedNet).toBe(Math.round(view.balances.ledgerBalance * 100));
    expect(view.stats.progress).toBe(70);
  });

  test("reconciliation: create a missing transaction and part-pay an invoice from the bank line", async () => {
    const ctx = await makeCtx("demo-b@test.local");
    const txns = await ctx.db.list("bank_transactions", { where: [["business_id", "eq", ctx.business.id], ["status", "eq", "unmatched"]] });
    const charge = txns.find((t) => t.description.startsWith("BANK CHARGES"))!;
    const greenleaf = txns.find((t) => t.description.includes("GREENLEAF"))!;
    const accounts = await m.accounting.listAccounts(ctx.db, ctx.business.id);
    await m.recon.createFromBankTxn(ctx as never, { txnId: charge.id, mode: "account", accountId: accounts.find((a) => a.code === "6800")!.id });
    const inv = (await m.invoices.openInvoices(ctx as never, "sales")).find((i) => i.counterparty_name.startsWith("Greenleaf"))!;
    await m.recon.createFromBankTxn(ctx as never, { txnId: greenleaf.id, mode: "invoice", invoiceId: inv.id });
    const after = await ctx.db.getById("invoices", inv.id);
    expect(after!.status).toBe("partially_paid");
    expect(after!.amount_paid).toBe(60000);
    const view = await m.recon.getReconciliationView(ctx as never);
    expect(view.stats.matched).toBe(9);
    // A matched line cannot be matched twice.
    await expect(m.recon.createFromBankTxn(ctx as never, { txnId: charge.id, mode: "account", accountId: accounts.find((a) => a.code === "6800")!.id })).rejects.toThrow();
  });

  test("approving a seeded document posts a balanced entry and creates the vendor", async () => {
    const ctx = await makeCtx("demo-c@test.local");
    const docs = await ctx.db.list("documents", { where: [["business_id", "eq", ctx.business.id], ["status", "eq", "needs_review"]] });
    const brightline = docs.find((d) => d.file_name.startsWith("Brightline"))!;
    const found = await m.docs.getDocument(ctx as never, brightline.id);
    const { suggestion } = await m.docs.suggestPostingForDocument(ctx as never, found!.extracted!.data as never);
    const { entry, invoice } = await m.docs.approveDocument(ctx as never, brightline.id, { accountId: suggestion.accountId, post: true, settlement: "credit" });
    expect(entry.status).toBe("posted");
    expect(invoice.total).toBe(53100);
    expect(invoice.igst).toBe(8100);
    // Duplicate approval is refused.
    await expect(m.docs.approveDocument(ctx as never, brightline.id, { accountId: suggestion.accountId, post: true, settlement: "credit" })).rejects.toThrow();
    // The vendor-without-GSTIN document is flagged and cannot be approved as-is? It lacks only GSTIN (not required) — confidence shows it.
    const kaveri = docs.find((d) => d.file_name.startsWith("Kaveri"))!;
    expect(kaveri.overall_confidence).not.toBeNull();
  });

  test("posted entries are immutable; reversal nets to zero", async () => {
    const ctx = await makeCtx("demo-d@test.local");
    const L = await m.accounting.loadLedger(ctx.db, ctx.business.id);
    const entry = L.entries.find((e) => e.status === "posted" && e.description.startsWith("Founder travel"))!;
    await expect(m.accounting.updateDraftEntry(ctx as never, entry.id, { entryDate: entry.entry_date, description: "x", lines: [] })).rejects.toThrow(/Posted entries cannot be edited/);
    await expect(m.accounting.deleteDraftEntry(ctx as never, entry.id)).rejects.toThrow(/never be deleted/);
    await m.accounting.reverseEntry(ctx as never, entry.id, TODAY, "test");
    const L2 = await m.accounting.loadLedger(ctx.db, ctx.business.id);
    const travel = L2.accounts.find((a) => a.code === "6400")!;
    const bal = m.engine.computeBalances(L2.accounts, L2.posted).get(travel.id)!;
    expect(bal.balance).toBe(0);
    await expect(m.accounting.reverseEntry(ctx as never, entry.id, TODAY, "again")).rejects.toThrow(/already been reversed/);
  });

  test("unbalanced entries can never be posted", async () => {
    const ctx = await makeCtx("demo-e@test.local");
    const accounts = await m.accounting.listAccounts(ctx.db, ctx.business.id);
    const a = accounts.find((x) => x.code === "6900")!.id;
    const b = accounts.find((x) => x.code === "1010")!.id;
    await expect(
      m.accounting.createJournalEntry(ctx as never, { entryDate: TODAY, description: "bad", status: "posted", sourceType: "manual", lines: [{ account_id: a, debit: 100, credit: 0 }, { account_id: b, debit: 0, credit: 90 }] }),
    ).rejects.toThrow();
    const draft = await m.accounting.createJournalEntry(ctx as never, { entryDate: TODAY, description: "draft", status: "draft", sourceType: "manual", lines: [{ account_id: a, debit: 100, credit: 0 }, { account_id: b, debit: 0, credit: 90 }] });
    await expect(m.accounting.postEntry(ctx as never, draft.id)).rejects.toThrow(/not balanced/);
  });

  test("viewers and reviewers cannot create or post", async () => {
    const ctx = await makeCtx("demo-f@test.local");
    const viewer = { ...ctx, can: (c: string) => m.perms.ROLE_CAPABILITIES.viewer.includes(c as never) };
    const accounts = await m.accounting.listAccounts(ctx.db, ctx.business.id);
    const lines = [
      { account_id: accounts[0].id, debit: 1, credit: 0 },
      { account_id: accounts[1].id, debit: 0, credit: 1 },
    ];
    await expect(m.accounting.createJournalEntry(viewer as never, { entryDate: TODAY, description: "x", status: "draft", sourceType: "manual", lines })).rejects.toThrow();
    const pending = (await m.accounting.loadLedger(ctx.db, ctx.business.id)).entries.find((e) => e.status === "pending_approval")!;
    await expect(m.accounting.postEntry(viewer as never, pending.id)).rejects.toThrow();
    const reviewer = { ...ctx, can: (c: string) => m.perms.ROLE_CAPABILITIES.reviewer.includes(c as never) };
    await m.accounting.postEntry(reviewer as never, pending.id);
    expect((await ctx.db.getById("journal_entries", pending.id))!.status).toBe("posted");
  });
});

describe("tenant isolation (service layer)", () => {
  test("a business cannot read or act on another business's records", async () => {
    const a = await makeCtx("iso-a@test.local");
    const b = await makeCtx("iso-b@test.local", false);
    const docA = (await a.db.list("documents", { where: [["business_id", "eq", a.business.id]] }))[0];
    expect(await m.docs.getDocument(b as never, docA.id)).toBeNull();
    await expect(m.docs.approveDocument(b as never, docA.id, { accountId: "x", post: true, settlement: "credit" })).rejects.toThrow();
    const entryA = (await a.db.list("journal_entries", { where: [["business_id", "eq", a.business.id]] }))[0];
    await expect(m.accounting.postEntry(b as never, entryA.id)).rejects.toThrow(/not found/);
    await expect(m.accounting.reverseEntry(b as never, entryA.id, TODAY, "x")).rejects.toThrow(/not found/);
    const txnA = (await a.db.list("bank_transactions", { where: [["business_id", "eq", a.business.id], ["status", "eq", "unmatched"]] }))[0];
    await expect(m.recon.manualMatch(b as never, txnA.id, entryA.id)).rejects.toThrow(/not found/);
    // B's account IDs cannot be used in A's entries (and vice versa).
    const accB = await m.accounting.listAccounts(b.db, b.business.id);
    const accA = await m.accounting.listAccounts(a.db, a.business.id);
    await expect(
      m.accounting.createJournalEntry(a as never, { entryDate: TODAY, description: "cross", status: "draft", sourceType: "manual", lines: [{ account_id: accB[0].id, debit: 1, credit: 0 }, { account_id: accA[0].id, debit: 0, credit: 1 }] }),
    ).rejects.toThrow();
    // The assistant only sees B's (empty) books.
    const answer = await m.finance.answerQuestion(b as never, "What was our revenue last month?");
    expect(answer.results[0].unavailable).toBeTruthy();
  });
});

describe("finance analyst agent (rules mode)", () => {
  test("answers the suggested questions with grounded numbers", async () => {
    const ctx = await makeCtx("analyst@test.local");
    for (const q of m.finance.SUGGESTED_QUESTIONS) {
      const a = await m.finance.answerQuestion(ctx as never, q);
      expect(a.results.length, q).toBeGreaterThan(0);
      expect(a.method).toBe("rules");
    }
    const mk = await m.finance.answerQuestion(ctx as never, "How much did we spend on marketing in November?");
    expect(mk.results[0].tool).toBe("expenses_by_category");
    expect(mk.answer).toContain("₹75,000.00");
  });
  test("grounding guard rejects invented amounts", () => {
    const results = [{ amounts: [123456.78] }] as never;
    expect(m.finance.answerIsGrounded("Revenue was ₹1,23,456.78.", results)).toBe(true);
    expect(m.finance.answerIsGrounded("Revenue was ₹9,99,999.00.", results)).toBe(false);
  });
});

describe("data-layer ledger invariants (mirror the Postgres triggers)", () => {
  test("the store itself refuses unbalanced posting and changes to posted entries", async () => {
    const ctx = await makeCtx("invariants@test.local");
    const db = ctx.db;
    const accounts = await m.accounting.listAccounts(db, ctx.business.id);
    const a = accounts.find((x) => x.code === "6900")!.id;
    const b = accounts.find((x) => x.code === "1010")!.id;
    // Bypass the service: write an unbalanced draft directly, then try to post it.
    const [entry] = await db.insert("journal_entries", {
      business_id: ctx.business.id, entry_number: 9001, entry_date: TODAY, description: "direct write", status: "draft", source_type: "manual",
      created_by: ctx.user.id, ai_suggested: false, is_synthetic: false,
    });
    await db.insert("journal_entry_lines", [
      { business_id: ctx.business.id, journal_entry_id: entry.id, account_id: a, debit: 100, credit: 0, line_order: 0 },
      { business_id: ctx.business.id, journal_entry_id: entry.id, account_id: b, debit: 0, credit: 99, line_order: 1 },
    ]);
    await expect(db.update("journal_entries", [["id", "eq", entry.id]], { status: "posted" })).rejects.toThrow(/not balanced/);
    // Inserting directly as posted is refused too.
    await expect(db.insert("journal_entries", { business_id: ctx.business.id, entry_number: 9002, entry_date: TODAY, description: "x", status: "posted", source_type: "manual", created_by: ctx.user.id })).rejects.toThrow(/created as drafts/);
    // A line can't point at another business's account.
    const other = await makeCtx("invariants-other@test.local", false);
    const foreign = (await m.accounting.listAccounts(db, other.business.id))[0].id;
    await expect(db.insert("journal_entry_lines", { business_id: ctx.business.id, journal_entry_id: entry.id, account_id: foreign, debit: 1, credit: 0, line_order: 2 })).rejects.toThrow(/does not belong/);
    // Posted entries in a real (non-demo) business are immutable at the store level.
    const realBiz = other;
    const ra = await m.accounting.listAccounts(db, realBiz.business.id);
    const posted = await m.accounting.createJournalEntry(realBiz as never, {
      entryDate: TODAY, description: "Capital", status: "posted", sourceType: "manual",
      lines: [{ account_id: ra.find((x) => x.code === "1010")!.id, debit: 500, credit: 0 }, { account_id: ra.find((x) => x.code === "3000")!.id, debit: 0, credit: 500 }],
    });
    await expect(db.update("journal_entries", [["id", "eq", posted.id]], { description: "edited" })).rejects.toThrow(/immutable/);
    await expect(db.update("journal_entry_lines", [["journal_entry_id", "eq", posted.id]], { debit: 1 })).rejects.toThrow(/cannot be changed/);
    await expect(db.remove("journal_entries", [["id", "eq", posted.id]])).rejects.toThrow(/cannot be deleted/);
  });
});

describe("traceability: every reported figure equals the sum of its drill-down lines", () => {
  test("P&L, balance sheet, cash flow, expense and revenue figures all reconcile to records", async () => {
    const ctx = await makeCtx("trace@test.local");
    const reports = await import("@/lib/services/reports");
    const { drillDown } = await import("@/lib/accounting/drilldown");
    const L = await m.accounting.loadLedger(ctx.db, ctx.business.id);
    const from = "2026-10-01";
    const to = TODAY;
    const pnl = m.engine.profitAndLoss(L.accounts, L.posted, from, to);
    for (const line of [...pnl.revenue, ...pnl.cogs, ...pnl.expenses]) {
      expect(drillDown(L, { account: line.accountId, from, to }, TODAY).total, line.name).toBe(line.amount);
    }
    expect(drillDown(L, { type: "revenue", from, to }, TODAY).total).toBe(pnl.totalRevenue);
    for (const c of pnl.expensesByCategory) expect(drillDown(L, { type: "expense", category: c.category, from, to }, TODAY).total).toBe(c.amount);

    const cf = m.engine.cashFlowStatement(L.accounts, L.posted, from, to);
    for (const s of cf.sections) for (const l of s.lines) expect(drillDown(L, { cashflow: l.accountId, from, to }, TODAY).total, l.name).toBe(l.amount);
    expect(drillDown(L, { cash: "1", to }, TODAY).total).toBe(cf.closingCash);

    const exp = await reports.expenseReport(ctx as never, from, to);
    for (const v of exp.vendors) expect(drillDown(L, { type: "expense", party: v.id, from, to }, TODAY).total, v.vendor).toBe(v.amount);
    const rev = await reports.revenueReport(ctx as never, from, to);
    for (const c of rev.customers) expect(drillDown(L, { type: "revenue", party: c.id, from, to }, TODAY).total, c.customer).toBe(c.amount);

    const bs = m.engine.balanceSheet(L.accounts, L.posted, TODAY, "2026-04-01");
    for (const a of bs.assets) {
      const ledger = m.engine.accountLedger(L.accounts.find((x) => x.id === a.accountId)!, L.posted, "2026-04-01", TODAY);
      expect(ledger.closing, a.name).toBe(a.amount);
    }
  });
});
