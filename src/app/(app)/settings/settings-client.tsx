"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { ActionButton, ActionForm, SubmitButton } from "@/components/app/client-helpers";
import {
  createBankAccountAction,
  grantCaAccessAction,
  inviteMemberAction,
  removeMemberAction,
  respondCaAccessAction,
  updateBusinessAction,
} from "@/app/actions/business";
import { validateImportAction } from "@/app/actions/service";
import type { BusinessRow } from "@/lib/db/schema";
import { STATE_NAMES } from "@/lib/gst";
import { F } from "@/app/onboarding/onboarding-forms";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function BusinessProfileForm({ business, canEdit }: { business: BusinessRow; canEdit: boolean }) {
  return (
    <ActionForm action={updateBusinessAction}>
      <fieldset disabled={!canEdit} className="grid gap-4 sm:grid-cols-2">
        <F id="name" label="Business name" className="sm:col-span-2">
          <Input id="name" name="name" defaultValue={business.name} required />
        </F>
        <F id="business_type" label="Business type">
          <Input id="business_type" name="business_type" defaultValue={business.business_type} required />
        </F>
        <F id="business_email" label="Business email">
          <Input id="business_email" name="business_email" type="email" defaultValue={business.business_email} required />
        </F>
        <F id="gstin" label="GSTIN">
          <Input id="gstin" name="gstin" defaultValue={business.gstin ?? ""} className="uppercase" maxLength={15} />
        </F>
        <F id="pan" label="PAN">
          <Input id="pan" name="pan" defaultValue={business.pan ?? ""} className="uppercase" maxLength={10} />
        </F>
        <F id="address" label="Address" className="sm:col-span-2">
          <Textarea id="address" name="address" defaultValue={business.address ?? ""} rows={2} />
        </F>
        <F id="state" label="State">
          <NativeSelect id="state" name="state" defaultValue={business.state ?? ""}>
            <option value="">—</option>
            {STATE_NAMES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </NativeSelect>
        </F>
        <F id="financial_year_start_month" label="Financial year starts">
          <NativeSelect id="financial_year_start_month" name="financial_year_start_month" defaultValue={String(business.financial_year_start_month)}>
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </NativeSelect>
        </F>
        <F id="currency" label="Currency">
          <NativeSelect id="currency" name="currency" defaultValue={business.currency}>
            <option value="INR">INR — Indian Rupee</option>
          </NativeSelect>
        </F>
        <F id="accounting_basis" label="Accounting basis">
          <NativeSelect id="accounting_basis" name="accounting_basis" defaultValue={business.accounting_basis}>
            <option value="accrual">Accrual</option>
            <option value="cash">Cash</option>
          </NativeSelect>
        </F>
      </fieldset>
      {canEdit ? (
        <div className="mt-5 flex justify-end border-t pt-4">
          <SubmitButton>Save changes</SubmitButton>
        </div>
      ) : (
        <p className="mt-4 text-xs text-muted-foreground">Only owners and admins can edit the business profile.</p>
      )}
    </ActionForm>
  );
}

export function InviteMemberForm() {
  return (
    <ActionForm action={inviteMemberAction} resetOnSuccess className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="inv-email">Email</Label>
        <Input id="inv-email" name="email" type="email" required />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="inv-role">Role</Label>
        <NativeSelect id="inv-role" name="role" defaultValue="accountant">
          <option value="admin">Admin</option>
          <option value="accountant">Accountant</option>
          <option value="reviewer">Reviewer</option>
          <option value="viewer">Viewer</option>
        </NativeSelect>
      </div>
      <SubmitButton className="w-full">Invite</SubmitButton>
    </ActionForm>
  );
}

export function RemoveMemberButton({ id }: { id: string }) {
  return (
    <ActionButton variant="ghost" size="xs" action={() => removeMemberAction(id)} confirm="Remove this member from the business?">
      Remove
    </ActionButton>
  );
}

export function GrantCaForm() {
  return (
    <ActionForm action={grantCaAccessAction} resetOnSuccess className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="code">Firm code</Label>
        <Input id="code" name="code" required placeholder="CA-XXXXXXXX" className="uppercase" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="level">Access level</Label>
        <NativeSelect id="level" name="level" defaultValue="full">
          <option value="full">Full bookkeeping — upload, edit, approve</option>
          <option value="review">Review & approve only</option>
          <option value="read">Read only</option>
        </NativeSelect>
      </div>
      <SubmitButton className="w-full">Grant access</SubmitButton>
    </ActionForm>
  );
}

export function CaAccessControls({ id, status, level }: { id: string; status: string; level: "full" | "review" | "read" }) {
  if (status === "requested") {
    return (
      <span className="flex gap-1.5">
        <ActionButton variant="ghost" size="xs" action={() => respondCaAccessAction(id, "decline")}>
          Decline
        </ActionButton>
        <ActionButton variant="default" size="xs" action={() => respondCaAccessAction(id, "approve", level)} confirm={`Grant this CA firm "${level}" access to your books?`}>
          Approve
        </ActionButton>
      </span>
    );
  }
  if (status === "active") {
    return (
      <ActionButton variant="destructive" size="xs" action={() => respondCaAccessAction(id, "revoke")} confirm="Revoke this firm's access immediately?">
        Revoke
      </ActionButton>
    );
  }
  return (
    <ActionButton variant="ghost" size="xs" action={() => respondCaAccessAction(id, "approve", level)}>
      Re-grant
    </ActionButton>
  );
}

export function BankAccountForm({ today }: { today: string }) {
  return (
    <ActionForm action={createBankAccountAction} resetOnSuccess className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="b-name">Account name</Label>
        <Input id="b-name" name="name" required placeholder="ICICI Current Account" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="b-bank">Bank</Label>
          <Input id="b-bank" name="bank_name" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="b-last4">Last 4 digits</Label>
          <Input id="b-last4" name="last4" maxLength={4} inputMode="numeric" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="b-ifsc">IFSC</Label>
          <Input id="b-ifsc" name="ifsc" className="uppercase" maxLength={11} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="b-open">Opening balance</Label>
          <Input id="b-open" name="opening_balance" type="number" step="0.01" defaultValue="0" />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="b-date">Opening balance date</Label>
        <Input id="b-date" name="opening_date" type="date" defaultValue={today} />
      </div>
      <SubmitButton className="w-full">Add bank account</SubmitButton>
    </ActionForm>
  );
}

export function ImportForm({ adapters }: { adapters: { value: string; label: string; howToExport: string }[] }) {
  return (
    <ActionForm action={validateImportAction} resetOnSuccess className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
      <div className="space-y-1.5">
        <Label htmlFor="imp-adapter">Export type</Label>
        <NativeSelect id="imp-adapter" name="adapter" required>
          {adapters.map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="imp-file">File (.csv or .xlsx, up to 5 MB)</Label>
        <Input id="imp-file" name="file" type="file" accept=".csv,.xlsx" required />
      </div>
      <SubmitButton pendingText="Validating…">Validate file</SubmitButton>
    </ActionForm>
  );
}
