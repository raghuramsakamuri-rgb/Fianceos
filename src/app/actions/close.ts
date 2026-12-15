"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireActionContext } from "@/lib/auth/context";
import { runAction, type ActionResult } from "@/lib/actions";
import { closeMonth, reopenClose, setManualStep, startClose, submitClose } from "@/lib/services/close";

const uuid = z.string().uuid();

export async function startCloseAction(period: string): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    const close = await startClose(ctx, z.string().regex(/^\d{4}-\d{2}$/).parse(period));
    refresh();
    return { message: "Monthly close started", data: { id: close.id } };
  });
}

export async function setCloseStepAction(taskId: string, done: boolean, note: string | null): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    await setManualStep(ctx, uuid.parse(taskId), done, note ? note.slice(0, 500) : null);
    refresh();
    return { message: done ? "Step signed off" : "Step re-opened" };
  });
}

export async function submitCloseAction(closeId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    await submitClose(ctx, uuid.parse(closeId));
    refresh();
    return { message: "Close submitted for review" };
  });
}

export async function closeMonthAction(closeId: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    await closeMonth(ctx, uuid.parse(closeId));
    refresh();
    return { message: "Month closed and locked for posting" };
  });
}

export async function reopenCloseAction(closeId: string, reason: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("manage");
    await reopenClose(ctx, uuid.parse(closeId), reason.slice(0, 500));
    refresh();
    return { message: "Month reopened" };
  });
}
