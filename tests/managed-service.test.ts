/**
 * MANAGED SERVICE — the 18-step acceptance flow and isolation checks, driven through the real
 * server actions as real users (admin, operators, owners, two CA firms) on the local store.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "financeos-ms-"));
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.OPENAI_API_KEY;
process.env.PLATFORM_ADMIN_EMAILS = "admin@financeos.test";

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
let A: any;
beforeAll(async () => {
  A = {
    auth: await import("@/app/actions/auth"),
    business: await import("@/app/actions/business"),
    docs: await import("@/app/actions/documents"),
    acct: await import("@/app/actions/accounting"),
    recon: await import("@/app/actions/reconciliation"),
    service: await import("@/app/actions/service"),
    close: await import("@/app/actions/close"),
    reviews: await import("@/app/actions/reviews"),
    tax: await import("@/app/actions/tax"),
    upload: await import("@/app/api/documents/route"),
    store: await import("@/lib/db/local-store"),
    session: await import("@/lib/auth/local-session"),
    pdf: await import("@/lib/pdf-writer"),
    gst: await import("@/lib/gst"),
    context: await import("@/lib/auth/context"),
    engagements: await import("@/lib/services/engagements"),
    taxSvc: await import("@/lib/services/tax"),
    closeSvc: await import("@/lib/services/close"),
    reports: await import("@/lib/services/reports"),
    staff: await import("@/lib/auth/staff"),
    next: await import("next/server"),
  };
});

const db = () => A.store.getLocalStore();
const TODAY = new Date().toISOString().slice(0, 10);
// Work in the previous calendar month so it can be closed.
const PREV = (() => {
  const [y, m] = TODAY.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
})();
const D = (day: number) => `${PREV}-${String(day).padStart(2, "0")}`;
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

async function run<T>(fn: () => Promise<T>): Promise<any> {
  try {
    return await fn();
  } catch (e: any) {
    if (String(e?.digest).startsWith("NEXT_REDIRECT")) return { redirect: String(e.digest).split(";")[2] };
    throw e;
  }
}
async function signup(email: string, name: string) {
  jar.clear();
  ip++;
  const fd = new FormData();
  fd.set("fullName", name);
  fd.set("email", email);
  fd.set("password", "QaTestPass-2026");
  expect(await run(() => A.auth.signupAction(null, fd)), `signup ${email}`).toHaveProperty("redirect");
  return (await db().findOne("users", [["email", "eq", email]]))!;
}
async function as(user: { id: string }, businessId?: string) {
  jar.clear();
  jar.set("fos_session", await A.session.signLocalSession(user.id));
  if (businessId) jar.set("fos_business", businessId);
}
const form = (o: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, v);
  return fd;
};
async function upload(files: { name: string; data: Buffer | string; type?: string }[], opts: Record<string, string> = {}) {
  const fd = new FormData();
  for (const f of files) fd.append("files", new File([typeof f.data === "string" ? Buffer.from(f.data) : new Uint8Array(f.data)], f.name, { type: f.type ?? "application/pdf" }));
  for (const [k, v] of Object.entries(opts)) fd.set(k, v);
  const res = await A.upload.POST(new A.next.NextRequest("http://localhost/api/documents", { method: "POST", body: fd }));
  return { status: res.status, body: await res.json() };
}
const audits = async (businessId: string) => (await db().list("audit_logs", { where: [["business_id", "eq", businessId]] })).map((a: any) => a.action);

const W: any = {};

beforeAll(async () => {
  W.admin = await signup("admin@financeos.test", "Ada Admin");
  W.operator = await signup("ops@financeos.test", "Omar Operator");
  W.operator2 = await signup("ops2@financeos.test", "Other Operator");
  W.ca1 = await signup("partner@alpha-ca.test", "Alpha Partner");
  W.ca2 = await signup("partner@beta-ca.test", "Beta Partner");
  for (const [u, name] of [
    [W.ca1, "Alpha CA"],
    [W.ca2, "Beta CA"],
  ] as const) {
    await as(u);
    expect(await run(() => A.business.createFirmAction(form({ firm_name: name, firm_email: u.email })))).toMatchObject({ redirect: "/ca-portal" });
  }
  W.firm1 = await db().findOne("ca_firms", [["name", "eq", "Alpha CA"]]);
  W.firm2 = await db().findOne("ca_firms", [["name", "eq", "Beta CA"]]);
  // Partner status is a FinanceOS contract decision recorded by the platform (no self-service).
  await db().update("ca_firms", [["id", "in", [W.firm1.id, W.firm2.id]]], { is_partner: true });

  // The first admin is bootstrapped from PLATFORM_ADMIN_EMAILS; they add the operators.
  await as(W.admin);
  expect((await A.service.inviteStaffAction(form({ email: W.operator.email, full_name: "Omar", role: "operator" }))).ok).toBe(true);
  expect((await A.service.inviteStaffAction(form({ email: W.operator2.email, full_name: "Other", role: "operator" }))).ok).toBe(true);
  W.plans = await A.engagements.ensureDefaultPlans(db());
});

// =====================================================================
describe("acceptance flow (18 steps)", () => {
  test("1–2. admin creates a client, assigns an operator and a CA firm", async () => {
    await as(W.admin);
    const growth = W.plans.find((p: any) => p.close_requires_ca_review) ?? W.plans[0];
    const r = await run(() =>
      A.service.createClientAction(
        form({
          name: "Kestrel Traders Pvt Ltd",
          business_type: "Private Limited Company",
          business_email: "accounts@kestrel.test",
          gstin: A.gst.makeGstin("29", "AABCK1234D"),
          state: "Karnataka",
          financial_year_start_month: "4",
          accounting_basis: "accrual",
          plan_id: growth.id,
          start_date: D(1),
          operator_user_id: W.operator.id,
          ca_firm_id: W.firm1.id,
          owner_email: "owner@kestrel.test",
          owner_name: "Kiran Owner",
        }),
      ),
    );
    W.biz = await db().findOne("businesses", [["name", "eq", "Kestrel Traders Pvt Ltd"]]);
    expect(r).toEqual({ redirect: `/clients/${W.biz.id}?created=1` });
    const eng = await db().findOne("service_engagements", [["business_id", "eq", W.biz.id]]);
    expect(eng.assigned_operator_id).toBe(W.operator.id);
    expect(eng.assigned_ca_firm_id).toBe(W.firm1.id);
    // The admin is not a member of the client business.
    expect(await db().count("business_members", [["business_id", "eq", W.biz.id], ["user_id", "eq", W.admin.id]])).toBe(0);
    expect(await db().count("onboarding_items", [["business_id", "eq", W.biz.id]])).toBe(11);
    // CA assignment creates a review-level grant the owner can see and revoke.
    const grant = await db().findOne("ca_client_access", [["business_id", "eq", W.biz.id], ["ca_firm_id", "eq", W.firm1.id]]);
    expect(grant).toMatchObject({ status: "active", access_level: "review" });

    // A second client served by another operator and the other CA firm.
    await run(() =>
      A.service.createClientAction(
        form({ name: "Heron Foods LLP", business_type: "LLP", business_email: "accounts@heron.test", state: "Kerala", plan_id: W.plans[0].id, start_date: D(1), operator_user_id: W.operator2.id, ca_firm_id: W.firm2.id, owner_email: "owner@heron.test", owner_name: "Hema" }),
      ),
    );
    W.biz2 = await db().findOne("businesses", [["name", "eq", "Heron Foods LLP"]]);
    // Owners accept their invitations by signing up with the invited email.
    W.owner = await signup("owner@kestrel.test", "Kiran Owner");
    W.owner2 = await signup("owner@heron.test", "Hema Owner");
    expect(await db().findOne("business_members", [["business_id", "eq", W.biz.id], ["user_id", "eq", W.owner.id]])).toMatchObject({ role: "owner", status: "active" });
  });

  test("3–6. owner uploads an invoice; operator approves the extraction; a balanced draft entry is approved", async () => {
    await as(W.owner, W.biz.id);
    const pdf = A.pdf.renderInvoicePdf({
      seller: { name: "Deccan Supplies Pvt Ltd", address: "Bengaluru", gstin: A.gst.makeGstin("29", "AAICD1111K") },
      buyer: { name: "Kestrel Traders Pvt Ltd", address: "Bengaluru", gstin: W.biz.gstin },
      number: "DS/2001",
      date: dmy(D(5)),
      placeOfSupply: "Karnataka",
      items: [{ description: "Packing material", hsn: "4819", qty: 1, rate: 10000 }],
      taxMode: "intra",
      taxRate: 18,
    }).pdf as Buffer;
    const up = await upload([{ name: "ds-2001.pdf", data: pdf }]);
    expect(up.body.results[0].ok).toBe(true);
    W.docId = up.body.results[0].id;

    await as(W.operator, W.biz.id);
    const acc = await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "5000"]]);
    const res = await A.docs.approveDocumentAction(W.docId, { accountId: acc.id, post: false, settlement: "credit", bankAccountId: null });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    const entry = await db().getById("journal_entries", res.data.entryId);
    expect(entry.status).not.toBe("posted");
    const lines = await db().list("journal_entry_lines", { where: [["journal_entry_id", "eq", entry.id]] });
    const sum = (k: string) => lines.reduce((s: number, l: any) => s + Math.round(Number(l[k]) * 100), 0);
    expect(sum("debit")).toBe(sum("credit"));
    expect(sum("debit")).toBe(1180000);

    const posted = await A.acct.postEntryAction(entry.id);
    expect(posted.ok, JSON.stringify(posted)).toBe(true);
    expect((await db().getById("journal_entries", entry.id)).status).toBe("posted");
    W.entryId = entry.id;
  });

  test("7–8. bank statement import; a match is suggested and approved", async () => {
    // The operator records the vendor payment from the client's bank account.
    W.bank = (await db().list("bank_accounts", { where: [["business_id", "eq", W.biz.id]] }))[0];
    await as(W.operator, W.biz.id);
    const inv = await db().findOne("invoices", [["business_id", "eq", W.biz.id]]);
    const paid = await A.acct.recordPaymentAction(form({ invoiceId: inv.id, amount: "11800", paymentDate: D(20), bankAccountId: W.bank.id }));
    expect(paid.ok, JSON.stringify(paid)).toBe(true);
    const csv = `Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance\n${dmy(D(2))},CAPITAL INTRODUCED,UTR1,,50000.00,50000.00\n${dmy(D(20))},NEFT DR-DECCAN SUPPLIES PVT LTD DS/2001,UTR2,11800.00,,38200.00\n`;
    const r = await upload([{ name: "kestrel-bank.csv", data: csv, type: "text/csv" }], { hintedType: "bank_statement", bankAccountId: W.bank.id });
    expect(r.body.results[0].ok, JSON.stringify(r.body)).toBe(true);
    const bank = W.bank;
    expect((await A.recon.runMatchingAction(bank.id)).ok).toBe(true);
    const out = (await db().list("bank_transactions", { where: [["business_id", "eq", W.biz.id]] })).find((t: any) => Number(t.debit) === 11800);
    const match = await db().findOne("reconciliation_matches", [["bank_transaction_id", "eq", out.id]]);
    expect(match, "a match should be suggested for the vendor payment").toBeTruthy();
    expect((await A.recon.confirmMatchAction(match.id)).ok).toBe(true);
    // Book the capital receipt so nothing is left unmatched.
    const inflow = (await db().list("bank_transactions", { where: [["business_id", "eq", W.biz.id]] })).find((t: any) => Number(t.credit) === 50000);
    const capital = await db().findOne("chart_of_accounts", [["business_id", "eq", W.biz.id], ["code", "eq", "3000"]]);
    expect((await A.recon.createFromBankAction({ txnId: inflow.id, mode: "account", accountId: capital.id })).ok).toBe(true);
    const left = (await db().list("bank_transactions", { where: [["business_id", "eq", W.biz.id]] })).filter((t: any) => t.status === "unmatched");
    expect(left).toHaveLength(0);
  });

  test("9–10. the close checklist updates and reports reflect the records", async () => {
    await as(W.operator, W.biz.id);
    const started = await A.close.startCloseAction(PREV);
    expect(started.ok, JSON.stringify(started)).toBe(true);
    W.closeId = started.data.id;
    const ctx = await A.context.requireActionContext("view");
    const ev = await A.closeSvc.evaluateClose(ctx, W.closeId);
    const state = (k: string) => ev.steps.find((s: any) => s.key === k).state;
    expect(state("bank_import"), JSON.stringify(ev.steps.find((s: any) => s.key === "bank_import").auto)).toBe("done");
    expect(state("bank_reconcile")).toBe("done");
    expect(state("unclassified")).toBe("done");
    const pnl = await A.reports.pnlReport(ctx, D(1), D(28), "none");
    expect(JSON.stringify(pnl.current)).toContain("10000");
  });

  test("11–14. tax info collected; the Tax Agent uses only an approved rule; CA approves", async () => {
    const taxYear = A.taxSvc.taxYearFor(D(5));
    await A.taxSvc.ensureRuleDrafts(taxYear, db());
    // Owner records a prior advance-tax payment.
    await as(W.owner, W.biz.id);
    const pay = await A.tax.recordTaxPaymentAction(form({ tax_year: taxYear, tax_type: "advance_tax", payment_date: D(3), amount: "5000", challan_reference: "CIN-TEST-1" }));
    expect(pay.ok, JSON.stringify(pay)).toBe(true);

    // Without an approved rule the estimate says "Professional review required" and gives no figure.
    await as(W.operator, W.biz.id);
    const inputs = { tax_year: taxYear, entity_category: "domestic_company", regime: "company_normal", profit_basis: "annualised_books", other_income: "0", prior_year_tax: "250000", turnover: "12000000" };
    const blocked = await run(() => A.tax.createEstimateAction(form(inputs)));
    expect(blocked.redirect).toMatch(/^\/compliance\/tax\//);
    const draft = await db().getById("tax_estimates", blocked.redirect.split("/").pop());
    expect(draft.result.status).toBe("professional_review_required");
    expect(draft.result.reasons.join(" ")).toMatch(/not been approved by an authorised tax professional/);
    expect(draft.result).not.toHaveProperty("total_tax");
    // It can go to the CA for professional review, but the CA cannot approve an estimate with no computed figures.
    expect((await A.tax.submitEstimateAction(draft.id)).ok).toBe(true);
    const blockedReview = await db().findOne("review_requests", [["subject_id", "eq", draft.id]]);
    await as(W.ca1);
    const refuse = await A.reviews.decideReviewAction(W.biz.id, blockedReview.id, "approved", "");
    expect(refuse.ok).toBe(false);
    expect(refuse.error).toMatch(/requires professional review/);
    expect((await A.reviews.decideReviewAction(W.biz.id, blockedReview.id, "changes_requested", "Rule not yet approved — resubmit once it is.")).ok).toBe(true);

    // Operator / admin cannot approve rules; the partner CA can.
    const rule = (await db().list("tax_rule_versions", { where: [["tax_year", "eq", taxYear], ["entity_category", "eq", "domestic_company"]] })).find((r: any) => !r.scope_business_id && r.regime === "company_normal");
    const verify = form({ last_verified_on: TODAY, membership_no: "123456", note: "Checked against the Finance Act" });
    await as(W.operator);
    expect((await A.tax.decideRuleAction(rule.id, "approve", verify)).ok).toBe(false);
    await as(W.admin);
    expect((await A.tax.decideRuleAction(rule.id, "approve", verify)).ok).toBe(false);
    await as(W.ca1);
    const approved = await A.tax.decideRuleAction(rule.id, "approve", verify);
    expect(approved.ok, JSON.stringify(approved)).toBe(true);

    await as(W.operator, W.biz.id);
    const r = await run(() => A.tax.createEstimateAction(form(inputs)));
    W.estimateId = r.redirect.split("/").pop();
    const est = await db().getById("tax_estimates", W.estimateId);
    expect(est.status).toBe("draft");
    expect(est.rule_version_id).toBe(rule.id);
    expect(est.result.status, JSON.stringify(est.result)).toBe("computed");
    expect((await A.tax.submitEstimateAction(W.estimateId)).ok).toBe(true);
    const review = await db().findOne("review_requests", [["subject_id", "eq", W.estimateId]]);
    expect(review.ca_firm_id).toBe(W.firm1.id);
    W.reviewId = review.id;

    // The other CA firm cannot decide it; the owner cannot either.
    await as(W.ca2);
    expect((await A.reviews.decideReviewAction(W.biz.id, W.reviewId, "approved", "")).ok).toBe(false);
    await as(W.owner, W.biz.id);
    expect((await A.reviews.decideReviewAction(W.biz.id, W.reviewId, "approved", "")).ok).toBe(false);

    await as(W.ca1);
    const ok = await A.reviews.decideReviewAction(W.biz.id, W.reviewId, "approved", "Workings agree with the books.");
    expect(ok.ok, JSON.stringify(ok)).toBe(true);
    expect((await db().getById("tax_estimates", W.estimateId)).status).toBe("approved");
  });

  test("15–16. the customer sees the status; the month closes after CA review and is then locked", async () => {
    await as(W.owner, W.biz.id);
    const ctx = await A.context.requireActionContext("view");
    const est = await A.taxSvc.getEstimate(ctx, W.estimateId);
    expect(est.status).toBe("approved");

    await as(W.operator, W.biz.id);
    const close = await db().getById("monthly_closes", W.closeId);
    for (const t of await db().list("close_tasks", { where: [["close_id", "eq", close.id], ["check_type", "eq", "manual"]] })) {
      expect((await A.close.setCloseStepAction(t.id, true, "Checked")).ok).toBe(true);
    }
    const sub = await A.close.submitCloseAction(W.closeId);
    expect(sub.ok, JSON.stringify(sub)).toBe(true);
    // Can't close before the CA approves (when the plan requires it).
    const c = await db().getById("monthly_closes", W.closeId);
    if (c.requires_ca_review) {
      expect((await A.close.closeMonthAction(W.closeId)).ok).toBe(false);
      await as(W.ca1);
      expect((await A.reviews.decideReviewAction(W.biz.id, c.review_id, "approved", "Close reviewed.")).ok).toBe(true);
      await as(W.operator, W.biz.id);
    }
    const done = await A.close.closeMonthAction(W.closeId);
    expect(done.ok, JSON.stringify(done)).toBe(true);
    expect((await db().getById("monthly_closes", W.closeId)).status).toBe("closed");

    // Period lock: a new entry dated in the closed month cannot be posted.
    const accs = await db().list("chart_of_accounts", { where: [["business_id", "eq", W.biz.id], ["code", "in", ["6500", "1010"]]] });
    const line = (code: string, debit: number, credit: number) => ({ account_id: accs.find((a: any) => a.code === code).id, debit, credit });
    const late = await A.acct.createEntryAction({ entryDate: D(25), description: "Late expense", lines: [line("6500", 100, 0), line("1010", 0, 100)], mode: "posted" });
    expect(late.ok).toBe(false);
    expect(late.error).toMatch(/closed/i);
    // A draft can still be saved, but it cannot be posted into the closed month.
    const draft = await run(() => A.acct.createEntryAction({ entryDate: D(25), description: "Late expense", lines: [line("6500", 100, 0), line("1010", 0, 100)], mode: "draft" }));
    expect(draft.redirect).toMatch(/^\/accounting\/entries\//);
    const p = await A.acct.postEntryAction(draft.redirect.split("/").pop());
    expect(p.ok).toBe(false);
    expect(p.error).toMatch(/closed/i);
  });

  test("17–18. the audit log records every step", async () => {
    const actions = await audits(W.biz.id);
    for (const a of ["engagement.created", "document.uploaded", "document.approved", "journal_entry.posted", "reconciliation.match_confirmed", "close.started", "close.submitted", "close.closed", "tax_payment.recorded", "tax_estimate.prepared", "tax_estimate.submitted", "review.approved"]) {
      expect(actions, a).toContain(a);
    }
    expect(actions.some((a: string) => a.startsWith("reconciliation."))).toBe(true);
    const platform = (await db().list("audit_logs", { where: [["action", "eq", "tax_rule.approved"]] })).length;
    expect(platform).toBeGreaterThan(0);
  });
});

// =====================================================================
describe("isolation across businesses, operators and CA firms", () => {
  test("an operator only reaches clients assigned to them", async () => {
    await as(W.operator, W.biz2.id);
    const ctx = await A.context.getBusinessContext();
    expect(ctx?.business.id).not.toBe(W.biz2.id);
    expect((await A.service.createRequestAction(W.biz2.id, form({ title: "Bank statement please", type: "document" }))).ok).toBe(false);
    await as(W.operator2, W.biz2.id);
    expect((await A.service.createRequestAction(W.biz2.id, form({ title: "Bank statement please", type: "document" }))).ok).toBe(true);
  });

  test("a CA firm never sees another firm's clients", async () => {
    await as(W.ca2, W.biz.id);
    const ctx = await A.context.getBusinessContext();
    expect(ctx?.business.id).not.toBe(W.biz.id);
    expect((await A.reviews.commentReviewAction(W.biz.id, W.reviewId, form({ body: "peek" }))).ok).toBe(false);
    await as(W.ca1, W.biz2.id);
    expect((await A.context.getBusinessContext())?.business.id).not.toBe(W.biz2.id);
  });

  test("owners are confined to their own business and cannot act as staff", async () => {
    await as(W.owner2, W.biz.id);
    expect((await A.context.getBusinessContext())?.business.id).not.toBe(W.biz.id);
    await as(W.owner, W.biz.id);
    expect((await A.service.createRequestAction(W.biz.id, form({ title: "Self request", type: "document" }))).ok).toBe(false);
    expect((await run(() => A.service.createClientAction(form({ name: "Sneaky" })))).ok).toBe(false);
    expect((await A.service.inviteStaffAction(form({ email: "x@y.test", role: "admin" }))).ok).toBe(false);
  });

  test("operators cannot create clients or change engagements", async () => {
    await as(W.operator);
    expect((await run(() => A.service.createClientAction(form({ name: "Nope" })))).ok).toBe(false);
    expect((await A.service.updateEngagementAction(W.biz.id, form({ status: "ended" }))).ok).toBe(false);
  });

  test("demo-scoped staff never reach real client businesses", async () => {
    const demoAdmin = await signup("demo-admin@financeos.test", "Demo Admin");
    await db().insert("platform_staff", { user_id: demoAdmin.id, invited_email: demoAdmin.email, full_name: "Demo Admin", role: "admin", status: "active", scope: "demo", created_by: null });
    await as(demoAdmin, W.biz.id);
    expect((await A.context.getBusinessContext())?.business.id).not.toBe(W.biz.id);
    expect((await A.service.updateEngagementAction(W.biz.id, form({ status: "paused" }))).ok).toBe(false);
    expect((await db().findOne("service_engagements", [["business_id", "eq", W.biz.id]])).status).not.toBe("paused");
  });

  test("a disabled operator loses access immediately", async () => {
    await as(W.admin);
    const row = await db().findOne("platform_staff", [["user_id", "eq", W.operator2.id]]);
    expect((await A.service.setStaffStatusAction(row.id, "disabled")).ok).toBe(true);
    await as(W.operator2, W.biz2.id);
    expect((await A.context.getBusinessContext())?.business.id).not.toBe(W.biz2.id);
  });

  test("Tally / Zoho imports validate files and never post entries", async () => {
    await as(W.operator, W.biz.id);
    const before = await db().count("journal_entries", [["business_id", "eq", W.biz.id]]);
    const good = new File(["Particulars,Debit,Credit\nCash,1000,\nCapital,,1000\nGrand Total,1000,1000\n"], "tb.csv", { type: "text/csv" });
    const fd = new FormData();
    fd.set("adapter", "tally:trial_balance");
    fd.set("file", good);
    expect((await A.service.validateImportAction(fd)).message).toMatch(/Validated 2 rows/);
    const bad = new File(["Account,Debit,Credit\nCash,1000,\nCapital,,900\n"], "tb.csv", { type: "text/csv" });
    fd.set("adapter", "zoho_books:trial_balance");
    fd.set("file", bad);
    const r = await A.service.validateImportAction(fd);
    expect(r.message).toMatch(/issue/);
    const row = (await db().list("integration_imports", { where: [["business_id", "eq", W.biz.id]] })).find((x: any) => x.status === "failed");
    expect(row.errors.join(" ")).toMatch(/does not balance/);
    expect(await db().count("journal_entries", [["business_id", "eq", W.biz.id]])).toBe(before);
  });
});
