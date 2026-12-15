import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { PageHeader, PageSkeleton } from "@/components/app/primitives";
import { getStaff } from "@/lib/auth/staff";
import { getSessionUser } from "@/lib/auth/session";
import { assignableOperators, listPlans, partnerFirms } from "@/lib/services/engagements";
import { todayISO } from "@/lib/dates";
import { NewClientForm } from "../clients-client";

export const metadata: Metadata = { title: "New client" };

export default function NewClientPage() {
  return (
    <Suspense fallback={<PageSkeleton rows={2} />}>
      <NewClient />
    </Suspense>
  );
}

async function NewClient() {
  if (!(await getSessionUser())) redirect("/login?expired=1");
  const staff = await getStaff();
  // Server-side gate: only FinanceOS administrators create clients (the action re-checks).
  if (staff?.role !== "admin") redirect("/clients?denied=new-client");
  const [plans, operators, firms] = await Promise.all([listPlans(), assignableOperators(staff), partnerFirms(staff)]);
  return (
    <>
      <Link href="/clients" className="mb-3 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-navy">
        <ChevronLeft className="size-3.5" /> Clients
      </Link>
      <PageHeader
        title="New client"
        description={
          staff.scope === "demo"
            ? "You are a demo administrator: the client is created as a fictional demo business and is never mixed with real records."
            : "Creates the business, its chart of accounts, the service engagement and the onboarding checklist, and invites the owner."
        }
      />
      <NewClientForm
        today={todayISO()}
        plans={plans.map((p) => ({ id: p.id, name: p.name, description: p.description, inclusions: p.inclusions, exclusions: p.exclusions, requiresReview: p.close_requires_ca_review }))}
        operators={operators.map((o) => ({ id: o.user_id!, name: `${o.user?.full_name ?? o.user?.email ?? o.invited_email}${o.role === "admin" ? " (admin)" : ""}` }))}
        firms={firms.map((f) => ({ id: f.id, name: f.name }))}
      />
    </>
  );
}
