import "server-only";
import type { BusinessContext } from "@/lib/auth/context";
import { PermissionError } from "@/lib/auth/context";
import type { ComplianceCategory, ComplianceStatus, ComplianceTaskRow } from "@/lib/db/schema";
import { COMPLIANCE_RULES, STATUTORY_DISCLAIMER, type ComplianceRule } from "@/config/compliance-rules";
import { addDays, diffDays, financialYear, makeDate, monthLabel, type ISODate } from "@/lib/dates";
import { audit, notifyBusinessMembers } from "./audit";

type Ctx = BusinessContext;

export interface RuleOccurrence {
  rule: ComplianceRule;
  dueDate: ISODate;
  periodLabel: string;
}

/** Expand rules into concrete due dates falling inside [from, to]. Pure function. */
export function expandRules(rules: ComplianceRule[], from: ISODate, to: ISODate, fyStartMonth = 4): RuleOccurrence[] {
  const out: RuleOccurrence[] = [];
  const startYear = Number(from.slice(0, 4)) - 1;
  const endYear = Number(to.slice(0, 4)) + 1;
  for (const rule of rules) {
    const s = rule.schedule;
    for (let y = startYear; y <= endYear; y++) {
      if (s.kind === "monthly") {
        for (let m = 1; m <= 12; m++) {
          const override = m === 3 && s.marchOverride;
          const due = override ? makeDate(y, override.month, override.day) : makeDate(y, m + 1, s.dayOfNextMonth);
          out.push({ rule, dueDate: due, periodLabel: monthLabel(`${y}-${String(m).padStart(2, "0")}`, true) });
        }
      } else if (s.kind === "quarterly") {
        for (const q of s.dates) {
          const qEndYear = y;
          const due = makeDate(qEndYear + q.dueYearOffset, q.dueMonth, q.dueDay);
          const fy = financialYear(makeDate(qEndYear, q.quarterEndMonth, 1), fyStartMonth);
          const qNo = (((q.quarterEndMonth - fyStartMonth + 12) % 12) + 1) / 3;
          out.push({ rule, dueDate: due, periodLabel: `Q${qNo} ${fy.label}` });
        }
      } else if (s.kind === "installments") {
        for (const d of s.dates) {
          const due = makeDate(y, d.month, d.day);
          out.push({ rule, dueDate: due, periodLabel: `${d.label} — ${financialYear(due, fyStartMonth).label}` });
        }
      } else if (s.kind === "annual_fy") {
        // FY that ended in March of year y (for April FY start) → due in year y.
        const fyEnd = addDays(makeDate(y, fyStartMonth, 1), -1);
        const fy = financialYear(fyEnd, fyStartMonth);
        out.push({ rule, dueDate: makeDate(y + s.fyOffsetYears, s.dueMonth, s.dueDay), periodLabel: fy.label });
      }
    }
  }
  return out.filter((o) => o.dueDate >= from && o.dueDate <= to).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

export async function listTasks(ctx: Pick<Ctx, "db" | "business">) {
  return ctx.db.list("compliance_tasks", { where: [["business_id", "eq", ctx.business.id]], order: [["due_date", "asc"]] });
}

export function isOverdue(t: ComplianceTaskRow, today: ISODate) {
  return (t.status === "pending" || t.status === "in_progress") && t.due_date < today;
}

export async function generateStatutoryTasks(ctx: Ctx, input: { from: ISODate; to: ISODate; ruleIds: string[] }) {
  if (!ctx.can("edit")) throw new PermissionError();
  const rules = COMPLIANCE_RULES.filter((r) => input.ruleIds.includes(r.id));
  const occurrences = expandRules(rules, input.from, input.to, ctx.business.financial_year_start_month);
  const existing = await listTasks(ctx);
  const have = new Set(existing.map((t) => `${t.rule_id}|${t.period_label}`));
  const fresh = occurrences.filter((o) => !have.has(`${o.rule.id}|${o.periodLabel}`));
  if (fresh.length) {
    await ctx.db.insert(
      "compliance_tasks",
      fresh.map((o) => ({
        business_id: ctx.business.id,
        title: `${o.rule.title} — ${o.periodLabel}`,
        description: `${o.rule.description} ${STATUTORY_DISCLAIMER} Authority: ${o.rule.authority}.`,
        category: o.rule.category,
        form_name: o.rule.form,
        period_label: o.periodLabel,
        due_date: o.dueDate,
        source: "statutory_rule" as const,
        rule_id: o.rule.id,
        status: "pending" as const,
        assigned_ca_firm_id: null,
        assigned_user_id: null,
        reminder_days_before: 5,
        completed_at: null,
        completed_by: null,
        created_by: ctx.user.id,
        is_synthetic: false,
      })),
    );
  }
  await audit(ctx, {
    action: "compliance.generated",
    entityType: "compliance_task",
    summary: `Generated ${fresh.length} statutory task(s) for ${input.from} – ${input.to}`,
    metadata: { rules: input.ruleIds },
  });
  return fresh.length;
}

/** Assignees must belong to this business: an active member, or a CA firm with active access. */
async function assertAssignee(ctx: Ctx, firmId: string | null | undefined, userId: string | null | undefined) {
  if (firmId) {
    const grant = await ctx.db.findOne("ca_client_access", [["business_id", "eq", ctx.business.id], ["ca_firm_id", "eq", firmId], ["status", "eq", "active"]]);
    if (!grant) throw new PermissionError("That CA firm does not have access to this business.");
  }
  if (userId) {
    const member = await ctx.db.findOne("business_members", [["business_id", "eq", ctx.business.id], ["user_id", "eq", userId], ["status", "eq", "active"]]);
    if (!member) throw new PermissionError("Tasks can only be assigned to members of this business.");
  }
}

export async function createTask(
  ctx: Ctx,
  input: { title: string; description: string | null; category: ComplianceCategory; dueDate: ISODate; reminderDays: number; assignedCaFirmId: string | null; assignedUserId: string | null },
) {
  if (!ctx.can("edit")) throw new PermissionError();
  await assertAssignee(ctx, input.assignedCaFirmId, input.assignedUserId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)) throw new PermissionError("Enter a valid due date.");
  const [row] = await ctx.db.insert("compliance_tasks", {
    business_id: ctx.business.id,
    title: input.title,
    description: input.description,
    category: input.category,
    form_name: null,
    period_label: null,
    due_date: input.dueDate,
    source: "manual",
    rule_id: null,
    status: "pending",
    assigned_ca_firm_id: input.assignedCaFirmId,
    assigned_user_id: input.assignedUserId,
    reminder_days_before: input.reminderDays,
    completed_at: null,
    completed_by: null,
    created_by: ctx.user.id,
    is_synthetic: false,
  });
  await audit(ctx, { action: "compliance.created", entityType: "compliance_task", entityId: row.id, summary: `Task "${row.title}" due ${row.due_date}` });
  return row;
}

