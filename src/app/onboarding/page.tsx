import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { Logo } from "@/components/brand/logo";
import { getSessionUser } from "@/lib/auth/session";
import { listAccessibleBusinesses } from "@/lib/auth/context";
import { PageSkeleton } from "@/components/app/primitives";
import { logoutAction } from "@/app/actions/auth";
import { setTestModeAction } from "@/app/actions/business";
import { OnboardingForms } from "./onboarding-forms";

export const metadata: Metadata = { title: "Set up your workspace" };

export default function OnboardingPage() {
  return (
    <div className="min-h-screen">
      <header className="border-b bg-card">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-5">
          <Logo />
          {/* /login redirects signed-in users here when they have no workspace, so this is the only way out. */}
          <div className="flex items-center gap-4">
            <form
              action={async () => {
                "use server";
                await setTestModeAction(true);
              }}
            >
              <button
                type="submit"
                className="text-sm font-medium text-brand underline-offset-4 hover:underline"
              >
                Try it with sample data first
              </button>
            </form>
            <form action={logoutAction}>
              <button
                type="submit"
                className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                Sign out
              </button>
            </form>
          </div>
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
  return (
    <OnboardingForms
      userName={user.full_name ?? user.email}
      userEmail={user.email}
      hasBusinesses={existing.length > 0}
    />
  );
}
