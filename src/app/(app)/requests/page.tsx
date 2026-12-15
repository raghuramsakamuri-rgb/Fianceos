import type { Metadata } from "next";
import { Suspense } from "react";
import { Inbox } from "lucide-react";
import { EmptyState, PageHeader, PageSkeleton, Panel, StateBadge, StatusBadge } from "@/components/app/primitives";
import { requirePageContext } from "@/lib/auth/context";
import { REQUEST_STATUS_LABELS, REQUEST_TYPE_LABELS, isOverdueRequest, listMessages, listRequests } from "@/lib/services/requests";
import { formatDate, formatDateTime } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { RequestForm } from "../clients/clients-client";
import { MessageComposer, ResolveButtons, RespondForm } from "./requests-client";

export const metadata: Metadata = { title: "Requests & messages" };

const ROLE_LABEL = { client: "Client", operator: "FinanceOS", admin: "FinanceOS", ca: "CA" } as const;

export default function RequestsPage() {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <Requests />
    </Suspense>
  );
}

async function Requests() {
  const ctx = await requirePageContext();
  const [requests, messages, docs] = await Promise.all([
    listRequests(ctx),
    listMessages(ctx),
    ctx.db.list("documents", { where: [["business_id", "eq", ctx.business.id]], order: [["created_at", "desc"]], limit: 50 }),
  ]);
  const isMember = ctx.via === "member";
  const canRequest = (ctx.via === "staff" && ctx.can("edit")) || (ctx.via === "ca" && (ctx.can("edit") || ctx.can("approve")));
  const canResolve = !isMember;
  const open = requests.filter((r) => r.status === "open" || r.status === "responded");
  const closed = requests.filter((r) => r.status === "fulfilled" || r.status === "cancelled");
  const docName = (id: string | null | undefined) => docs.find((d) => d.id === id)?.file_name ?? null;

  const card = (r: (typeof requests)[number]) => {
    const overdue = isOverdueRequest(r, ctx.today);
    return (
      <li key={r.id} className={cn("px-4 py-3", overdue && "bg-danger-soft/30")}>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-navy">{r.title}</span>
              <StatusBadge tone="neutral" dot={false}>
                {REQUEST_TYPE_LABELS[r.request_type]}
              </StatusBadge>
              <StateBadge status={overdue ? "overdue" : r.status} label={overdue ? "Overdue" : REQUEST_STATUS_LABELS[r.status]} />
            </div>
            {r.description ? <p className="mt-1 text-xs text-muted-foreground">{r.description}</p> : null}
            <p className="mt-1 text-[11px] text-muted-foreground">
              Asked by {r.requesterName ?? "—"} ({r.requester_role === "ca" ? (r.firm?.name ?? "CA") : "FinanceOS"}) · {formatDate(r.created_at.slice(0, 10))}
              {r.due_date ? ` · due ${formatDate(r.due_date)}` : ""}
            </p>
            {r.response_text || r.fulfilled_document_id ? (
              <div className="mt-2 rounded-md border-l-2 border-brand bg-secondary/50 px-3 py-2 text-xs">
                <div className="mb-0.5 font-medium text-navy">
                  {r.responderName ?? "Client"} replied{r.responded_at ? ` · ${formatDateTime(r.responded_at)}` : ""}
                </div>
                {r.response_text ? <p className="whitespace-pre-wrap">{r.response_text}</p> : null}
                {r.fulfilled_document_id ? (
                  <a href={`/documents/${r.fulfilled_document_id}`} className="mt-1 inline-block text-brand hover:underline">
                    📎 {docName(r.fulfilled_document_id) ?? "Attached document"}
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="shrink-0">
            {isMember && r.status === "open" ? <RespondForm requestId={r.id} documents={docs.map((d) => ({ id: d.id, name: d.file_name }))} /> : null}
            {canResolve && ctx.can("edit") ? <ResolveButtons requestId={r.id} status={r.status} /> : null}
          </div>
        </div>
      </li>
    );
  };

  return (
    <>
      <PageHeader
        eyebrow={ctx.business.name}
        title="Requests & messages"
        description={isMember ? "Everything your FinanceOS team and CA partner need from you, in one place. Answer here instead of email." : "Ask the client for documents, information or approvals, and keep the conversation with the client on record."}
      />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          {canRequest ? (
            <Panel title="New request">
              <RequestForm businessId={ctx.business.id} />
            </Panel>
          ) : null}
          <Panel title="Open" action={<span className="num text-xs text-muted-foreground">{open.length}</span>} bodyClassName="p-0">
            {open.length ? <ul className="divide-y">{open.map(card)}</ul> : <div className="p-4"><EmptyState icon={<Inbox className="size-5" />} title="Nothing outstanding" description={isMember ? "When your team needs something, it appears here." : "No open requests for this client."} /></div>}
          </Panel>
          {closed.length ? (
            <Panel title="Resolved" bodyClassName="p-0">
              <ul className="divide-y opacity-80">{closed.slice(0, 20).map(card)}</ul>
            </Panel>
          ) : null}
        </div>
        <Panel title="Messages" description={isMember ? "Your conversation with FinanceOS and your CA." : "Conversation with the client (visible to the client)."} bodyClassName="p-0" className="xl:sticky xl:top-20 xl:self-start">
          <div className="max-h-[60vh] space-y-3 overflow-y-auto p-4">
            {messages.map((m) => {
              const mine = m.author_id === ctx.user.id;
              return (
                <div key={m.id} className={cn("flex flex-col", mine ? "items-end" : "items-start")}>
                  <div className={cn("max-w-[85%] rounded-xl px-3 py-2 text-sm whitespace-pre-wrap", mine ? "bg-brand text-white" : "bg-secondary text-foreground")}>{m.body}</div>
                  <div className="mt-0.5 text-[10px] text-muted-foreground">
                    {m.authorName} · {ROLE_LABEL[m.author_role]} · {formatDateTime(m.created_at)}
                  </div>
                </div>
              );
            })}
            {!messages.length ? <p className="text-center text-xs text-muted-foreground">No messages yet.</p> : null}
          </div>
          <MessageComposer />
        </Panel>
      </div>
    </>
  );
}
