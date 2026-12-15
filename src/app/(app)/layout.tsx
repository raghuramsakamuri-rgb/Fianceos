import { Suspense, cache } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { FlaskConical, Landmark } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { MobileNav, NotificationsBell, SidebarNav, type ShellData } from "@/components/app/shell-client";
import { getBusinessContext, listAccessibleBusinesses } from "@/lib/auth/context";
import { getSessionUser, getUserStore } from "@/lib/auth/session";
import { getPersona } from "@/lib/auth/staff";
import { appMode, isOpenAIConfigured } from "@/lib/env";
import { formatDateTime } from "@/lib/dates";
import { ResetDemoButton } from "./reset-demo-button";
import { TestModeSwitch } from "./test-mode-switch";
import { DeniedNotice } from "./denied-notice";
import { isDemoPersonaEmail } from "@/lib/demo/demo-session";

/** Memoised per request: shared by the sidebar and top bar. */
const loadShell = cache(async (): Promise<ShellData> => {
  const user = await getSessionUser();
  if (!user) redirect("/login?expired=1");
  const db = await getUserStore();
  const [ctx, all, persona, firmMemberships] = await Promise.all([
    getBusinessContext(),
    listAccessibleBusinesses(),
    getPersona(),
    db.list("ca_firm_members", {
      where: [
        ["user_id", "eq", user.id],
        ["status", "eq", "active"],
      ],
    }),
  ]);
  let counts = { documents: 0, entries: 0, reconciliation: 0, compliance: 0, requests: 0, reviews: 0, exceptions: 0 };
  const [business, reviews] = await Promise.all([
    ctx
      ? Promise.all([
          db.count("documents", [["business_id", "eq", ctx.business.id], ["status", "eq", "needs_review"]]),
          db.count("journal_entries", [["business_id", "eq", ctx.business.id], ["status", "eq", "pending_approval"]]),
          db.count("bank_transactions", [["business_id", "eq", ctx.business.id], ["status", "eq", "unmatched"]]),
          db.list("compliance_tasks", { where: [["business_id", "eq", ctx.business.id], ["status", "in", ["pending", "in_progress"]]] }),
          // Clients see what waits for them; the team sees what clients have answered.
          db.count("document_requests", [["business_id", "eq", ctx.business.id], ["status", "eq", ctx.via === "member" ? "open" : "responded"]]),
        ])
      : null,
    firmMemberships.length ? db.count("review_requests", [["ca_firm_id", "in", firmMemberships.map((f) => f.ca_firm_id)], ["status", "eq", "pending"]]) : 0,
  ]);
  if (ctx && business) {
    const [documents, entries, reconciliation, tasks, requests] = business;
    counts = { ...counts, documents, entries, reconciliation, compliance: tasks.filter((t) => t.due_date < ctx.today).length, requests };
  }
  counts.reviews = reviews;
  return {
    user: { name: user.full_name ?? user.email.split("@")[0], email: user.email },
    persona,
    isRuleApprover: firmMemberships.some((f) => f.role === "firm_admin" || f.role === "reviewer"),
    business: ctx
      ? { id: ctx.business.id, name: ctx.business.name, isDemo: ctx.business.is_demo, role: ctx.role, via: ctx.via, firmName: ctx.caFirm?.name ?? null, canManage: ctx.can("manage") }
      : null,
    businesses: all.map((a) => ({ id: a.business.id, name: a.business.name, role: a.role, via: a.via, isDemo: a.business.is_demo })),
    isFirmMember: firmMemberships.length > 0,
    counts,
    mode: appMode(),
    ai: isOpenAIConfigured(),
  };
});

async function Sidebar() {
  const data = await loadShell();
  return <SidebarNav data={data} />;
}

