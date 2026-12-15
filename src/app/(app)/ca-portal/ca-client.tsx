"use client";

import * as React from "react";
import { ArrowRight, Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { ActionButton, ActionForm, SubmitButton } from "@/components/app/client-helpers";
import { caApproveEntryAction, caRejectEntryAction, createDocumentRequestAction, inviteFirmMemberAction, openClientAction, requestAccessAction } from "@/app/actions/ca";
import { createFirmAction } from "@/app/actions/business";

export function OpenClientButton({ businessId, next, label = "Open", variant = "outline" }: { businessId: string; next?: string; label?: string; variant?: "outline" | "ghost" | "default" }) {
  const [pending, start] = React.useTransition();
  return (
    <Button variant={variant} size="xs" disabled={pending} onClick={() => start(() => void openClientAction(businessId, next))}>
      {label} <ArrowRight />
    </Button>
  );
}

export function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = React.useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(code);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 font-mono text-[12px] font-semibold text-navy hover:bg-secondary"
      title="Copy firm code"
    >
      {code}
      <span className="font-sans text-[11px] font-normal text-muted-foreground">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

export function QueueActions({ businessId, entryId }: { businessId: string; entryId: string }) {
  return (
    <span className="flex gap-1.5">
      <ActionButton variant="ghost" size="xs" action={() => caRejectEntryAction(businessId, entryId, window.prompt("Reason for rejection?") ?? "")}>
        <X /> Reject
      </ActionButton>
      <ActionButton variant="default" size="xs" action={() => caApproveEntryAction(businessId, entryId)}>
        <Check /> Approve
      </ActionButton>
    </span>
  );
}

export function RequestAccessForm({ firmId }: { firmId: string }) {
  return (
    <ActionForm action={(fd) => requestAccessAction(firmId, fd)} resetOnSuccess className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="ra-email">Client&apos;s business email</Label>
        <Input id="ra-email" name="email" type="email" required placeholder="accounts@client.com" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="ra-level">Access requested</Label>
        <NativeSelect id="ra-level" name="level" defaultValue="full">
          <option value="full">Full bookkeeping</option>
          <option value="review">Review & approve</option>
          <option value="read">Read only</option>
        </NativeSelect>
      </div>
      <SubmitButton className="w-full" variant="outline">
        Send request
      </SubmitButton>
    </ActionForm>
  );
}

export function DocRequestForm({ firmId, clients, today }: { firmId: string; clients: { id: string; name: string }[]; today: string }) {
  return (
    <ActionForm action={(fd) => createDocumentRequestAction(firmId, fd)} resetOnSuccess className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="dr-client">Client</Label>
        <NativeSelect id="dr-client" name="businessId">
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="dr-title">What do you need?</Label>
        <Input id="dr-title" name="title" required placeholder="e.g. November purchase invoices" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="dr-desc">Details</Label>
        <Textarea id="dr-desc" name="description" rows={2} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="dr-due">Due date</Label>
        <Input id="dr-due" name="dueDate" type="date" min={today} />
      </div>
      <SubmitButton className="w-full" variant="outline">
        Send request
      </SubmitButton>
    </ActionForm>
  );
}

export function InviteFirmMemberForm({ firmId }: { firmId: string }) {
  return (
    <ActionForm action={(fd) => inviteFirmMemberAction(firmId, fd)} resetOnSuccess className="space-y-3 rounded-lg border p-3">
      <div className="text-xs font-medium">Invite a team member</div>
      <Input name="email" type="email" required placeholder="colleague@firm.com" aria-label="Email" />
      <NativeSelect name="role" defaultValue="accountant" aria-label="Role">
        <option value="accountant">Accountant</option>
        <option value="reviewer">Reviewer</option>
        <option value="firm_admin">Firm Admin</option>
      </NativeSelect>
      <SubmitButton className="w-full" variant="outline">
        Invite
      </SubmitButton>
      <p className="text-[11px] text-muted-foreground">Existing users join immediately; new users join when they sign up with this email.</p>
    </ActionForm>
  );
}

export function CreateFirmCard({ email }: { email: string }) {
  return (
    <div className="max-w-xl rounded-xl border bg-card p-6">
      <h2 className="text-base font-semibold text-navy">Create your CA firm</h2>
      <p className="mt-1 text-sm text-muted-foreground">You&apos;ll get a firm code to share with clients. Clients always approve access explicitly.</p>
      <ActionForm action={createFirmAction} className="mt-4 space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="firm_name">Firm name</Label>
          <Input id="firm_name" name="firm_name" required />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="firm_email">Firm email</Label>
            <Input id="firm_email" name="firm_email" type="email" defaultValue={email} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="registration_number">Registration no.</Label>
            <Input id="registration_number" name="registration_number" />
          </div>
        </div>
        <SubmitButton>Create firm</SubmitButton>
      </ActionForm>
    </div>
  );
}
