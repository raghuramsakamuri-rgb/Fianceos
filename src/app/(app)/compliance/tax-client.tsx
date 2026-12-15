"use client";

import * as React from "react";
import { ActionButton, ActionForm, SubmitButton } from "@/components/app/client-helpers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { createEstimateAction, recomputeEstimateAction, recordCreditAction, recordTaxPaymentAction, setCreditStatusAction, submitEstimateAction, verifyTaxPaymentAction } from "@/app/actions/tax";

const F = ({ label, htmlFor, hint, children, className }: { label: string; htmlFor: string; hint?: string; children: React.ReactNode; className?: string }) => (
  <div className={className}>
    <Label htmlFor={htmlFor} className="mb-1.5 block text-xs font-medium text-navy">
      {label}
    </Label>
    {children}
    {hint ? <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p> : null}
  </div>
);

export function NewEstimateForm({
  taxYear,
  regimes,
  entityLabels,
  defaultEntity,
  figures,
}: {
  taxYear: string;
  regimes: Record<string, { value: string; label: string }[]>;
  entityLabels: Record<string, string>;
  defaultEntity: string;
  figures: { ytdProfit: number; annualisedProfit: number | null; ytdRevenue: number; monthsElapsed: number };
}) {
  const [entity, setEntity] = React.useState(defaultEntity);
  const [basis, setBasis] = React.useState("annualised_books");
  const [adj, setAdj] = React.useState(1);
  const inr = (n: number | null) => (n === null ? "—" : `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
  return (
    <ActionForm action={createEstimateAction} className="grid gap-4 sm:grid-cols-2">
      <input type="hidden" name="tax_year" value={taxYear} />
      <F label="Entity type" htmlFor="entity_category">
        <NativeSelect id="entity_category" name="entity_category" value={entity} onChange={(e) => setEntity(e.target.value)}>
          {Object.entries(entityLabels).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </NativeSelect>
      </F>
      <F label="Tax regime" htmlFor="regime" hint="Confirm with the client and CA; leave unconfirmed if unknown">
        <NativeSelect id="regime" name="regime" key={entity} defaultValue="">
          <option value="">Not confirmed yet</option>
          {(regimes[entity] ?? []).map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </NativeSelect>
      </F>
      <F label="Profit basis" htmlFor="profit_basis" className="sm:col-span-2">
        <NativeSelect id="profit_basis" name="profit_basis" value={basis} onChange={(e) => setBasis(e.target.value)}>
          <option value="annualised_books">Annualise profit in the books ({inr(figures.annualisedProfit)} from {figures.monthsElapsed} month(s))</option>
          <option value="books_to_date">Profit in the books to date ({inr(figures.ytdProfit)})</option>
          <option value="operator_estimate">Enter an estimate for the full year</option>
        </NativeSelect>
      </F>
      {basis === "operator_estimate" ? (
        <F label="Estimated business profit for the year (₹)" htmlFor="business_profit" className="sm:col-span-2">
          <Input id="business_profit" name="business_profit" inputMode="decimal" required />
        </F>
      ) : null}
      <F label="Other income (₹)" htmlFor="other_income" hint="Interest, rent, capital gains — as advised">
        <Input id="other_income" name="other_income" inputMode="decimal" defaultValue="0" />
      </F>
      <F label="Turnover for the rate test (₹)" htmlFor="turnover" hint={`Books to date: ${inr(figures.ytdRevenue)}. Some rates depend on a prior-year turnover limit.`}>
        <Input id="turnover" name="turnover" inputMode="decimal" />
      </F>
      <F label="Prior-year tax (₹, optional)" htmlFor="prior_year_tax" hint="Shown to the reviewer for comparison">
        <Input id="prior_year_tax" name="prior_year_tax" inputMode="decimal" />
      </F>
      <div className="sm:col-span-2">
        <div className="mb-1.5 text-xs font-medium text-navy">Adjustments (disallowances, deductions — as advised)</div>
        <div className="space-y-2">
          {Array.from({ length: adj }).map((_, i) => (
            <div key={i} className="grid grid-cols-[1fr_130px_140px] gap-2">
              <Input name="adj_label" placeholder="e.g. Disallowed expenses" aria-label="Adjustment" />
              <NativeSelect name="adj_kind" defaultValue="addition" aria-label="Kind">
                <option value="addition">Add</option>
                <option value="deduction">Deduct</option>
              </NativeSelect>
              <Input name="adj_amount" inputMode="decimal" placeholder="₹" aria-label="Amount" />
            </div>
          ))}
        </div>
        {adj < 8 ? (
          <Button type="button" variant="ghost" size="sm" className="mt-1" onClick={() => setAdj(adj + 1)}>
            + Add adjustment
          </Button>
        ) : null}
      </div>
      <F label="Notes for the reviewer" htmlFor="notes" className="sm:col-span-2">
        <Textarea id="notes" name="notes" rows={2} />
      </F>
      <div className="flex items-center justify-between gap-3 sm:col-span-2">
        <p className="text-[11px] text-muted-foreground">Computed by the deterministic tax engine from an approved rule version. No AI produces any figure.</p>
        <SubmitButton pendingText="Computing…">Prepare draft estimate</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function EstimateActions({ id, status, canSubmit }: { id: string; status: string; canSubmit: boolean }) {
  if (status !== "draft" && status !== "changes_requested") return null;
  return (
    <span className="flex gap-2">
      <ActionButton action={() => recomputeEstimateAction(id)}>Recompute from latest records</ActionButton>
      <ActionButton variant="default" disabled={!canSubmit} action={() => submitEstimateAction(id)} confirm="Send this draft to your CA partner for review?">
        Send to CA for review
      </ActionButton>
    </span>
  );
}

export function PaymentForm({ taxYear, today }: { taxYear: string; today: string }) {
  return (
    <ActionForm action={recordTaxPaymentAction} resetOnSuccess className="grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="tax_year" value={taxYear} />
      <F label="Type" htmlFor="tax_type">
        <NativeSelect id="tax_type" name="tax_type" defaultValue="advance_tax">
          <option value="advance_tax">Advance tax</option>
          <option value="self_assessment">Self-assessment tax</option>
          <option value="tds_deposit">TDS deposit</option>
          <option value="other">Other</option>
        </NativeSelect>
      </F>
      <F label="Payment date" htmlFor="payment_date">
        <Input id="payment_date" name="payment_date" type="date" max={today} required />
      </F>
      <F label="Amount (₹)" htmlFor="amount">
        <Input id="amount" name="amount" inputMode="decimal" required />
      </F>
      <F label="Challan reference (CIN/BSR)" htmlFor="challan_reference">
        <Input id="challan_reference" name="challan_reference" />
      </F>
      <F label="Notes" htmlFor="pay_notes" className="sm:col-span-2">
        <Input id="pay_notes" name="notes" />
      </F>
      <div className="flex items-center justify-between sm:col-span-2">
        <p className="text-[11px] text-muted-foreground">Records a payment the client already made. FinanceOS never makes tax payments.</p>
        <SubmitButton size="sm">Record payment</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function CreditForm({ taxYear }: { taxYear: string }) {
  return (
    <ActionForm action={recordCreditAction} resetOnSuccess className="grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="tax_year" value={taxYear} />
      <F label="Kind" htmlFor="kind">
        <NativeSelect id="kind" name="kind" defaultValue="tds">
          <option value="tds">TDS</option>
          <option value="tcs">TCS</option>
        </NativeSelect>
      </F>
      <F label="Source" htmlFor="source">
        <NativeSelect id="source" name="source" defaultValue="form_26as">
          <option value="form_26as">Form 26AS</option>
          <option value="ais">AIS</option>
          <option value="certificate">TDS certificate</option>
          <option value="client_provided">Client provided</option>
        </NativeSelect>
      </F>
      <F label="Deductor" htmlFor="deductor_name">
        <Input id="deductor_name" name="deductor_name" required />
      </F>
      <F label="Deductor TAN" htmlFor="deductor_tan">
        <Input id="deductor_tan" name="deductor_tan" className="uppercase" maxLength={10} />
      </F>
      <F label="Section" htmlFor="section">
        <Input id="section" name="section" placeholder="e.g. 194J" />
      </F>
      <F label="Quarter" htmlFor="quarter">
        <NativeSelect id="quarter" name="quarter" defaultValue="">
          <option value="">—</option>
          <option>Q1</option>
          <option>Q2</option>
          <option>Q3</option>
          <option>Q4</option>
        </NativeSelect>
      </F>
      <F label="Amount paid / credited (₹)" htmlFor="gross_amount">
        <Input id="gross_amount" name="gross_amount" inputMode="decimal" />
      </F>
      <F label="Tax deducted / collected (₹)" htmlFor="tax_amount">
        <Input id="tax_amount" name="tax_amount" inputMode="decimal" required />
      </F>
      <div className="flex items-center justify-between sm:col-span-2">
        <p className="text-[11px] text-muted-foreground">New credits are unverified and are not used in estimates until verified.</p>
        <SubmitButton size="sm">Record credit</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function VerifyPaymentButton({ id }: { id: string }) {
  return <ActionButton action={() => verifyTaxPaymentAction(id)}>Verify</ActionButton>;
}

export function CreditStatusButtons({ id, status }: { id: string; status: string }) {
  return (
    <span className="flex gap-1.5">
      {status !== "verified" ? <ActionButton action={() => setCreditStatusAction(id, "verified")}>Verify</ActionButton> : null}
      {status !== "mismatch" ? (
        <ActionButton variant="ghost" action={() => setCreditStatusAction(id, "mismatch")}>
          Mismatch
        </ActionButton>
      ) : null}
    </span>
  );
}