export async function updateTask(
  ctx: Ctx,
  id: string,
  patch: Partial<Pick<ComplianceTaskRow, "status" | "assigned_ca_firm_id" | "assigned_user_id" | "due_date" | "reminder_days_before">>,
) {
  // Reviewers (e.g. a CA with review access) may update status; other changes need edit.
  const onlyStatus = Object.keys(patch).every((k) => k === "status");
  if (!(ctx.can("edit") || (onlyStatus && ctx.can("approve")))) throw new PermissionError();
  const task = await ctx.db.getById("compliance_tasks", id);
  if (!task || task.business_id !== ctx.business.id) throw new PermissionError("Task not found.");
  if ("assigned_ca_firm_id" in patch || "assigned_user_id" in patch) await assertAssignee(ctx, patch.assigned_ca_firm_id, patch.assigned_user_id);
  const full: Partial<ComplianceTaskRow> = { ...patch };
  if (patch.status === "completed") {
    full.completed_at = new Date().toISOString();
    full.completed_by = ctx.user.id;
  } else if (patch.status) {
    full.completed_at = null;
    full.completed_by = null;
  }
  const [row] = await ctx.db.update("compliance_tasks", [["id", "eq", id]], full);
  await audit(ctx, {
    action: "compliance.updated",
    entityType: "compliance_task",
    entityId: id,
    summary: `Task "${task.title}" updated${patch.status ? ` → ${patch.status}` : ""}`,
    before: { status: task.status, due_date: task.due_date },
    after: patch as Record<string, unknown>,
  });
  return row;
}

export async function deleteTask(ctx: Ctx, id: string) {
  if (!ctx.can("edit")) throw new PermissionError();
  const task = await ctx.db.getById("compliance_tasks", id);
  if (!task || task.business_id !== ctx.business.id) throw new PermissionError("Task not found.");
  await ctx.db.remove("compliance_tasks", [["id", "eq", id]]);
  await audit(ctx, { action: "compliance.deleted", entityType: "compliance_task", entityId: id, summary: `Task "${task.title}" deleted` });
}

/**
 * Idempotent reminder generation: one notification per task per due date once the task
 * enters its reminder window, and one when it becomes overdue. Called on page loads
 * (a cron job can call the same function in production).
 */
export async function generateReminders(ctx: Ctx) {
  const tasks = await listTasks(ctx);
  for (const t of tasks) {
    if (t.status === "completed" || t.status === "not_applicable") continue;
    const daysLeft = diffDays(t.due_date, ctx.today);
    if (daysLeft < 0) {
      await notifyBusinessMembers(ctx.business.id, {
        type: "compliance_overdue",
        title: `Overdue: ${t.title}`,
        body: `Was due on ${t.due_date}.`,
        link: "/compliance",
        dedupeKey: `compliance-overdue-${t.id}-${t.due_date}`,
      });
    } else if (daysLeft <= t.reminder_days_before) {
      await notifyBusinessMembers(ctx.business.id, {
        type: "compliance_reminder",
        title: `Due in ${daysLeft} day${daysLeft === 1 ? "" : "s"}: ${t.title}`,
        body: `Due on ${t.due_date}.`,
        link: "/compliance",
        dedupeKey: `compliance-reminder-${t.id}-${t.due_date}`,
      });
    }
  }
}

export const STATUS_LABELS: Record<ComplianceStatus, string> = {
  pending: "Pending",
  in_progress: "In progress",
  completed: "Completed",
  not_applicable: "Not applicable",
};

export const CATEGORY_LABELS_COMPLIANCE: Record<ComplianceCategory, string> = {
  gst: "GST",
  tds: "TDS",
  advance_tax: "Advance tax",
  income_tax: "Income tax",
  roc: "ROC / MCA",
  other: "Other",
};
