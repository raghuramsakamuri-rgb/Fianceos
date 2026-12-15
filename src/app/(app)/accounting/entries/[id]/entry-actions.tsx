"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CheckCircle2, Repeat, Send, Tags, Trash2, Undo2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ActionButton, showResult } from "@/components/app/client-helpers";
import { deleteEntryAction, postEntryAction, reclassifyLineAction, rejectEntryAction, reverseEntryAction, submitForApprovalAction } from "@/app/actions/accounting";

export function EntryActions({ entryId, status, reversed, can, today, nextId }: { entryId: string; status: string; reversed: boolean; can: { edit: boolean; approve: boolean }; today: string; nextId?: string | null }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  // In the approval queue, a decision moves straight on to the next pending entry.
  const advance = (r: { ok: boolean }) => {
    if (!r.ok || status !== "pending_approval") return;
    if (nextId) router.push(`/accounting/entries/${nextId}`);
    else {
      router.push("/accounting?tab=journal");
      toast.success("Approval queue cleared — nothing else is waiting.");
    }
  };
  const [date, setDate] = React.useState(today);
  const [reason, setReason] = React.useState("");
  const [pending, start] = React.useTransition();
  return (
    <div className="no-print flex flex-wrap gap-2">
      {status === "draft" && can.edit ? (
        <ActionButton action={() => submitForApprovalAction(entryId)}>
          <Send /> Submit for approval
        </ActionButton>
      ) : null}
      {(status === "draft" || status === "pending_approval") && can.approve ? (
        <>
          <ActionButton
            variant="destructive"
            action={async () => rejectEntryAction(entryId, window.prompt("Reason for rejection?") ?? "")}
            onDone={advance}
          >
            <XCircle /> Reject
          </ActionButton>
          <ActionButton variant="default" action={() => postEntryAction(entryId)} onDone={advance}>
            <CheckCircle2 /> Approve & post
          </ActionButton>
        </>
      ) : null}
      {status !== "posted" && can.edit ? (
        <ActionButton variant="ghost" action={() => deleteEntryAction(entryId)} confirm="Delete this unposted entry? This is recorded in the audit log.">
          <Trash2 /> Delete
        </ActionButton>
      ) : null}
      {status === "posted" && !reversed && can.approve ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger render={<Button variant="outline" size="sm" />}>
            <Undo2 /> Reverse
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Reverse this entry</DialogTitle>
              <DialogDescription>Posts an equal and opposite entry. The original stays in the books for the audit trail.</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="rev-date">Reversal date</Label>
                <Input id="rev-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rev-reason">Reason</Label>
                <Input id="rev-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Duplicate booking" />
              </div>
            </div>
            <DialogFooter>
              <Button
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await reverseEntryAction(entryId, date, reason);
                    showResult(r);
                    if (r.ok) setOpen(false);
                  })
                }
              >
                <Repeat /> Post reversal
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

export function ReclassifyButton({ lineId, current, options, today, posted }: { lineId: string; current: string; options: { id: string; label: string }[]; today: string; posted: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [target, setTarget] = React.useState(current);
  const [pending, start] = React.useTransition();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="ghost" size="xs" />}>
        <Tags /> Recategorise
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change category</DialogTitle>
          <DialogDescription>
            {posted ? "This entry is posted, so FinanceOS will post a reclassification entry moving the amount to the new account (dated today)." : "The line will be updated directly."}
          </DialogDescription>
        </DialogHeader>
        <NativeSelect value={target} onChange={(e) => setTarget(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </NativeSelect>
        <DialogFooter>
          <Button
            disabled={pending || target === current}
            onClick={() =>
              start(async () => {
                const r = await reclassifyLineAction(lineId, target, today);
                showResult(r);
                if (r.ok) setOpen(false);
              })
            }
          >
            Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
