"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireActionContext } from "@/lib/auth/context";
import { runAction, type ActionResult } from "@/lib/actions";
import { confirmHighConfidence, confirmMatch, createFromBankTxn, manualMatch, rejectMatch, runMatching, setExcluded } from "@/lib/services/reconciliation";

const uuid = z.string().uuid();

export async function runMatchingAction(bankAccountId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    const n = await runMatching(ctx, uuid.parse(bankAccountId));
    refresh();
    return { message: n ? `${n} new match suggestion${n === 1 ? "" : "s"} — review and confirm below` : "No new matches found" };
  });
}

export async function confirmMatchAction(matchId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    await confirmMatch(ctx, uuid.parse(matchId));
    refresh();
    return { message: "Match confirmed" };
  });
}

export async function confirmHighConfidenceAction(bankAccountId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    const n = await confirmHighConfidence(ctx, uuid.parse(bankAccountId));
    refresh();
    return { message: `${n} high-confidence match${n === 1 ? "" : "es"} confirmed` };
  });
}

export async function rejectMatchAction(matchId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    await rejectMatch(ctx, uuid.parse(matchId));
    refresh();
    return { message: "Match removed" };
  });
}

export async function manualMatchAction(txnId: string, entryId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    await manualMatch(ctx, uuid.parse(txnId), uuid.parse(entryId));
    refresh();
    return { message: "Reconciled manually" };
  });
}

export async function createFromBankAction(input: { txnId: string; mode: "account"; accountId: string; description?: string } | { txnId: string; mode: "invoice"; invoiceId: string }): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    const parsed = z
      .discriminatedUnion("mode", [
        z.object({ txnId: uuid, mode: z.literal("account"), accountId: uuid, description: z.string().max(200).optional() }),
        z.object({ txnId: uuid, mode: z.literal("invoice"), invoiceId: uuid }),
      ])
      .parse(input);
    await createFromBankTxn(ctx, parsed);
    refresh();
    return { message: "Transaction created, posted and reconciled" };
  });
}

export async function excludeTxnAction(txnId: string, excluded: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    await setExcluded(ctx, uuid.parse(txnId), excluded);
    refresh();
    return { message: excluded ? "Excluded from reconciliation" : "Included again" };
  });
}
