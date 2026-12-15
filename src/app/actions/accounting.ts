"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireActionContext } from "@/lib/auth/context";
import { runAction, type ActionResult } from "@/lib/actions";
import { validateEntryLines } from "@/lib/accounting/engine";
import { audit } from "@/lib/services/audit";
import {
  AccountingError,
  createAccount,
  createJournalEntry,
  deleteDraftEntry,
  postEntry,
  reclassifyLine,
  rejectEntry,
  reverseEntry,
  setAccountActive,
  updateDraftEntry,
} from "@/lib/services/accounting";
import { upsertParty } from "@/lib/services/parties";
import { recordPayment } from "@/lib/services/invoices";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date");
const money = z.coerce.number().finite().min(0).max(1e13);

const entrySchema = z.object({
  entryDate: isoDate,
  description: z.string().trim().min(3, "Add a description").max(300),
  lines: z
    .array(
      z.object({
        account_id: z.string().uuid("Choose an account"),
        debit: money,
        credit: money,
        description: z.string().trim().max(200).nullable().optional(),
      }),
    )
    .min(2)
    .max(50),
  mode: z.enum(["draft", "pending_approval", "posted"]),
});

export type EntryInput = z.input<typeof entrySchema>;

export async function createEntryAction(input: EntryInput): Promise<ActionResult<{ id: string }>> {
  let id = "";
  const r = await runAction(async () => {
    const ctx = await requireActionContext(input.mode === "posted" ? "approve" : "edit");
    const v = entrySchema.parse(input);
    const entry = await createJournalEntry(ctx, { entryDate: v.entryDate, description: v.description, lines: v.lines, status: v.mode, sourceType: "manual" });
    id = entry.id;
  });
  if (!r.ok) return r;
  redirect(`/accounting/entries/${id}`);
}

export async function updateEntryAction(entryId: string, input: EntryInput): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    const v = entrySchema.parse(input);
    await updateDraftEntry(ctx, z.string().uuid().parse(entryId), { entryDate: v.entryDate, description: v.description, lines: v.lines });
    if (v.mode === "posted") await postEntry(ctx, entryId);
    if (v.mode === "pending_approval") await submitDraft(ctx, entryId);
    refresh();
    return { message: v.mode === "posted" ? "Entry saved and posted" : "Entry saved" };
  });
}

export async function postEntryAction(entryId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    await postEntry(ctx, entryId);
    refresh();
    return { message: "Entry approved and posted" };
  });
}

async function submitDraft(ctx: Awaited<ReturnType<typeof requireActionContext>>, entryId: string) {
  const e = await ctx.db.getById("journal_entries", entryId);
  if (!e || e.business_id !== ctx.business.id) throw new AccountingError("Entry not found.");
  if (e.status === "pending_approval") return;
  if (e.status !== "draft") throw new AccountingError("Only drafts can be submitted for approval.");
  const lines = await ctx.db.list("journal_entry_lines", { where: [["journal_entry_id", "eq", entryId]] });
  const v = validateEntryLines(lines.map((l) => ({ account_id: l.account_id, debit: Number(l.debit), credit: Number(l.credit) })));
  if (!v.ok) throw new AccountingError("Balance the entry before submitting it for approval.", v.errors);
  await ctx.db.update("journal_entries", [["id", "eq", entryId]], { status: "pending_approval" });
  await audit(ctx, { action: "journal_entry.submitted", entityType: "journal_entry", entityId: entryId, summary: `JE-${String(e.entry_number).padStart(4, "0")} submitted for approval` });
}

export async function submitForApprovalAction(entryId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    await submitDraft(ctx, entryId);
    refresh();
    return { message: "Submitted for approval" };
  });
}

export async function rejectEntryAction(entryId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    await rejectEntry(ctx, entryId, reason.slice(0, 300));
    refresh();
    return { message: "Entry rejected" };
  });
}

export async function deleteEntryAction(entryId: string): Promise<ActionResult> {
  const r = await runAction(async () => {
    const ctx = await requireActionContext("edit");
    await deleteDraftEntry(ctx, entryId);
  });
  if (!r.ok) return r;
  redirect("/accounting");
}

export async function reverseEntryAction(entryId: string, date: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    const rev = await reverseEntry(ctx, entryId, isoDate.parse(date), reason.slice(0, 200));
    refresh();
    return { message: `Reversal posted (JE-${String(rev.entry_number).padStart(4, "0")})` };
  });
}

export async function reclassifyLineAction(lineId: string, accountId: string, date: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    await reclassifyLine(ctx, z.string().uuid().parse(lineId), z.string().uuid().parse(accountId), isoDate.parse(date));
    refresh();
    return { message: "Recategorised (a reclassification entry was posted if the original was already posted)" };
  });
}

export async function createAccountAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    const v = z
      .object({
        code: z.string().trim().regex(/^\d{3,6}$/, "Code must be 3–6 digits"),
        name: z.string().trim().min(2).max(120),
        type: z.enum(["asset", "liability", "equity", "revenue", "expense"]),
        category: z.enum(["revenue", "cogs", "marketing", "salaries", "rent", "software", "travel", "office", "taxes", "other"]).nullable(),
      })
      .parse({ code: fd.get("code"), name: fd.get("name"), type: fd.get("type"), category: fd.get("category") || null });
    const subtype = {
      asset: "current_asset",
      liability: "current_liability",
      equity: "equity",
      revenue: "operating_revenue",
      expense: v.category === "cogs" ? "cogs" : "operating_expense",
    }[v.type] as "current_asset";
    await createAccount(ctx, { code: v.code, name: v.name, type: v.type, subtype, category: v.type === "expense" || v.type === "revenue" ? (v.category ?? (v.type === "revenue" ? "revenue" : "other")) : null, description: null });
    refresh();
    return { message: "Account created" };
  });
}

export async function toggleAccountAction(accountId: string, active: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    await setAccountActive(ctx, accountId, active);
    refresh();
    return { message: active ? "Account activated" : "Account deactivated" };
  });
}

export async function savePartyAction(table: "vendors" | "customers", id: string | null, fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    const v = z
      .object({
        name: z.string().trim().min(2).max(200),
        gstin: z.string().trim().toUpperCase().nullable(),
        email: z.string().trim().email().nullable(),
        phone: z.string().trim().max(20).nullable(),
        state: z.string().trim().max(80).nullable(),
        default_account_id: z.string().uuid().nullable(),
      })
      .parse({
        name: fd.get("name"),
        gstin: (fd.get("gstin") as string) || null,
        email: (fd.get("email") as string) || null,
        phone: (fd.get("phone") as string) || null,
        state: (fd.get("state") as string) || null,
        default_account_id: (fd.get("default_account_id") as string) || null,
      });
    await upsertParty(ctx, table, id, { ...v, address: null });
    refresh();
    return { message: "Saved" };
  });
}

export async function recordPaymentAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    const v = z
      .object({ invoiceId: z.string().uuid(), amount: z.coerce.number().positive(), paymentDate: isoDate, bankAccountId: z.string().uuid(), reference: z.string().trim().max(60).nullable() })
      .parse({ invoiceId: fd.get("invoiceId"), amount: fd.get("amount"), paymentDate: fd.get("paymentDate"), bankAccountId: fd.get("bankAccountId"), reference: (fd.get("reference") as string) || null });
    await recordPayment(ctx, v);
    refresh();
    return { message: "Payment recorded and posted" };
  });
}
