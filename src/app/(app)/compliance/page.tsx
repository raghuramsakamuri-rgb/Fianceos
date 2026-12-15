import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { AlertTriangle, CalendarClock, ShieldAlert, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, PageHeader, PageSkeleton, Panel, StatCard, StatusBadge } from "@/components/app/primitives";
import { requirePageContext } from "@/lib/auth/context";
import { CATEGORY_LABELS_COMPLIANCE, generateReminders, isOverdue, listTasks } from "@/lib/services/compliance";
import { listCaAccess } from "@/lib/services/ca";
import { listMembers } from "@/lib/services/businesses";
import { runComplianceChecks } from "@/lib/agents/compliance-agent";
import { COMPLIANCE_RULES, STATUTORY_DISCLAIMER } from "@/config/compliance-rules";
import { addMonths, diffDays, formatDate, financialYear } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { GenerateTasksForm, NewTaskForm, TaskControls } from "./compliance-client";
import { TabLinks } from "@/components/app/tab-links";
import { AdvanceTaxTab, GstTab, PaymentsTab } from "./tax-tabs";

export const metadata: Metadata = { title: "Tax & Compliance" };

const TABS = [
  { key: "calendar", label: "Compliance calendar" },
  { key: "tax", label: "Advance tax" },
  { key: "payments", label: "Tax payments & TDS" },
  { key: "gst", label: "GST summary" },
];

export default function CompliancePage(props: PageProps<"/compliance">) {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <ComplianceRouter searchParams={props.searchParams} />
    </Suspense>
  );
}

async function ComplianceRouter({ searchParams }: { searchParams: PageProps<"/compliance">["searchParams"] }) {
  const sp = await searchParams;
  const tab = typeof sp.tab === "string" && TABS.some((t) => t.key === sp.tab) ? sp.tab : "calendar";
  const ctx = await requirePageContext();
  const header = (
    <>
      <PageHeader
        eyebrow={ctx.business.name}
        title="Tax & Compliance"
        description="Deadlines, advance-tax workings, tax payments and GST figures. Everything here is a working paper for professional review — FinanceOS does not file returns, pay tax or act as a tax professional."
      />
      <TabLinks tabs={TABS} active={tab} base="/compliance" />
    </>
  );
  if (tab === "tax") return <>{header}<AdvanceTaxTab ctx={ctx} /></>;
  if (tab === "payments") return <>{header}<PaymentsTab ctx={ctx} /></>;
  if (tab === "gst") return <>{header}<GstTab ctx={ctx} /></>;
  return <>{header}<Compliance /></>;
}

