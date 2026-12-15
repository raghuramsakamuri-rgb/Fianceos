"use client";

import * as React from "react";
import { CheckCircle2, Loader2, Plus, Trash2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { showResult } from "@/components/app/client-helpers";
import { createEntryAction, updateEntryAction, type EntryInput } from "@/app/actions/accounting";
import { formatAmount, fromPaise, toPaise } from "@/lib/money";
import { cn } from "@/lib/utils";

type Line = { account_id: string; debit: string; credit: string; description: string };
const blank = (): Line => ({ account_id: "", debit: "", credit: "", description: "" });

export function EntryForm({
  accounts,
  today,
  canApprove,
  initial,
  entryId,
  alreadyPending = false,
}: {
  accounts: { id: string; label: string; type: string }[];
  today: string;
  canApprove: boolean;
  initial?: { entryDate: string; description: string; lines: Line[] };
  entryId?: string;
  /** The entry is already awaiting approval, so "Submit for approval" would be a no-op. */
  alreadyPending?: boolean;
}) {
  const [date, setDate] = React.useState(initial?.entryDate ?? today);
  const [description, setDescription] = React.useState(initial?.description ?? "");
  const [lines, setLines] = React.useState<Line[]>(initial?.lines.length ? initial.lines : [blank(), blank()]);
  const [pending, start] = React.useTransition();
  const [errors, setErrors] = React.useState<string[]>([]);

  const dr = lines.reduce((s, l) => s + toPaise(l.debit), 0);
  const cr = lines.reduce((s, l) => s + toPaise(l.credit), 0);
  const balanced = dr === cr && dr > 0;
  const upd = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const submit = (mode: EntryInput["mode"]) =>
    start(async () => {
      const payload: EntryInput = {
        entryDate: date,
        description,
        mode,
        lines: lines
          .filter((l) => l.account_id || l.debit || l.credit)
          .map((l) => ({ account_id: l.account_id, debit: l.debit || "0", credit: l.credit || "0", description: l.description || null })),
      };
      const r = entryId ? await updateEntryAction(entryId, payload) : await createEntryAction(payload);
      showResult(r);
      setErrors(r.ok ? [] : [r.error, ...(r.details ?? [])]);
    });

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-[180px_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor="date">Date</Label>
          <Input id="date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="desc">Description</Label>
          <Input id="desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Accrued audit fees for Q3" />
        </div>
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <table className="data-table w-full min-w-[640px] text-sm">
          <thead className="bg-secondary/60 text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Account</th>
              <th className="px-2 text-left font-medium">Line note</th>
              <th className="w-36 px-2 text-right font-medium">Debit (₹)</th>
              <th className="w-36 px-2 text-right font-medium">Credit (₹)</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} className="border-t">
                <td className="p-1.5">
                  <NativeSelect aria-label={`Account for line ${i + 1}`} value={l.account_id} onChange={(e) => upd(i, { account_id: e.target.value })}>
                    <option value="">Choose account…</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </NativeSelect>
                </td>
                <td className="p-1.5">
                  <Input value={l.description} onChange={(e) => upd(i, { description: e.target.value })} className="h-8" />
                </td>
                <td className="p-1.5">
                  <Input type="number" step="0.01" min="0" value={l.debit} onChange={(e) => upd(i, { debit: e.target.value, credit: e.target.value ? "" : l.credit })} className="num h-8 text-right" />
                </td>
                <td className="p-1.5">
                  <Input type="number" step="0.01" min="0" value={l.credit} onChange={(e) => upd(i, { credit: e.target.value, debit: e.target.value ? "" : l.debit })} className="num h-8 text-right" />
                </td>
                <td className="p-1.5">
                  <Button variant="ghost" size="icon-xs" aria-label="Remove line" disabled={lines.length <= 2} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                    <Trash2 />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t bg-secondary/40 text-sm">
            <tr>
              <td className="px-3 py-2" colSpan={2}>
                <Button variant="ghost" size="xs" onClick={() => setLines((ls) => [...ls, blank()])}>
                  <Plus /> Add line
                </Button>
              </td>
              <td className="num px-2 text-right font-medium">{formatAmount(fromPaise(dr))}</td>
              <td className="num px-2 text-right font-medium">{formatAmount(fromPaise(cr))}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <div className={cn("flex items-center gap-2 rounded-lg px-3 py-2 text-xs", balanced ? "bg-success-soft text-success" : "bg-warning-soft text-[#8a5a12]")}>
        {balanced ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
        {balanced ? "Balanced — debits equal credits." : `Out of balance by ₹${formatAmount(Math.abs(fromPaise(dr - cr)))}. Unbalanced entries can be saved as drafts but never posted.`}
      </div>
      {errors.length ? (
        <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
          {errors.map((e) => (
            <div key={e}>{e}</div>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={pending} onClick={() => submit("draft")}>
          Save draft
        </Button>
        {!alreadyPending ? (
          <Button variant="outline" disabled={pending || !balanced} onClick={() => submit("pending_approval")}>
            Submit for approval
          </Button>
        ) : null}
        {canApprove ? (
          <Button disabled={pending || !balanced} onClick={() => submit("posted")}>
            {pending ? <Loader2 className="animate-spin" /> : null}
            Post entry
          </Button>
        ) : null}
      </div>
    </div>
  );
}
