"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireActionContext } from "@/lib/auth/context";
import { runAction, type ActionResult } from "@/lib/actions";
import { createTask, deleteTask, generateStatutoryTasks, updateTask } from "@/lib/services/compliance";
import { COMPLIANCE_RULES } from "@/config/compliance-rules";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export async function generateTasksAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    const v = z
      .object({ from: isoDate, to: isoDate, ruleIds: z.array(z.enum(COMPLIANCE_RULES.map((r) => r.id) as [string, ...string[]])).min(1, "Choose at least one filing") })
      .refine((x) => x.from <= x.to, "Start must be before end")
      .parse({ from: fd.get("from"), to: fd.get("to"), ruleIds: fd.getAll("ruleIds") });
    const n = await generateStatutoryTasks(ctx, v);
    refresh();
    return { message: n ? `${n} statutory task(s) added — verify each date on the official portal` : "All selected deadlines already exist" };
  });
}

export async function createTaskAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    const assignee = (fd.get("assignee") as string) || "";
    const v = z
      .object({
        title: z.string().trim().min(3).max(200),
        description: z.string().trim().max(1000).nullable(),
        category: z.enum(["gst", "tds", "advance_tax", "income_tax", "roc", "other"]),
        dueDate: isoDate,
        reminderDays: z.coerce.number().int().min(0).max(60),
      })
      .parse({ title: fd.get("title"), description: (fd.get("description") as string) || null, category: fd.get("category"), dueDate: fd.get("dueDate"), reminderDays: fd.get("reminderDays") ?? 5 });
    await createTask(ctx, {
      ...v,
      assignedCaFirmId: assignee.startsWith("firm:") ? z.string().uuid().parse(assignee.slice(5)) : null,
      assignedUserId: assignee.startsWith("user:") ? z.string().uuid().parse(assignee.slice(5)) : null,
    });
    refresh();
    return { message: "Reminder created" };
  });
}

export async function updateTaskStatusAction(id: string, status: "pending" | "in_progress" | "completed" | "not_applicable"): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("view");
    await updateTask(ctx, z.string().uuid().parse(id), { status: z.enum(["pending", "in_progress", "completed", "not_applicable"]).parse(status) });
    refresh();
    return { message: "Status updated" };
  });
}

export async function assignTaskAction(id: string, assignee: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    await updateTask(ctx, z.string().uuid().parse(id), {
      assigned_ca_firm_id: assignee.startsWith("firm:") ? z.string().uuid().parse(assignee.slice(5)) : null,
      assigned_user_id: assignee.startsWith("user:") ? z.string().uuid().parse(assignee.slice(5)) : null,
    });
    refresh();
    return { message: "Assignment updated" };
  });
}

export async function deleteTaskAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    await deleteTask(ctx, z.string().uuid().parse(id));
    refresh();
    return { message: "Task deleted" };
  });
}
