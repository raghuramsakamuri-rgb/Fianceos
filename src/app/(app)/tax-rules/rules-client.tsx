"use client";

import * as React from "react";
import { ActionButton, ActionForm, SubmitButton } from "@/components/app/client-helpers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { decideRuleAction, draftRuleAction, submitRuleAction } from "@/app/actions/tax";

export function DraftVersionForm({ ruleId, label, config, sources }: { ruleId: string; label: string; config: string; sources: string[] }) {
  const [open, setOpen] = React.useState(false);
  if (!open)
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        New version
      </Button>
    );
  return (
    <ActionForm action={(fd) => draftRuleAction(ruleId, fd)} onSuccess={() => setOpen(false)} className="mt-3 w-full space-y-2 rounded-lg border bg-secondary/30 p-3">
      <Label className="text-xs">Label</Label>
      <Input name="label" defaultValue={label} />
      <Label className="text-xs">Configuration (JSON — validated against the rule schema)</Label>
      <Textarea name="config" rows={12} defaultValue={config} className="font-mono text-[11px]" />
      <Label className="text-xs">Official sources (one per line: Act section, Finance Act, CBDT circular, portal URL)</Label>
      <Textarea name="sources" rows={3} defaultValue={sources.join("\n")} />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <SubmitButton size="sm">Save draft version</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function SubmitRuleButton({ ruleId }: { ruleId: string }) {
  return (
    <ActionButton variant="default" action={() => submitRuleAction(ruleId)}>
      Submit for professional review
    </ActionButton>
  );
}

export function DecideRuleForm({ ruleId, today }: { ruleId: string; today: string }) {
  const [mode, setMode] = React.useState<"approve" | "reject">("approve");
  return (
    <ActionForm action={(fd) => decideRuleAction(ruleId, mode, fd)} className="mt-3 grid gap-2 rounded-lg border bg-secondary/30 p-3 sm:grid-cols-2">
      {mode === "approve" ? (
        <>
          <div>
            <Label htmlFor={`v-${ruleId}`} className="mb-1 block text-xs">
              Verified against official sources on
            </Label>
            <Input id={`v-${ruleId}`} name="last_verified_on" type="date" max={today} defaultValue={today} required />
          </div>
          <div>
            <Label htmlFor={`m-${ruleId}`} className="mb-1 block text-xs">
              Your membership number
            </Label>
            <Input id={`m-${ruleId}`} name="membership_no" required />
          </div>
        </>
      ) : null}
      <Textarea name="note" rows={2} placeholder={mode === "approve" ? "Note (optional)" : "What needs to change? (required)"} className="sm:col-span-2" aria-label="Note" />
      <div className="flex items-center justify-between gap-2 sm:col-span-2">
        <button type="button" className="text-xs text-brand hover:underline" onClick={() => setMode(mode === "approve" ? "reject" : "approve")}>
          {mode === "approve" ? "Return for changes instead" : "Approve instead"}
        </button>
        <SubmitButton size="sm" variant={mode === "approve" ? "default" : "outline"}>
          {mode === "approve" ? "Approve rule version" : "Return to draft"}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
