"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireActionContext } from "@/lib/auth/context";
import { getSessionUser } from "@/lib/auth/session";
import { requireStaff } from "@/lib/auth/staff";
import { runAction, formOptional, formString, type ActionResult } from "@/lib/actions";
import { parseMoney } from "@/lib/money";
import { todayISO } from "@/lib/dates";
import {
  createEstimate,
  decideRule,
  draftRuleVersion,
  recomputeEstimate,
  recordCredit,
  recordTaxPayment,
  setCreditStatus,
  submitEstimate,
  submitRuleForReview,
  verifyTaxPayment,
} from "@/lib/services/tax";
import { PermissionError } from "@/lib/auth/context";
import { ServiceError } from "@/lib/services/engagements";

const uuid = z.string().uuid();
const taxYear = z.string().regex(/^\d{4}-\d{2}$/);
const money = (fd: FormData, k: string) => parseMoney(formString(fd, k));

export async function createEstimateAction(fd: FormData): Promise<ActionResult> {
  let id = "";
  const r = await runAction(async () => {
    const ctx = await requireActionContext("edit");
    const labels = fd.getAll("adj_label").map(String);
    const kinds = fd.getAll("adj_kind").map(String);
    const amounts = fd.getAll("adj_amount").map((a) => parseMoney(a));
    const adjustments = labels
      .map((label, i) => ({ label: label.trim(), kind: kinds[i], amount: amounts[i] ?? 0 }))
      .filter((a) => a.label && a.amount);
    const row = await createEstimate(ctx, taxYear.parse(formString(fd, "tax_year")), {
      entity_category: formString(fd, "entity_category"),
      regime: formOptional(fd, "regime"),
      profit_basis: formString(fd, "profit_basis"),
      business_profit: money(fd, "business_profit"),
      other_income: money(fd, "other_income") ?? 0,
      turnover: money(fd, "turnover"),
      prior_year_tax: money(fd, "prior_year_tax"),
      adjustments,
      notes: formOptional(fd, "notes"),
    });
    id = row.id;
  });
  if (!r.ok) return r;
  redirect(`/compliance/tax/${id}`);
}

export async function recomputeEstimateAction(id: string): Promise<ActionResult> {
  let next = "";
  const r = await runAction(async () => {
    const ctx = await requireActionContext("edit");
    next = (await recomputeEstimate(ctx, uuid.parse(id))).id;
  });
  if (!r.ok) return r;
  redirect(`/compliance/tax/${next}`);
}

export async function submitEstimateAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    await submitEstimate(ctx, uuid.parse(id));
    refresh();
    return { message: "Sent to your CA partner for review" };
  });
}

export async function recordTaxPaymentAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    await recordTaxPayment(ctx, {
      tax_year: formString(fd, "tax_year"),
      tax_type: formString(fd, "tax_type"),
      payment_date: formString(fd, "payment_date"),
      amount: money(fd, "amount"),
      challan_reference: formOptional(fd, "challan_reference"),
      notes: formOptional(fd, "notes"),
    });
    refresh();
    return { message: "Tax payment recorded" };
  });
}

export async function verifyTaxPaymentAction(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    await verifyTaxPayment(ctx, uuid.parse(id));
    refresh();
    return { message: "Payment verified" };
  });
}

export async function recordCreditAction(fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("edit");
    await recordCredit(ctx, {
      tax_year: formString(fd, "tax_year"),
      kind: formString(fd, "kind"),
      deductor_name: formString(fd, "deductor_name"),
      deductor_tan: formOptional(fd, "deductor_tan"),
      section: formOptional(fd, "section"),
      quarter: formOptional(fd, "quarter"),
      gross_amount: money(fd, "gross_amount") ?? 0,
      tax_amount: money(fd, "tax_amount"),
      source: formString(fd, "source"),
    });
    refresh();
    return { message: "Credit recorded as unverified" };
  });
}

export async function setCreditStatusAction(id: string, status: "unverified" | "verified" | "mismatch"): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireActionContext("approve");
    await setCreditStatus(ctx, uuid.parse(id), z.enum(["unverified", "verified", "mismatch"]).parse(status));
    refresh();
    return { message: "Credit updated" };
  });
}

export async function draftRuleAction(baseRuleId: string, fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const actor = await requireStaff(["admin"]);
    let config: unknown;
    try {
      config = JSON.parse(formString(fd, "config"));
    } catch {
      throw new ServiceError("The configuration is not valid JSON.");
    }
    await draftRuleVersion(actor, uuid.parse(baseRuleId), { config, label: formString(fd, "label"), sources: formString(fd, "sources").split("\n").map((s) => s.trim()) });
    refresh();
    return { message: "New draft version saved" };
  });
}

export async function submitRuleAction(ruleId: string): Promise<ActionResult> {
  return runAction(async () => {
    const actor = await requireStaff(["admin"]);
    await submitRuleForReview(actor, uuid.parse(ruleId));
    refresh();
    return { message: "Submitted for professional review" };
  });
}

export async function decideRuleAction(ruleId: string, decision: "approve" | "reject", fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await getSessionUser();
    if (!user) throw new PermissionError("Your session has expired. Please sign in again.");
    await decideRule(user, uuid.parse(ruleId), z.enum(["approve", "reject"]).parse(decision), {
      lastVerifiedOn: formOptional(fd, "last_verified_on"),
      membershipNo: formOptional(fd, "membership_no"),
      note: formString(fd, "note"),
      today: todayISO(),
    });
    refresh();
    return { message: decision === "approve" ? "Rule approved for customer-facing estimates" : "Rule returned to draft" };
  });
}
