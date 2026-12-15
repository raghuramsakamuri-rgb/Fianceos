import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { EmptyState, PageHeader, PageSkeleton, Panel, StateBadge, StatusBadge } from "@/components/app/primitives";
import { getAdminStore, getSessionUser } from "@/lib/auth/session";
import { getStaff } from "@/lib/auth/staff";
import { RULE_STATUS_LABELS, approverFirmIds, ensureRuleDrafts, listAllRules, taxYearFor } from "@/lib/services/tax";
import { ENTITY_LABELS } from "@/lib/tax/rules";
import type { TaxRuleConfig } from "@/lib/tax/engine";
import { formatDate, formatDateTime, todayISO } from "@/lib/dates";
import { DecideRuleForm, DraftVersionForm, SubmitRuleButton } from "./rules-client";

export const metadata: Metadata = { title: "Tax rules" };

export default function TaxRulesPage() {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <TaxRules />
    </Suspense>
  );
}

async function TaxRules() {
  const user = await getSessionUser();
  if (!user) redirect("/login?expired=1");
  const staff = await getStaff();
  const admin = getAdminStore();
  const memberships = (await admin.list("ca_firm_members", { where: [["user_id", "eq", user.id], ["status", "eq", "active"]] })).filter((m) => m.role === "firm_admin" || m.role === "reviewer");
  if (staff?.role !== "admin" && !memberships.length) redirect("/dashboard?denied=tax-rules");
  const today = todayISO();
  await ensureRuleDrafts(taxYearFor(today));
  let rules = await listAllRules(staff?.scope ?? "all");
  // Reviewers see only the versions they are eligible to decide, plus approved ones for reference.
  const eligible = new Map<string, boolean>();
  for (const r of rules) {
    const firms = await approverFirmIds(r);
    eligible.set(r.id, memberships.some((m) => firms.includes(m.ca_firm_id)));
  }
  if (staff?.role !== "admin") rules = rules.filter((r) => eligible.get(r.id));
  const ids = [...new Set(rules.flatMap((r) => [r.approved_by, r.created_by]).filter(Boolean))] as string[];
  const [users, firms, businesses] = await Promise.all([
    ids.length ? admin.list("users", { where: [["id", "in", ids]] }) : [],
    admin.list("ca_firms"),
    admin.list("businesses", { where: [["is_demo", "eq", true]] }),
  ]);
  const years = [...new Set(rules.map((r) => r.tax_year))].sort().reverse();
  return (
    <>
      <PageHeader
        eyebrow="Tax-rule library"
        title="Tax rules"
        description="Versioned rates, thresholds and instalment schedules used by the advance-tax engine. No version is used for a customer-facing figure until a CA at a partner firm approves it, with the date it was verified against official sources. FinanceOS does not ship approved rules."
      />
      {!rules.length ? (
        <Panel>
          <EmptyState icon={<ShieldCheck className="size-5" />} title="Nothing to review" description="Rule versions submitted for your firm's review appear here." />
        </Panel>
      ) : null}
      {years.map((y) => (
        <section key={y} className="mb-6">
          <h2 className="mb-2 text-sm font-semibold text-navy">Tax year {y}</h2>
          <div className="space-y-3">
            {rules
              .filter((r) => r.tax_year === y)
              .map((r) => {
                const c = r.config as unknown as TaxRuleConfig;
                const scoped = r.scope_business_id ? businesses.find((b) => b.id === r.scope_business_id) : null;
                return (
                  <Panel
                    key={r.id}
                    title={
                      <span className="flex flex-wrap items-center gap-2">
                        {r.label} <span className="text-xs font-normal text-muted-foreground">v{r.version}</span>
                        <StateBadge status={r.status} label={RULE_STATUS_LABELS[r.status]} />
                        {scoped ? <StatusBadge tone="warning" dot={false}>Fictional demo rule · {scoped.name}</StatusBadge> : null}
                      </span>
                    }
                    description={`${ENTITY_LABELS[r.entity_category]} · ${r.regime} · ${formatDate(r.effective_from)} – ${formatDate(r.effective_to)}`}
                  >
                    <div className="grid gap-4 text-xs md:grid-cols-3">
                      <div>
                        <div className="mb-1 font-semibold text-navy">Rates</div>
                        <ul className="space-y-0.5 text-muted-foreground">
                          {c.slabs?.map((s, i) => (
                            <li key={i}>
                              {s.rate}% {s.up_to === null ? (i ? "above" : "flat") : `up to ₹${s.up_to.toLocaleString("en-IN")}`}
                            </li>
                          ))}
                          {c.base_rate_by_turnover ? <li>{`${c.base_rate_by_turnover.rate}% if turnover ≤ ₹${c.base_rate_by_turnover.turnover_up_to.toLocaleString("en-IN")}, else ${c.base_rate_by_turnover.else_rate}%`}</li> : null}
                          {c.surcharge?.map((s, i) => (
                            <li key={`s${i}`}>
                              Surcharge {s.rate}% above ₹{s.above.toLocaleString("en-IN")}
                            </li>
                          ))}
                          <li>Cess {c.cess_rate}%</li>
                          {c.not_modelled?.length ? <li className="text-[#8a5a12]">Not modelled: {c.not_modelled.join("; ")}</li> : null}
                        </ul>
                      </div>
                      <div>
                        <div className="mb-1 font-semibold text-navy">Advance tax</div>
                        <ul className="space-y-0.5 text-muted-foreground">
                          <li>Applies when liability ≥ ₹{c.advance_tax_threshold?.toLocaleString("en-IN")}</li>
                          {c.instalments?.map((i) => (
                            <li key={i.due}>
                              {i.cumulative_pct}% by {i.due}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <div className="mb-1 font-semibold text-navy">Verification</div>
                        <ul className="space-y-0.5 text-muted-foreground">
                          <li>Last verified: {r.last_verified_on ? formatDate(r.last_verified_on) : <span className="text-[#8a5a12]">never</span>}</li>
                          {r.approved_at ? (
                            <li>
                              Approved by {users.find((u) => u.id === r.approved_by)?.full_name ?? "—"} ({firms.find((f) => f.id === r.approver_firm_id)?.name ?? "—"}, M.No. {r.approver_membership_no}) on {formatDateTime(r.approved_at)}
                            </li>
                          ) : null}
                          {r.approval_note ? <li>Note: {r.approval_note}</li> : null}
                        </ul>
                      </div>
                    </div>
                    <div className="mt-3 text-[11px] text-muted-foreground">Sources: {r.source_references.length ? r.source_references.join("; ") : "none recorded"}</div>
                    {staff?.role === "admin" && r.status !== "retired" ? (
                      <div className="mt-3 flex flex-wrap items-start gap-2">
                        {r.status === "draft" ? <SubmitRuleButton ruleId={r.id} /> : null}
                        <DraftVersionForm ruleId={r.id} label={r.label} config={JSON.stringify(r.config, null, 2)} sources={r.source_references} />
                      </div>
                    ) : null}
                    {eligible.get(r.id) && r.status === "pending_review" && r.created_by !== user.id && r.submitted_by !== user.id ? <DecideRuleForm ruleId={r.id} today={today} /> : null}
                  </Panel>
                );
              })}
          </div>
        </section>
      ))}
    </>
  );
}
