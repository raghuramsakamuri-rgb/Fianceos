import type { Metadata } from "next";
import { Suspense } from "react";
import { CheckCircle2, CircleDashed } from "lucide-react";
import { PageHeader, PageSkeleton, Panel, StateBadge, StatusBadge, Amount } from "@/components/app/primitives";
import { TabLinks } from "@/components/app/tab-links";
import { requirePageContext, type BusinessContext } from "@/lib/auth/context";
import { listMembers } from "@/lib/services/businesses";
import { listCaAccess } from "@/lib/services/ca";
import { listBankAccounts } from "@/lib/services/bank";
import { getAdminStore } from "@/lib/auth/session";
import { ACCESS_LEVEL_LABELS, ROLE_CAPABILITIES, ROLE_LABELS } from "@/lib/auth/permissions";
import { appMode, env, isOpenAIConfigured, isSupabaseConfigured } from "@/lib/env";
import { formatDateTime } from "@/lib/dates";
import { BankAccountForm, BusinessProfileForm, CaAccessControls, GrantCaForm, ImportForm, InviteMemberForm, RemoveMemberButton } from "./settings-client";
import { ADAPTERS } from "@/lib/integrations/adapters";
import { listImports } from "@/lib/services/imports";

export const metadata: Metadata = { title: "Settings" };

const TABS = [
  { key: "profile", label: "Business profile" },
  { key: "team", label: "Team & roles" },
  { key: "ca", label: "CA access" },
  { key: "banks", label: "Bank accounts" },
  { key: "integrations", label: "Integrations" },
  { key: "audit", label: "Audit log" },
];

export default function SettingsPage(props: PageProps<"/settings">) {
  return (
    <Suspense fallback={<PageSkeleton rows={1} />}>
      <Settings searchParams={props.searchParams} />
    </Suspense>
  );
}

async function Settings({ searchParams }: { searchParams: PageProps<"/settings">["searchParams"] }) {
  const ctx = await requirePageContext();
  const sp = await searchParams;
  const tab = typeof sp.tab === "string" && TABS.some((t) => t.key === sp.tab) ? sp.tab : "profile";
  const access = await listCaAccess(ctx);
  return (
    <>
      <PageHeader title="Settings" description={`${ctx.business.name} · you are ${ROLE_LABELS[ctx.role]}${ctx.via === "ca" ? " (via CA access)" : ""}`} />
      <TabLinks base="/settings" active={tab} tabs={TABS.map((t) => (t.key === "ca" ? { ...t, count: access.filter((a) => a.status === "requested").length } : t))} />
      {tab === "profile" ? (
        <Panel title="Business profile">
          <BusinessProfileForm business={ctx.business} canEdit={ctx.can("manage")} />
        </Panel>
      ) : null}
      {tab === "team" ? <Team ctx={ctx} /> : null}
      {tab === "ca" ? <CaAccess ctx={ctx} access={access} /> : null}
      {tab === "banks" ? <Banks ctx={ctx} /> : null}
      {tab === "integrations" ? (
        <div className="space-y-6">
          <Integrations />
          <Imports ctx={ctx} />
        </div>
      ) : null}
      {tab === "audit" ? <AuditLog ctx={ctx} /> : null}
    </>
  );
}

