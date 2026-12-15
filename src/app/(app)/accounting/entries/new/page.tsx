import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { PageHeader, PageSkeleton, Panel } from "@/components/app/primitives";
import { requirePageContext } from "@/lib/auth/context";
import { listAccounts } from "@/lib/services/accounting";
import { EntryForm } from "../../entry-form";

export const metadata: Metadata = { title: "New journal entry" };

export default function NewEntryPage() {
  return (
    <Suspense fallback={<PageSkeleton rows={1} />}>
      <NewEntry />
    </Suspense>
  );
}

async function NewEntry() {
  const ctx = await requirePageContext("edit");
  const accounts = await listAccounts(ctx.db, ctx.business.id, false);
  return (
    <>
      <Link href="/accounting" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-navy">
        <ChevronLeft className="size-3.5" /> Accounting
      </Link>
      <PageHeader title="New journal entry" description="Manual entries must balance before they can be posted. Each posted entry gets a permanent number and audit trail." />
      <Panel>
        <EntryForm accounts={accounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}`, type: a.type }))} today={ctx.today} canApprove={ctx.can("approve")} />
      </Panel>
    </>
  );
}
