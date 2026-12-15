import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { Logo } from "@/components/brand/logo";
import { getSessionUser } from "@/lib/auth/session";
import { listAccessibleBusinesses } from "@/lib/auth/context";
import { PageSkeleton } from "@/components/app/primitives";
import { OnboardingForms } from "./onboarding-forms";

export const metadata: Metadata = { title: "Set up your workspace" };

export default function OnboardingPage() {
  return (
    <div className="min-h-screen">
      <header className="border-b bg-card">
        <div className="mx-auto flex h-14 max-w-3xl items-center px-5">
          <Logo />
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-5 py-10">
        <Suspense fallback={<PageSkeleton rows={1} />}>
          <Onboarding />
        </Suspense>
      </main>
    </div>
  );
}

async function Onboarding() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const existing = await listAccessibleBusinesses();
  return <OnboardingForms userName={user.full_name ?? user.email} userEmail={user.email} hasBusinesses={existing.length > 0} />;
}