async function Compliance() {
  const ctx = await requirePageContext();
  await generateReminders(ctx);
  const [tasks, access, members, findings, docs] = await Promise.all([
    listTasks(ctx),
    listCaAccess(ctx),
    listMembers(ctx),
    runComplianceChecks(ctx),
    ctx.db.list("documents", { where: [["business_id", "eq", ctx.business.id]] }),
  ]);
  const assignees = [
    ...access.filter((a) => a.status === "active" && a.firm).map((a) => ({ value: `firm:${a.ca_firm_id}`, label: `${a.firm!.name} (CA firm)` })),
    ...members.filter((m) => m.user).map((m) => ({ value: `user:${m.user_id}`, label: `${m.user!.full_name ?? m.user!.email} (${m.role})` })),
  ];
  const assigneeLabel = (t: (typeof tasks)[number]) =>
    t.assigned_ca_firm_id ? access.find((a) => a.ca_firm_id === t.assigned_ca_firm_id)?.firm?.name : t.assigned_user_id ? members.find((m) => m.user_id === t.assigned_user_id)?.user?.full_name : null;
  const open = tasks.filter((t) => t.status === "pending" || t.status === "in_progress");
  const overdue = open.filter((t) => isOverdue(t, ctx.today));
  const dueSoon = open.filter((t) => !isOverdue(t, ctx.today) && diffDays(t.due_date, ctx.today) <= 14);
  const done = tasks.filter((t) => t.status === "completed" || t.status === "not_applicable");
  const fy = financialYear(ctx.today, ctx.business.financial_year_start_month);
  const docsByTask = new Map<string, number>();
  for (const d of docs) if (d.compliance_task_id) docsByTask.set(d.compliance_task_id, (docsByTask.get(d.compliance_task_id) ?? 0) + 1);

  const renderTask = (t: (typeof tasks)[number]) => {
    const days = diffDays(t.due_date, ctx.today);
    const late = isOverdue(t, ctx.today);
    return (
      <li key={t.id} className={cn("grid gap-3 px-4 py-3 md:grid-cols-[1fr_auto] md:items-center", late && "bg-danger-soft/30")}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-navy">{t.title}</span>
            {t.source === "statutory_rule" ? (
              <StatusBadge tone="navy" dot={false}>
                Statutory
              </StatusBadge>
            ) : (
              <StatusBadge tone="neutral" dot={false}>
                Manual reminder
              </StatusBadge>
            )}
            <StatusBadge tone="info" dot={false}>
              {CATEGORY_LABELS_COMPLIANCE[t.category]}
            </StatusBadge>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className={cn(late && "font-medium text-danger")}>
              Due {formatDate(t.due_date)}
              {t.status === "completed" || t.status === "not_applicable" ? "" : late ? ` · ${-days} day(s) overdue` : ` · in ${days} day(s)`}
            </span>
            {t.form_name ? <span>Form {t.form_name}</span> : null}
            {assigneeLabel(t) ? <span>Assigned to {assigneeLabel(t)}</span> : null}
            <span>Reminder {t.reminder_days_before}d before</span>
            {docsByTask.get(t.id) ? (
              <Link className="text-brand hover:underline" href={`/documents`}>
                {docsByTask.get(t.id)} supporting doc(s)
              </Link>
            ) : null}
          </div>
          {t.source === "statutory_rule" ? <p className="mt-1 text-[11px] text-muted-foreground">Rule-derived date — verify extensions on the official portal before filing.</p> : t.description ? <p className="mt-1 text-[11px] text-muted-foreground">{t.description}</p> : null}
        </div>
        <TaskControls task={{ id: t.id, status: t.status, assignee: t.assigned_ca_firm_id ? `firm:${t.assigned_ca_firm_id}` : t.assigned_user_id ? `user:${t.assigned_user_id}` : "" }} assignees={assignees} canEdit={ctx.can("edit")} canStatus={ctx.can("edit") || ctx.can("approve")} />
      </li>
    );
  };

  return (
    <>
      {ctx.can("upload") ? (
        <div className="-mt-2 mb-3 flex justify-end">
          <Button render={<Link href="/documents" />} variant="outline" size="sm">
            <Upload /> Upload supporting documents
          </Button>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Overdue" value={overdue.length} tone={overdue.length ? "danger" : "success"} />
        <StatCard label="Due in 14 days" value={dueSoon.length} />
        <StatCard label="Open tasks" value={open.length} />
        <StatCard label="Completed" value={done.length} footer={<span className="text-xs text-muted-foreground">{fy.label}</span>} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1fr_360px] [&>*]:min-w-0">
        <div className="space-y-4">
          <Panel title="Open tasks" bodyClassName="p-0">
            {open.length ? (
              <ul className="divide-y">{open.map(renderTask)}</ul>
            ) : (
              <div className="p-4">
                <EmptyState icon={<CalendarClock className="size-5" />} title="No open compliance tasks" description="Generate statutory deadlines or add your own reminders." />
              </div>
            )}
          </Panel>
          {done.length ? (
            <Panel title="Completed & not applicable" bodyClassName="p-0">
              <ul className="divide-y">{done.slice(-15).reverse().map(renderTask)}</ul>
            </Panel>
          ) : null}
        </div>
        <div className="space-y-4">
          <Panel
            title={
              <span className="flex items-center gap-2">
                <ShieldAlert className="size-4 text-brand" /> Compliance agent findings
              </span>
            }
            description="Deterministic checks for missing documents and data gaps."
          >
            {findings.length ? (
              <ul className="space-y-2.5">
                {findings.map((f) => (
                  <li key={f.title}>
                    <Link href={f.href} className="block rounded-lg border p-2.5 hover:bg-secondary/50">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-navy">
                        <AlertTriangle className={cn("size-3.5", f.severity === "high" ? "text-danger" : f.severity === "medium" ? "text-warning" : "text-muted-foreground")} />
                        {f.title}
                      </div>
                      <p className="mt-1 text-[11px] text-muted-foreground">{f.detail}</p>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">No gaps found.</p>
            )}
          </Panel>
          {ctx.can("edit") ? (
            <>
              <Panel title="Generate statutory deadlines" description={STATUTORY_DISCLAIMER}>
                <GenerateTasksForm
                  rules={COMPLIANCE_RULES.map((r) => ({ id: r.id, label: `${r.form} — ${r.title}`, appliesTo: r.appliesTo }))}
                  from={ctx.today}
                  to={addMonths(ctx.today, 3)}
                />
              </Panel>
              <Panel title="Add a reminder" description="Manual reminders are labelled separately from statutory deadlines.">
                <NewTaskForm assignees={assignees} today={ctx.today} />
              </Panel>
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}
