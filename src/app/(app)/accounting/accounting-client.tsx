"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Pencil, Plus, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ActionButton, ActionForm, SubmitButton } from "@/components/app/client-helpers";
import { createAccountAction, recordPaymentAction, savePartyAction, toggleAccountAction } from "@/app/actions/accounting";
import { STATE_NAMES } from "@/lib/gst";
import { formatINR } from "@/lib/money";
import type { PartyRow } from "@/lib/db/schema";

function useParamSetter() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (next: Record<string, string>) => {
    const sp = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    router.replace(`${pathname}?${sp.toString()}`);
  };
}

export function JournalFilter({ status, q }: { status: string; q: string }) {
  const set = useParamSetter();
  return (
    <div className="flex gap-2">
      <Input placeholder="Search" defaultValue={q} className="h-8 w-36" onKeyDown={(e) => e.key === "Enter" && set({ q: (e.target as HTMLInputElement).value })} />
      <NativeSelect aria-label="Status" value={status} onChange={(e) => set({ status: e.target.value })} className="w-40">
        <option value="">All statuses</option>
        <option value="posted">Posted</option>
        <option value="pending_approval">Pending approval</option>
        <option value="draft">Draft</option>
        <option value="rejected">Rejected</option>
      </NativeSelect>
    </div>
  );
}

export function LedgerFilter({ accounts, accountId, from, to }: { accounts: { id: string; label: string }[]; accountId: string; from: string; to: string }) {
  const set = useParamSetter();
  return (
    <div className="flex flex-wrap gap-2">
      <NativeSelect aria-label="Account" value={accountId} onChange={(e) => set({ account: e.target.value })} className="w-64">
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label}
          </option>
        ))}
      </NativeSelect>
      <Input type="date" aria-label="From" defaultValue={from} className="h-8 w-36" onBlur={(e) => e.target.value !== from && set({ from: e.target.value })} />
      <Input type="date" aria-label="To" defaultValue={to} className="h-8 w-36" onBlur={(e) => e.target.value !== to && set({ to: e.target.value })} />
    </div>
  );
}

export function AccountToggle({ id, active }: { id: string; active: boolean }) {
  return (
    <ActionButton variant="ghost" size="xs" action={() => toggleAccountAction(id, !active)}>
      {active ? "Deactivate" : "Activate"}
    </ActionButton>
  );
}

export function AccountForm() {
  const [type, setType] = React.useState("expense");
  return (
    <ActionForm action={createAccountAction} resetOnSuccess className="space-y-3">
      <div className="grid grid-cols-[90px_1fr] gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="code">Code</Label>
          <Input id="code" name="code" required inputMode="numeric" placeholder="6450" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="acc-name">Name</Label>
          <Input id="acc-name" name="name" required placeholder="Internet & telephone" />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="type">Type</Label>
        <NativeSelect id="type" name="type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="asset">Asset</option>
          <option value="liability">Liability</option>
          <option value="equity">Equity</option>
          <option value="revenue">Revenue</option>
          <option value="expense">Expense</option>
        </NativeSelect>
      </div>
      {type === "expense" ? (
        <div className="space-y-1.5">
          <Label htmlFor="category">Expense category</Label>
          <NativeSelect id="category" name="category" defaultValue="other">
            <option value="cogs">Cost of goods sold</option>
            <option value="marketing">Marketing</option>
            <option value="salaries">Salaries</option>
            <option value="rent">Rent</option>
            <option value="software">Software</option>
            <option value="travel">Travel</option>
            <option value="office">Office expenses</option>
            <option value="taxes">Taxes</option>
            <option value="other">Other expenses</option>
          </NativeSelect>
        </div>
      ) : null}
      <SubmitButton className="w-full">
        <Plus /> Add account
      </SubmitButton>
    </ActionForm>
  );
}

export function RecordPaymentButton({
  invoice,
  banks,
  today,
}: {
  invoice: { id: string; label: string; outstanding: number; direction: "sales" | "purchase" };
  banks: { id: string; name: string }[];
  today: string;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="xs" />}>
        <Wallet /> {invoice.direction === "sales" ? "Record receipt" : "Record payment"}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{invoice.direction === "sales" ? "Record customer receipt" : "Record vendor payment"}</DialogTitle>
          <DialogDescription>
            {invoice.label} · outstanding {formatINR(invoice.outstanding)}. This posts a balanced entry and updates the invoice.
          </DialogDescription>
        </DialogHeader>
        <ActionForm action={recordPaymentAction} onSuccess={() => setOpen(false)} className="space-y-3">
          <input type="hidden" name="invoiceId" value={invoice.id} />
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="amount">Amount (₹)</Label>
              <Input id="amount" name="amount" type="number" step="0.01" min="0.01" max={invoice.outstanding} defaultValue={invoice.outstanding} required className="num" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="paymentDate">Date</Label>
              <Input id="paymentDate" name="paymentDate" type="date" defaultValue={today} max={today} required />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bankAccountId">Bank account</Label>
            <NativeSelect id="bankAccountId" name="bankAccountId">
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="reference">Reference / UTR (optional)</Label>
            <Input id="reference" name="reference" />
          </div>
          <DialogFooter>
            <SubmitButton>Post payment</SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

export function PartyEditor({ table, accounts, party }: { table: "vendors" | "customers"; accounts: { id: string; label: string }[]; party?: PartyRow }) {
  const [open, setOpen] = React.useState(false);
  const noun = table === "vendors" ? "vendor" : "customer";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant={party ? "ghost" : "outline"} size="xs" />}>
        {party ? <Pencil /> : <Plus />} {party ? "Edit" : `Add ${noun}`}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{party ? `Edit ${party.name}` : `Add ${noun}`}</DialogTitle>
          <DialogDescription>A default account makes the Accounting Agent categorise this {noun}&apos;s documents automatically.</DialogDescription>
        </DialogHeader>
        <ActionForm action={(fd) => savePartyAction(table, party?.id ?? null, fd)} onSuccess={() => setOpen(false)} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="p-name">Name</Label>
            <Input id="p-name" name="name" defaultValue={party?.name} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="p-gstin">GSTIN</Label>
              <Input id="p-gstin" name="gstin" defaultValue={party?.gstin ?? ""} className="uppercase" maxLength={15} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="p-state">State</Label>
              <NativeSelect id="p-state" name="state" defaultValue={party?.state ?? ""}>
                <option value="">—</option>
                {STATE_NAMES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="p-email">Email</Label>
              <Input id="p-email" name="email" type="email" defaultValue={party?.email ?? ""} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="p-phone">Phone</Label>
              <Input id="p-phone" name="phone" defaultValue={party?.phone ?? ""} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="p-acc">Default account</Label>
            <NativeSelect id="p-acc" name="default_account_id" defaultValue={party?.default_account_id ?? ""}>
              <option value="">— Let the agent decide —</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </NativeSelect>
          </div>
          <DialogFooter>
            <SubmitButton>Save</SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
