"use client";

import * as React from "react";
import Link from "next/link";
import { Building2, Landmark } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { ActionForm, SubmitButton } from "@/components/app/client-helpers";
import { createBusinessAction, createFirmAction } from "@/app/actions/business";
import { STATE_NAMES } from "@/lib/gst";
import { cn } from "@/lib/utils";

const BUSINESS_TYPES = [
  "Private Limited Company",
  "LLP",
  "Partnership Firm",
  "Sole Proprietorship",
  "One Person Company",
  "Public Limited Company",
  "Trust / Society / Section 8",
];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function F({ id, label, children, help, className }: { id: string; label: string; children: React.ReactNode; help?: string; className?: string }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {help ? <p className="text-[11px] text-muted-foreground">{help}</p> : null}
    </div>
  );
}

export function OnboardingForms({ userName, userEmail, hasBusinesses }: { userName: string; userEmail: string; hasBusinesses: boolean }) {
  const [kind, setKind] = React.useState<"business" | "firm">("business");
  return (
    <div className="space-y-8">
      <div>
        <p className="text-sm text-muted-foreground">Welcome, {userName}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-navy">Set up your FinanceOS workspace</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {hasBusinesses ? (
            <>
              You already have access to a workspace. <Link className="text-brand hover:underline" href="/dashboard">Go to dashboard</Link> or add another below.
            </>
          ) : (
            "Tell us who you are. You can change these details later in Settings."
          )}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {(
          [
            { k: "business", icon: Building2, title: "I run a business", body: "Track revenue, expenses, cash and compliance. Invite your CA." },
            { k: "firm", icon: Landmark, title: "I'm a CA / accounting firm", body: "Manage multiple clients who grant you access." },
          ] as const
        ).map((o) => (
          <button
            key={o.k}
            type="button"
            onClick={() => setKind(o.k)}
            className={cn("rounded-xl border bg-card p-4 text-left transition-colors", kind === o.k ? "border-brand ring-3 ring-brand/15" : "hover:border-[#cfd5de]")}
          >
            <o.icon className={cn("size-5", kind === o.k ? "text-brand" : "text-muted-foreground")} />
            <div className="mt-3 text-sm font-semibold text-navy">{o.title}</div>
            <div className="mt-1 text-xs text-muted-foreground">{o.body}</div>
          </button>
        ))}
      </div>

      {kind === "business" ? (
        <ActionForm action={createBusinessAction} className="rounded-xl border bg-card p-5 sm:p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <F id="name" label="Business name" className="sm:col-span-2">
              <Input id="name" name="name" required placeholder="e.g. Sunrise Foods Pvt. Ltd." />
            </F>
            <F id="business_type" label="Business type">
              <NativeSelect id="business_type" name="business_type" defaultValue="Private Limited Company">
                {BUSINESS_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </NativeSelect>
            </F>
            <F id="business_email" label="Business email" help="CA firms use this to request access.">
              <Input id="business_email" name="business_email" type="email" required defaultValue={userEmail} />
            </F>
            <F id="gstin" label="GSTIN (optional)" help="15 characters — validated with its checksum.">
              <Input id="gstin" name="gstin" maxLength={15} className="uppercase" placeholder="29ABCDE1234F1Z5" />
            </F>
            <F id="pan" label="PAN (optional)">
              <Input id="pan" name="pan" maxLength={10} className="uppercase" placeholder="ABCDE1234F" />
            </F>
            <F id="address" label="Business address" className="sm:col-span-2">
              <Textarea id="address" name="address" rows={2} />
            </F>
            <F id="state" label="State">
              <NativeSelect id="state" name="state" defaultValue="Karnataka">
                {STATE_NAMES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </NativeSelect>
            </F>
            <F id="financial_year_start_month" label="Financial year starts in" help="Indian businesses normally use April.">
              <NativeSelect id="financial_year_start_month" name="financial_year_start_month" defaultValue="4">
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </NativeSelect>
            </F>
            <F id="currency" label="Currency">
              <NativeSelect id="currency" name="currency" defaultValue="INR">
                <option value="INR">INR — Indian Rupee</option>
              </NativeSelect>
            </F>
            <F id="accounting_basis" label="Accounting basis">
              <NativeSelect id="accounting_basis" name="accounting_basis" defaultValue="accrual">
                <option value="accrual">Accrual (recommended for companies)</option>
                <option value="cash">Cash</option>
              </NativeSelect>
            </F>
          </div>
          <div className="mt-6 flex items-center justify-between gap-4 border-t pt-5">
            <p className="text-xs text-muted-foreground">We&apos;ll create a GST-ready chart of accounts and a primary bank account for you.</p>
            <SubmitButton pendingText="Creating…">Create workspace</SubmitButton>
          </div>
        </ActionForm>
      ) : (
        <ActionForm action={createFirmAction} className="rounded-xl border bg-card p-5 sm:p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <F id="firm_name" label="Firm name" className="sm:col-span-2">
              <Input id="firm_name" name="firm_name" required placeholder="e.g. Iyer & Co. Chartered Accountants" />
            </F>
            <F id="firm_email" label="Firm email">
              <Input id="firm_email" name="firm_email" type="email" required defaultValue={userEmail} />
            </F>
            <F id="registration_number" label="Firm registration number (optional)">
              <Input id="registration_number" name="registration_number" />
            </F>
            <F id="phone" label="Phone (optional)">
              <Input id="phone" name="phone" />
            </F>
          </div>
          <div className="mt-6 flex items-center justify-between gap-4 border-t pt-5">
            <p className="text-xs text-muted-foreground">You&apos;ll be the Firm Admin. Clients grant access explicitly — you never see a business without consent.</p>
            <SubmitButton pendingText="Creating…">Create firm</SubmitButton>
          </div>
        </ActionForm>
      )}
    </div>
  );
}
