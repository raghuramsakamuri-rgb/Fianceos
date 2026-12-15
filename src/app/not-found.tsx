import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/brand/logo";

export const metadata: Metadata = { title: "Page not found" };

/** Branded 404 for unknown URLs and notFound() calls (replaces the default black Next.js page). */
export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-background bg-[radial-gradient(900px_360px_at_50%_-80px,rgba(37,99,235,0.10),transparent)] px-6 text-center">
      <Logo />
      <p className="mt-10 text-[13px] font-semibold tracking-wider text-brand uppercase">Error 404</p>
      <h1 className="mt-2 text-[28px] font-semibold tracking-[-0.02em] text-navy">We couldn&apos;t find that page</h1>
      <p className="mt-2 max-w-sm text-sm text-muted-foreground">The link may be mistyped, or the record may have been removed or belong to a business you don&apos;t have access to.</p>
      <div className="mt-6 flex gap-2">
        <Link href="/dashboard" className="inline-flex h-9 items-center rounded-lg bg-navy px-4 text-sm font-medium text-white hover:bg-navy/90">
          Go to dashboard
        </Link>
        <Link href="/login" className="inline-flex h-9 items-center rounded-lg border bg-card px-4 text-sm font-medium text-navy hover:bg-secondary">
          Sign in
        </Link>
      </div>
    </main>
  );
}
