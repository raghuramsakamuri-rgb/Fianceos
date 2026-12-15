"use client";

import * as React from "react";
import { Trash2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { ActionButton, ActionForm, SubmitButton, showResult } from "@/components/app/client-helpers";
import { assignTaskAction, createTaskAction, deleteTaskAction, generateTasksAction, updateTaskStatusAction } from "@/app/actions/compliance";

export function TaskControls({ task, assignees, canEdit, canStatus }: { task: { id: string; status: string; assignee: string }; assignees: { value: string; label: string }[]; canEdit: boolean; canStatus: boolean }) {
  const [pending, start] = React.useTransition();
  return (
    <div className="flex flex-wrap items-center gap-2 md:justify-end">
      {canEdit ? (
        <NativeSelect
          aria-label="Assign to"
          className="w-44"
          value={task.assignee}
          disabled={pending}
          onChange={(e) => start(async () => showResult(await assignTaskAction(task.id, e.target.value)))}
        >
          <option value="">Unassigned</option>
          {assignees.map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      {canStatus ? (
        <NativeSelect
          aria-label="Status"
          className="w-36"
          value={task.status}
          disabled={pending}
          onChange={(e) => start(async () => showResult(await updateTaskStatusAction(task.id, e.target.value as "pending")))}
        >
          <option value="pending">Pending</option>
          <option value="in_progress">In progress</option>
          <option value="completed">Completed</option>
          <option value="not_applicable">Not applicable</option>
        </NativeSelect>
      ) : null}
      {canEdit ? (
        <ActionButton variant="ghost" size="icon-xs" action={() => deleteTaskAction(task.id)} confirm="Delete this task?" title="Delete">
          <Trash2 />
        </ActionButton>
      ) : null}
    </div>
  );
}

export function GenerateTasksForm({ rules, from, to }: { rules: { id: string; label: string; appliesTo: string }[]; from: string; to: string }) {
  return (
    <ActionForm action={generateTasksAction} className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="g-from">From</Label>
          <Input id="g-from" name="from" type="date" defaultValue={from} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="g-to">To</Label>
          <Input id="g-to" name="to" type="date" defaultValue={to} />
        </div>
      </div>
      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-xs font-medium">Filings that apply to you</legend>
        {rules.map((r) => (
          <label key={r.id} className="flex items-start gap-2 text-xs" title={r.appliesTo}>
            <input type="checkbox" name="ruleIds" value={r.id} defaultChecked={["gstr1-monthly", "gstr3b-monthly", "tds-payment", "advance-tax"].includes(r.id)} className="mt-0.5 accent-[#2563eb]" />
            <span>
              {r.label}
              <span className="block text-[10px] text-muted-foreground">{r.appliesTo}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <SubmitButton className="w-full" variant="outline">
        Generate deadlines
      </SubmitButton>
    </ActionForm>
  );
}

export function NewTaskForm({ assignees, today }: { assignees: { value: string; label: string }[]; today: string }) {
  return (
    <ActionForm action={createTaskAction} resetOnSuccess className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="t-title">Title</Label>
        <Input id="t-title" name="title" required placeholder="e.g. Send Q3 sales register to CA" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="t-cat">Category</Label>
          <NativeSelect id="t-cat" name="category" defaultValue="other">
            <option value="gst">GST</option>
            <option value="tds">TDS</option>
            <option value="advance_tax">Advance tax</option>
            <option value="income_tax">Income tax</option>
            <option value="roc">ROC / MCA</option>
            <option value="other">Other</option>
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="t-due">Due date</Label>
          <Input id="t-due" name="dueDate" type="date" required defaultValue={today} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="t-assignee">Assign to</Label>
          <NativeSelect id="t-assignee" name="assignee" defaultValue="">
            <option value="">Unassigned</option>
            {assignees.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="t-rem">Remind (days before)</Label>
          <Input id="t-rem" name="reminderDays" type="number" min={0} max={60} defaultValue={5} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="t-desc">Notes</Label>
        <Textarea id="t-desc" name="description" rows={2} />
      </div>
      <SubmitButton className="w-full">Add reminder</SubmitButton>
    </ActionForm>
  );
}
