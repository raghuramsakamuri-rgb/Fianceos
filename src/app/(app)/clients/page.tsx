import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Building2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, PageHeader, PageSkeleton, Panel, StateBadge, StatCard, SyntheticTag } from "@/components/app/primitives";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getSessionUser } from "@/lib/auth/session";
import { getPersona } from "@/lib/auth/staff";
import { caPortfolio, staffPortfolio } from "@/lib/services/operations";
import { CLOSE_STATUS_LABELS } from "@/lib/services/close";
import { ENGAGEMENT_STATUS_LABELS } from "@/lib/services/engagements";
import { formatDate, monthLabel } from "@/lib/dates";
import { OpenWorkspaceButton } from "./clients-client";

export const metadata: Metadata = { title: "Clients" };

export default function ClientsPage() {
  return (
    <Suspense fallback={<PageSkeleton rows={1} />}>
      <Clients />
    </Suspense>
  );
}

async function Clients() {
  if (!(await getSessionUser())) redirect("/login?expired=1");
  const persona = await getPersona();
  // Business owners see their own engagement, not a client list.
  if (persona === "client") redirect("/dashboard");
  const p = persona === "ca" ? await caPortfolio() : await staffPortfolio();
  const isAdmin = persona === "admin";
  return (
    <>
      <PageHeader
        eyebrow={persona === "ca" ? "CA partner" : "FinanceOS service"}
        title="Clients"
        description={
          persona === "ca"
            ? "Businesses that have granted your firm access. Each one controls its own grant."
            : persona === "admin"
              ? "Every client engagement you administer. Figures are counted live from each client's records."
              : "Clients assigned to you. Figures are counted live from each client's records."
        }
        actions={
          isAdmin ? (
            <Button render={<Link href="/clients/new" />}>
              <Plus /> New client
            </Button>
          ) : null
        }
      />
      {p.empty ? (
        <Panel>
          <EmptyState
            icon={<Building2 className="size-5" />}
            title={persona === "ca" ? "No client has granted your firm access yet" : isAdmin ? "No clients yet" : "No clients are assigned to you yet"}
            description={isAdmin ? "Create the first client to start onboarding." : persona === "ca" ? "Clients grant access from their Settings, or a FinanceOS admin assigns your firm to an engagement." : "A FinanceOS admin assigns clients to operators."}
            action={
              isAdmin ? (
                <Button render={<Link href="/clients/new" />}>
                  <Plus /> New client
                </Button>
              ) : null
            }
          />
        </Panel>
      ) : (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Clients" value={p.perClient.length} footer={<span className="text-muted-foreground">{p.perClient.filter((c) => c.engagement?.status === "onboarding").length} onboarding</span>} />
            <StatCard label="Documents awaiting review" value={p.totals.awaitingReview} href="/operations#queues" />
            <StatCard label="Overdue client requests" value={p.totals.overdueRequests} tone={p.totals.overdueRequests ? "danger" : "default"} href="/operations#requests" />
            <StatCard label="Awaiting CA review" value={p.totals.awaitingCaReview} href={persona === "ca" ? "/ca-portal?tab=reviews" : "/operations#reviews"} />
          </div>
          <Panel bodyClassName="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Client</TableHead>
                  <TableHead>Engagement</TableHead>
                  <TableHead>Operator · CA</TableHead>
                  <TableHead className="text-right">To review</TableHead>
                  <TableHead className="text-right">Unmatched bank</TableHead>
                  <TableHead>Latest close</TableHead>
                  <TableHead>Next deadline</TableHead>
                  <TableHead className="pr-4 text-right" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {p.perClient.map((c) => (
                  <TableRow key={c.business.id}>
                    <TableCell className="pl-4">
                      <div className="flex items-center gap-2">
                        <Link href={`/clients/${c.business.id}`} className="font-medium text-navy hover:text-brand">
                          {c.business.name}
                        </Link>
                        {c.business.is_demo ? <SyntheticTag /> : null}
                      </div>
                      <div className="text-[11px] text-muted-foreground">{c.business.gstin ?? c.business.business_type ?? "—"}</div>
                    </TableCell>
                    <TableCell>{c.engagement ? <StateBadge status={c.engagement.status} label={ENGAGEMENT_STATUS_LABELS[c.engagement.status]} /> : <span className="text-xs text-muted-foreground">No engagement</span>}</TableCell>
                    <TableCell className="text-xs">
                      <div>{c.operatorName ?? <span className="text-muted-foreground">No operator</span>}</div>
                      <div className="text-muted-foreground">{c.firmName ?? "No CA partner"}</div>
                    </TableCell>
                    <TableCell className="num text-right">{c.awaitingReview}</TableCell>
                    <TableCell className="num text-right">{c.unmatched}</TableCell>
                    <TableCell className="text-xs">
                      {c.latestClose ? (
                        <span className="flex items-center gap-1.5">
                          {monthLabel(c.latestClose.period)} <StateBadge status={c.latestClose.status} label={CLOSE_STATUS_LABELS[c.latestClose.status]} />
                        </span>
                      ) : (
                        <span className="text-muted-foreground">Not started</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">{c.nextDeadline ? `${c.nextDeadline.title} · ${formatDate(c.nextDeadline.due_date)}` : <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell className="pr-4 text-right">
                      <OpenWorkspaceButton businessId={c.business.id} label="Open" />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        </>
      )}
    </>
  );
}
