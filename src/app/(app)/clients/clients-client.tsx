"use client";

import * as React from "react";
import { ActionButton, ActionForm, SubmitButton } from "@/components/app/client-helpers";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { createClientAction, createRequestAction, updateEngagementAction, updateOnboardingAction } from "@/app/actions/service";
import { openClientAction } from "@/app/actions/ca";
import { GST_STATES } from "@/lib/gst";

function Field({ label, htmlFor, hint, children, className }: { label: string; htmlFor: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <Label htmlFor={htmlFor} className="mb-1.5 block text-xs font-medium text-navy">
        {label}
      </Label>
      {children}
      {hint ? <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function Section({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-4 border-b py-6 first:pt-0 last:border-0 lg:grid-cols-[240px_1fr]">
      <div>
        <h2 className="text-[14px] font-semibold text-navy">{title}</h2>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}

export function NewClientForm({
  plans,
  operators,
  firms,
  today,
}: {
  plans: { id: string; name: string; description: string | null; inclusions: string[]; exclusions: string[]; requiresReview: boolean }[];
  operators: { id: string; name: string }[];
  firms: { id: string; name: string }[];
  today: string;
}) {
  const [planId, setPlanId] = React.useState(plans[1]?.id ?? plans[0]?.id ?? "");
  const plan = plans.find((p) => p.id === planId);
  return (
    <ActionForm action={createClientAction} className="rounded-xl border bg-card p-6 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <Section title="Business" description="As it appears on registration documents. GSTIN and PAN are validated (checksum and PAN match).">
        <Field label="Business name" htmlFor="name">
          <Input id="name" name="name" required placeholder="e.g. Bluewave Foods" />
        </Field>
        <Field label="Legal name" htmlFor="legal_name">
          <Input id="legal_name" name="legal_name" placeholder="e.g. Bluewave Foods Private Limited" />
        </Field>
        <Field label="Entity type" htmlFor="business_type">
          <NativeSelect id="business_type" name="business_type" defaultValue="Private Limited Company">
            {["Private Limited Company", "Public Limited Company", "Limited Liability Partnership", "Partnership Firm", "Sole Proprietorship", "One Person Company", "Trust / Society"].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Industry" htmlFor="industry">
          <Input id="industry" name="industry" placeholder="e.g. Packaged foods" />
        </Field>
        <Field label="GSTIN" htmlFor="gstin" hint="Leave blank if not registered">
          <Input id="gstin" name="gstin" className="uppercase" maxLength={15} />
        </Field>
        <Field label="PAN" htmlFor="pan">
          <Input id="pan" name="pan" className="uppercase" maxLength={10} />
        </Field>
        <Field label="Business email" htmlFor="business_email" hint="Used by CA firms to request access">
          <Input id="business_email" name="business_email" type="email" required />
        </Field>
        <Field label="State" htmlFor="state">
          <NativeSelect id="state" name="state" defaultValue="Karnataka">
            {[...new Set(Object.values(GST_STATES))].sort().map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Registered address" htmlFor="address" className="sm:col-span-2">
          <Textarea id="address" name="address" rows={2} />
        </Field>
      </Section>
      <Section title="Accounting" description="How the books are kept today and the year they run on.">
        <Field label="Financial year starts" htmlFor="financial_year_start_month">
          <NativeSelect id="financial_year_start_month" name="financial_year_start_month" defaultValue="4">
            {["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Accounting method" htmlFor="accounting_basis">
          <NativeSelect id="accounting_basis" name="accounting_basis" defaultValue="accrual">
            <option value="accrual">Accrual</option>
            <option value="cash">Cash</option>
          </NativeSelect>
        </Field>
        <Field label="Existing accounting software" htmlFor="existing_software">
          <NativeSelect id="existing_software" name="existing_software" defaultValue="">
            <option value="">None / spreadsheets</option>
            <option>Tally Prime</option>
            <option>Tally ERP 9</option>
            <option>Zoho Books</option>
            <option>QuickBooks</option>
            <option>Busy</option>
            <option>Other</option>
          </NativeSelect>
        </Field>
      </Section>
      <Section title="Service engagement" description="The plan sets the default scope and whether every monthly close needs CA review. You can edit the scope after creating the client.">
        <Field label="Service plan" htmlFor="plan_id">
          <NativeSelect id="plan_id" name="plan_id" value={planId} onChange={(e) => setPlanId(e.target.value)}>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Engagement start date" htmlFor="start_date">
          <Input id="start_date" name="start_date" type="date" required defaultValue={today} />
        </Field>
        {plan ? (
          <div className="rounded-lg bg-secondary/50 p-3 text-xs sm:col-span-2">
            <div className="font-medium text-navy">{plan.description}</div>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              <ul className="space-y-0.5 text-muted-foreground">
                {plan.inclusions.map((i) => (
                  <li key={i}>✓ {i}</li>
                ))}
              </ul>
              <ul className="space-y-0.5 text-muted-foreground">
                {plan.exclusions.map((i) => (
                  <li key={i}>✕ {i}</li>
                ))}
              </ul>
            </div>
            <div className="mt-2 text-muted-foreground">{plan.requiresReview ? "Monthly closes require CA review." : "Monthly closes do not require CA review."}</div>
          </div>
        ) : null}
        <Field label="Assigned FinanceOS operator" htmlFor="operator_user_id">
          <NativeSelect id="operator_user_id" name="operator_user_id" defaultValue={operators[0]?.id ?? ""}>
            <option value="">Assign later</option>
            {operators.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Assigned CA partner" htmlFor="ca_firm_id" hint="Gets review-level access under this engagement; the owner can see and revoke it">
          <NativeSelect id="ca_firm_id" name="ca_firm_id" defaultValue={firms[0]?.id ?? ""}>
            <option value="">Assign later</option>
            {firms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Notes" htmlFor="notes" className="sm:col-span-2">
          <Textarea id="notes" name="notes" rows={2} placeholder="Anything the team should know (optional)" />
        </Field>
      </Section>
      <Section title="Client-authorised user" description="The owner is invited as Business Owner. If they already have a FinanceOS account they get access immediately; otherwise on sign-up with this email.">
        <Field label="Owner's name" htmlFor="owner_name">
          <Input id="owner_name" name="owner_name" />
        </Field>
        <Field label="Owner's email" htmlFor="owner_email">
          <Input id="owner_email" name="owner_email" type="email" required />
        </Field>
      </Section>
      <div className="flex justify-end gap-2 pt-2">
        <SubmitButton pendingText="Creating client…">Create client</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function OpenWorkspaceButton({ businessId, next = "/dashboard", label = "Open workspace", variant = "outline" }: { businessId: string; next?: string; label?: string; variant?: "outline" | "default" | "ghost" }) {
  const [pending, start] = React.useTransition();
  return (
    <Button size="sm" variant={variant} disabled={pending} onClick={() => start(async () => void (await openClientAction(businessId, next)))}>
      {label}
    </Button>
  );
}

const STATUSES = [
  ["not_requested", "Not requested"],
  ["requested", "Requested"],
  ["received", "Received"],
  ["under_review", "Under review"],
  ["accepted", "Accepted"],
] as const;

export function OnboardingStatusSelect({ businessId, itemId, status, applicable }: { businessId: string; itemId: string; status: string; applicable: boolean }) {
  const [pending, start] = React.useTransition();
  return (
    <div className="flex items-center gap-2">
      <NativeSelect
        aria-label="Checklist status"
        className="w-36"
        disabled={pending || !applicable}
        value={status}
        onChange={(e) => start(async () => void (await updateOnboardingAction(businessId, itemId, { status: e.target.value })))}
      >
        {STATUSES.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </NativeSelect>
      <ActionButton variant="ghost" action={() => updateOnboardingAction(businessId, itemId, { applicable: !applicable })}>
        {applicable ? "Not applicable" : "Applicable"}
      </ActionButton>
    </div>
  );
}

export function RequestForm({ businessId, onboardingItemId, defaultTitle, compact = false }: { businessId: string; onboardingItemId?: string; defaultTitle?: string; compact?: boolean }) {
  const [open, setOpen] = React.useState(!compact);
  if (!open)
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Request from client
      </Button>
    );
  return (
    <ActionForm action={(fd) => createRequestAction(businessId, fd)} resetOnSuccess onSuccess={() => compact && setOpen(false)} className="grid gap-3 rounded-lg border bg-secondary/30 p-3 sm:grid-cols-[1fr_140px_150px]">
      {onboardingItemId ? <input type="hidden" name="onboarding_item_id" value={onboardingItemId} /> : null}
      <Input name="title" defaultValue={defaultTitle} placeholder="What do you need from the client?" required aria-label="Request title" />
      <NativeSelect name="type" defaultValue="document" aria-label="Request type">
        <option value="document">Document</option>
        <option value="information">Information</option>
        <option value="approval">Approval</option>
      </NativeSelect>
      <Input name="due_date" type="date" aria-label="Due date" />
      <Textarea name="description" rows={2} placeholder="Details (optional)" className="sm:col-span-3" aria-label="Details" />
      <div className="flex justify-end gap-2 sm:col-span-3">
        {compact ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        ) : null}
        <SubmitButton size="sm">Send request</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function EngagementEditor({
  businessId,
  engagement,
  plans,
  operators,
  firms,
}: {
  businessId: string;
  engagement: { status: string; plan_id: string | null; assigned_operator_id: string | null; assigned_ca_firm_id: string | null; close_requires_ca_review: boolean; inclusions: string[]; exclusions: string[]; client_responsibilities: string[]; financeos_responsibilities: string[]; ca_responsibilities: string[]; notes: string | null };
  plans: { id: string; name: string }[];
  operators: { id: string; name: string }[];
  firms: { id: string; name: string }[];
}) {
  return (
    <ActionForm action={(fd) => updateEngagementAction(businessId, fd)} className="grid gap-4 sm:grid-cols-2">
      <Field label="Status" htmlFor="status">
        <NativeSelect id="status" name="status" defaultValue={engagement.status}>
          <option value="onboarding">Onboarding</option>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="ended">Ended</option>
        </NativeSelect>
      </Field>
      <Field label="Plan" htmlFor="plan_id">
        <NativeSelect id="plan_id" name="plan_id" defaultValue={engagement.plan_id ?? ""}>
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="Operator" htmlFor="operator_user_id">
        <NativeSelect id="operator_user_id" name="operator_user_id" defaultValue={engagement.assigned_operator_id ?? ""}>
          <option value="">Unassigned</option>
          {operators.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="CA partner" htmlFor="ca_firm_id">
        <NativeSelect id="ca_firm_id" name="ca_firm_id" defaultValue={engagement.assigned_ca_firm_id ?? ""}>
          <option value="">Unassigned</option>
          {firms.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="Monthly close review" htmlFor="close_requires_ca_review">
        <NativeSelect id="close_requires_ca_review" name="close_requires_ca_review" defaultValue={String(engagement.close_requires_ca_review)}>
          <option value="true">CA review required</option>
          <option value="false">No CA review</option>
        </NativeSelect>
      </Field>
      <div />
      {(
        [
          ["inclusions", "Included services", engagement.inclusions],
          ["exclusions", "Excluded services", engagement.exclusions],
          ["client_responsibilities", "Client responsibilities", engagement.client_responsibilities],
          ["financeos_responsibilities", "FinanceOS responsibilities", engagement.financeos_responsibilities],
          ["ca_responsibilities", "CA partner responsibilities", engagement.ca_responsibilities],
        ] as const
      ).map(([name, label, value]) => (
        <Field key={name} label={label} htmlFor={name} hint="One per line" className={name === "ca_responsibilities" ? "sm:col-span-2" : undefined}>
          <Textarea id={name} name={name} rows={4} defaultValue={value.join("\n")} />
        </Field>
      ))}
      <Field label="Notes" htmlFor="notes" className="sm:col-span-2">
        <Textarea id="notes" name="notes" rows={2} defaultValue={engagement.notes ?? ""} />
      </Field>
      <div className="flex justify-end sm:col-span-2">
        <SubmitButton size="sm">Save engagement</SubmitButton>
      </div>
    </ActionForm>
  );
}
