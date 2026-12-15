"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ActionButton } from "@/components/app/client-helpers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { closeMonthAction, reopenCloseAction, setCloseStepAction, startCloseAction, submitCloseAction } from "@/app/actions/close";

export function StartCloseForm({ defaultPeriod, max }: { defaultPeriod: string; max: string }) {
  const router = useRouter();
  const [period, setPeriod] = React.useState(defaultPeriod);
  return (
    <div className="flex items-center gap-2">
      <Input type="month" value={period} max={max} onChange={(e) => setPeriod(e.target.value)} className="h-8 w-40" aria-label="Month to close" />
      <ActionButton
        variant="default"
        action={() => startCloseAction(period)}
        onDone={(r) => {
          if (r.ok) router.push(`/close?period=${period}`);
        }}
      >
        Start close
      </ActionButton>
    </div>
  );
}

export function ManualStepControl({ taskId, done, step }: { taskId: string; done: boolean; step: string }) {
  const [note, setNote] = React.useState("");
  if (done)
    return (
      <ActionButton variant="ghost" action={() => setCloseStepAction(taskId, false, null)}>
        Undo
      </ActionButton>
    );
  return (
    <span className="flex items-center gap-1.5">
      <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className="h-7 w-40 text-xs" aria-label={`Note for ${step}`} />
      <ActionButton variant="default" action={() => setCloseStepAction(taskId, true, note || null)}>
        Sign off
      </ActionButton>
    </span>
  );
}

export function SubmitCloseButton({ closeId, disabled, needsCa }: { closeId: string; disabled: boolean; needsCa: boolean }) {
  return (
    <ActionButton variant="default" disabled={disabled} title={disabled ? "Resolve the issues listed first" : undefined} action={() => submitCloseAction(closeId)} confirm={needsCa ? "Submit this close to your CA partner? The figures are fingerprinted; if the books change afterwards the close must be re-submitted." : "Submit this close for final sign-off?"}>
      {needsCa ? "Submit for CA review" : "Submit for sign-off"}
    </ActionButton>
  );
}

export function CloseMonthButton({ closeId, label }: { closeId: string; label: string }) {
  return (
    <ActionButton variant="default" confirm={`Close ${label}? No entry dated in this month can be posted afterwards; corrections go into an open month.`} action={() => closeMonthAction(closeId)}>
      Close the month
    </ActionButton>
  );
}

export function ReopenButton({ closeId }: { closeId: string }) {
  const [pending, start] = React.useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() => {
        const reason = window.prompt("Why does this month need to be reopened? (recorded in the audit log)");
        if (!reason) return;
        start(async () => {
          const { showResult } = await import("@/components/app/client-helpers");
          showResult(await reopenCloseAction(closeId, reason));
        });
      }}
    >
      Reopen month
    </Button>
  );
}
