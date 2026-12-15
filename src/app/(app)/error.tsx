"use client";

import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Friendly page for errors inside the app, most often an action your role does not allow. */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const denied = error.name === "PermissionError" || /permission|not allowed|cannot perform|access/i.test(error.message);
  return (
    <div className="mx-auto flex max-w-md flex-col items-center py-20 text-center">
      <div className="flex size-11 items-center justify-center rounded-full bg-warning-soft text-[#8a5a12]">
        <ShieldAlert className="size-5" />
      </div>
      <h1 className="mt-4 text-xl font-semibold text-navy">{denied ? "You don't have access to this" : "Something went wrong"}</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {denied
          ? error.message || "Your role in this business doesn't include this page. Ask the business owner if you need it."
          : "The page couldn't load. Try again, and if it keeps happening, let the FinanceOS team know."}
        {error.digest ? <span className="mt-2 block text-xs">Reference: {error.digest}</span> : null}
      </p>
      <div className="mt-6 flex gap-2">
        <Button variant="outline" onClick={reset}>
          Try again
        </Button>
        <Button render={<Link href="/dashboard" />}>Go to dashboard</Button>
      </div>
    </div>
  );
}