async function Topbar() {
  const user = await getSessionUser();
  const db = await getUserStore();
  const [data, notifications] = await Promise.all([
    loadShell(),
    user ? db.list("notifications", { where: [["user_id", "eq", user.id]], order: [["created_at", "desc"]], limit: 20 }) : [],
  ]);
  const unread = notifications.filter((n) => !n.read_at).length;
  const demoVisitor = !!user && isDemoPersonaEmail(user.email);
  // Test mode is for the business's own people; staff and CA views keep their own banners.
  const showSwitch = demoVisitor || !data.business || data.business.via === "member";
  const sandbox = !demoVisitor && data.business?.isDemo && data.business.via === "member";
  return (
    <>
      <header className="no-print sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-card/90 px-3 backdrop-blur sm:px-5">
        <MobileNav data={data} />
        <div className="min-w-0 flex-1 truncate text-sm font-medium text-navy lg:hidden">{data.business?.name ?? "FinanceOS"}</div>
        <div className="hidden flex-1 lg:block" />
        <Link href="/assistant" className="hidden h-8 items-center gap-2 rounded-lg border px-3 text-xs text-muted-foreground transition-colors hover:border-brand/40 hover:text-navy sm:flex">
          Ask about your finances…
        </Link>
        {showSwitch ? <TestModeSwitch key={data.business?.id ?? "none"} on={demoVisitor || !!data.business?.isDemo} demoVisitor={demoVisitor} /> : null}
        <NotificationsBell
          unread={unread}
          items={notifications.map((n) => ({ id: n.id, title: n.title, body: n.body, link: n.link, read: !!n.read_at, createdAt: formatDateTime(n.created_at) }))}
        />
      </header>
      {data.business?.isDemo ? (
        <div className="no-print flex items-center gap-x-3 gap-y-1 border-b border-warning/30 bg-warning-soft px-4 py-2 text-xs text-[#8a5a12] sm:flex-wrap sm:px-6">
          <FlaskConical className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate sm:flex-none sm:whitespace-normal">
            {sandbox ? (
              <>
                <strong>You&apos;re in test mode.</strong>
                <span className="sm:hidden"> Synthetic data.</span>
                <span className="hidden sm:inline"> This is your private sandbox with synthetic data — nothing here touches your real books. Switch test mode off to go back.</span>
              </>
            ) : (
              <>
                <strong>Demo workspace.</strong>
                <span className="sm:hidden"> Synthetic data.</span>
                <span className="hidden sm:inline"> All data for {data.business.name} is synthetic — invented companies, GSTINs and documents for demonstration only.</span>
              </>
            )}
          </span>
          {data.business.canManage && data.business.via === "member" ? <ResetDemoButton /> : null}
        </div>
      ) : null}
      {data.business?.via === "staff" ? (
        <div className="no-print flex items-center gap-2 border-b bg-secondary/60 px-4 py-2 text-xs text-navy sm:px-6">
          <Landmark className="size-3.5 shrink-0 text-brand" />
          <span className="min-w-0 truncate">
            Working on <strong>{data.business.name}</strong>
            <span className="hidden sm:inline"> as the FinanceOS {data.persona === "admin" ? "admin" : "operator"} for this client.</span>
          </span>
          <Link href="/clients" className="ml-auto shrink-0 font-medium text-brand hover:underline">
            All clients
          </Link>
        </div>
      ) : null}
      {data.business?.via === "ca" ? (
        <div className="no-print flex items-center gap-2 border-b bg-brand-soft px-4 py-2 text-xs text-brand sm:px-6">
          <Landmark className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            Viewing <strong>{data.business.name}</strong>
            <span className="hidden sm:inline"> as {data.business.firmName} ({data.business.role.replace("_", " ")}). Access was granted by the business.</span>
          </span>
          <Link href="/ca-portal" className="ml-auto shrink-0 font-medium hover:underline">
            Back to CA portal
          </Link>
        </div>
      ) : null}
    </>
  );
}

function SidebarSkeleton() {
  return (
    <div className="space-y-3 p-4 *:bg-white/10">
      <Skeleton className="h-7 w-32" />
      <Skeleton className="h-11 w-full" />
      {Array.from({ length: 8 }).map((_, i) => (
        <Skeleton key={i} className="h-7 w-full" />
      ))}
    </div>
  );
}

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-screen">
      <aside className="no-print sticky top-0 hidden h-screen w-60 shrink-0 bg-sidebar lg:block">
        <Suspense fallback={<SidebarSkeleton />}>
          <Sidebar />
        </Suspense>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col bg-[radial-gradient(1100px_420px_at_30%_-120px,rgba(37,99,235,0.09),transparent)]">
        <Suspense fallback={<div className="h-14 border-b bg-card" />}>
          <Topbar />
        </Suspense>
        <Suspense fallback={null}>
          <DeniedNotice />
        </Suspense>
        <main className="print-full mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 sm:px-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