async function Team({ ctx }: { ctx: BusinessContext }) {
  const members = await listMembers(ctx);
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_340px] [&>*]:min-w-0">
      <Panel title="Members" bodyClassName="p-0">
        <ul className="divide-y">
          {members.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-medium text-navy">{m.user?.full_name ?? m.invited_email}</span>
                <span className="text-xs text-muted-foreground">{m.user?.email ?? "Invitation pending — accepted when they sign up"}</span>
              </span>
              <span className="flex items-center gap-2">
                <StatusBadge tone="neutral" dot={false}>
                  {ROLE_LABELS[m.role]}
                </StatusBadge>
                <StateBadge status={m.status} />
                {ctx.can("manage") && m.role !== "owner" ? <RemoveMemberButton id={m.id} /> : null}
              </span>
            </li>
          ))}
        </ul>
      </Panel>
      <div className="space-y-4">
        {ctx.can("manage") ? (
          <Panel title="Invite a teammate">
            <InviteMemberForm />
          </Panel>
        ) : null}
        <Panel title="What each role can do">
          <ul className="space-y-2 text-xs">
            {(Object.keys(ROLE_CAPABILITIES) as (keyof typeof ROLE_CAPABILITIES)[]).map((r) => (
              <li key={r}>
                <span className="font-medium text-navy">{ROLE_LABELS[r]}:</span> <span className="text-muted-foreground">{ROLE_CAPABILITIES[r].join(", ")}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}

function CaAccess({ ctx, access }: { ctx: BusinessContext; access: Awaited<ReturnType<typeof listCaAccess>> }) {
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_340px] [&>*]:min-w-0">
      <Panel title="CA firms with access" description="CA firms only see your books after you approve. You can change the level or revoke at any time." bodyClassName="p-0">
        {access.length ? (
          <ul className="divide-y">
            {access.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                <span>
                  <span className="font-medium text-navy">{a.firm?.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {ACCESS_LEVEL_LABELS[a.access_level]} · {a.granted_at ? `granted ${formatDateTime(a.granted_at)}` : `requested ${formatDateTime(a.created_at)}`}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <StateBadge status={a.status} />
                  {ctx.can("manage") ? <CaAccessControls id={a.id} status={a.status} level={a.access_level} /> : null}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">No CA firm has access to this business.</p>
        )}
      </Panel>
      {ctx.can("manage") ? (
        <Panel title="Grant access with a firm code" description="Ask your CA for their FinanceOS firm code.">
          <GrantCaForm />
        </Panel>
      ) : null}
    </div>
  );
}

async function Banks({ ctx }: { ctx: BusinessContext }) {
  const banks = await listBankAccounts(ctx);
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_340px] [&>*]:min-w-0">
      <Panel title="Bank accounts" bodyClassName="p-0">
        <ul className="divide-y">
          {banks.map((b) => (
            <li key={b.id} className="flex items-center justify-between px-4 py-3 text-sm">
              <span>
                <span className="font-medium text-navy">{b.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {[b.bank_name, b.account_number_masked, b.ifsc].filter(Boolean).join(" · ") || "No bank details"}
                </span>
              </span>
              <span className="text-xs text-muted-foreground">
                Opening <Amount value={b.opening_balance} />
              </span>
            </li>
          ))}
        </ul>
        <p className="border-t px-4 py-2 text-[11px] text-muted-foreground">Only the last 4 digits of account numbers are stored.</p>
      </Panel>
      {ctx.can("edit") ? (
        <Panel title="Add bank account" description="A ledger account is created automatically; the opening balance is posted as an opening entry.">
          <BankAccountForm today={ctx.today} />
        </Panel>
      ) : null}
    </div>
  );
}

function Integrations() {
  const rows = [
    {
      name: "Database & authentication",
      on: isSupabaseConfigured(),
      onText: "Supabase Postgres with Row Level Security, Supabase Auth and private Storage.",
      offText: "Local mode: embedded JSON store, local password auth and local file storage. Not for production — set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY.",
    },
    {
      name: "AI (OpenAI)",
      on: isOpenAIConfigured(),
      onText: `Document extraction & OCR, categorisation fallback and assistant wording via ${env.openaiModel}.`,
      offText: "Rule-based mode: text-PDF parser, keyword categorisation and a deterministic assistant. AI extraction for scans and photos can be switched on by your FinanceOS administrator.",
    },
    { name: "Email delivery", on: isSupabaseConfigured(), onText: "Auth emails (confirmation, password reset) are sent by Supabase Auth.", offText: "No email provider. Invitations are accepted when the invitee signs up with the invited email." },
    { name: "Tally / Zoho Books", on: false, offLabel: "File import only", onText: "", offText: "No live connection. Upload a Trial Balance or ledger/account export below; FinanceOS validates it and keeps the result for the team. Nothing is posted from an import." },
    { name: "Bank feeds / GST portal", on: false, onText: "", offText: "Not integrated in this MVP. Statements are imported from CSV/XLSX; returns are filed outside FinanceOS." },
  ];
  return (
    <Panel title="Integrations" description={`Running in ${appMode() === "supabase" ? "Supabase" : "local"} mode.`}>
      <ul className="divide-y">
        {rows.map((r) => (
          <li key={r.name} className="flex gap-3 py-3">
            {r.on ? <CheckCircle2 className="mt-0.5 size-4 text-success" /> : <CircleDashed className="mt-0.5 size-4 text-muted-foreground" />}
            <div>
              <div className="text-sm font-medium text-navy">
                {r.name} {r.on ? <StatusBadge tone="success">Connected</StatusBadge> : <StatusBadge tone="neutral">{"offLabel" in r ? r.offLabel : "Mock / not configured"}</StatusBadge>}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">{r.on ? r.onText : r.offText}</p>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

async function Imports({ ctx }: { ctx: BusinessContext }) {
  const rows = await listImports(ctx);
  const adapters = ADAPTERS.map((a) => ({ value: `${a.source}:${a.kind}`, label: a.label, howToExport: a.howToExport }));
  return (
    <Panel title="File imports — Tally & Zoho Books" description="File import only: export a report from Tally or Zoho Books and upload it here. FinanceOS checks every row (and that a trial balance balances) and records the result. It does not connect to Tally or Zoho, and it never posts entries from a file.">
      {ctx.can("edit") ? <ImportForm adapters={adapters} /> : <p className="text-sm text-muted-foreground">Your role can view imports but not upload them.</p>}
      <ul className="mt-4 space-y-1 text-xs text-muted-foreground">
        {ADAPTERS.map((a) => (
          <li key={a.label}>
            <span className="font-medium text-navy">{a.label}:</span> {a.howToExport}
          </li>
        ))}
      </ul>
      {rows.length ? (
        <table className="mt-5 w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr>
              <th className="py-2 font-medium">File</th>
              <th className="py-2 font-medium">Type</th>
              <th className="py-2 font-medium">Result</th>
              <th className="py-2 text-right font-medium">Rows</th>
              <th className="py-2 text-right font-medium">Uploaded</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((r) => {
              const summary = (r.preview[0] as { summary?: Record<string, unknown> } | undefined)?.summary ?? {};
              return (
                <tr key={r.id} className="align-top">
                  <td className="py-2 pr-3">
                    <div className="font-medium text-navy">{r.file_name}</div>
                    {r.errors.length ? (
                      <ul className="mt-1 list-disc pl-4 text-xs text-danger">
                        {r.errors.slice(0, 5).map((e) => (
                          <li key={e}>{e}</li>
                        ))}
                        {r.errors.length > 5 ? <li>…and {r.errors.length - 5} more</li> : null}
                      </ul>
                    ) : "totalDebit" in summary ? (
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        Debits <Amount value={Number(summary.totalDebit)} /> · Credits <Amount value={Number(summary.totalCredit)} /> (as stated in the file)
                      </div>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3 text-xs">{ADAPTERS.find((a) => a.source === r.source && a.kind === r.kind)?.label ?? r.kind}</td>
                  <td className="py-2 pr-3">{r.status === "failed" ? <StatusBadge tone="danger">Failed validation</StatusBadge> : <StatusBadge tone="success">Validated</StatusBadge>}</td>
                  <td className="py-2 text-right tabular-nums">{r.row_count}</td>
                  <td className="py-2 text-right text-xs text-muted-foreground">{formatDateTime(r.created_at)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
    </Panel>
  );
}

async function AuditLog({ ctx }: { ctx: BusinessContext }) {
  const logs = await ctx.db.list("audit_logs", { where: [["business_id", "eq", ctx.business.id]], order: [["created_at", "desc"]], limit: 200 });
  const ids = [...new Set(logs.map((l) => l.actor_id).filter(Boolean) as string[])];
  const users = ids.length ? await getAdminStore().list("users", { where: [["id", "in", ids]] }) : [];
  return (
    <Panel title="Audit log" description="Append-only. Showing the latest 200 events." bodyClassName="p-0">
      <div className="overflow-x-auto">
        <table className="data-table w-full min-w-[720px] text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th className="py-2 pl-4 text-left font-medium">When</th>
              <th className="text-left font-medium">Who</th>
              <th className="text-left font-medium">Action</th>
              <th className="pr-4 text-left font-medium">Summary</th>
            </tr>
          </thead>
          <tbody>
            {logs.map((l) => (
              <tr key={l.id} className="border-b last:border-0">
                <td className="py-2 pl-4 text-xs whitespace-nowrap text-muted-foreground">{formatDateTime(l.created_at)}</td>
                <td className="text-xs">{users.find((u) => u.id === l.actor_id)?.full_name ?? (l.actor_type === "system" ? "System" : "User")}</td>
                <td>
                  <code className="rounded bg-secondary px-1.5 py-0.5 text-[11px]">{l.action}</code>
                </td>
                <td className="pr-4 text-xs">{l.summary}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
