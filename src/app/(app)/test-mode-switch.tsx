"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { setTestModeAction } from "@/app/actions/business";
import { cn } from "@/lib/utils";

/**
 * Top-bar switch between the user's real books and a sandbox of synthetic data
 * (like a payment dashboard's test mode). Demo visitors switching it off leave the demo.
 */
export function TestModeSwitch({ on, demoVisitor }: { on: boolean; demoVisitor: boolean }) {
  const [pending, start] = React.useTransition();
  const [optimistic, setOptimistic] = React.useState(on);

  function toggle(next: boolean) {
    setOptimistic(next);
    start(async () => {
      const id = toast.loading(next ? "Opening test mode…" : demoVisitor ? "Leaving the demo…" : "Back to your live books…");
      try {
        const r = await setTestModeAction(next);
        if (r && !r.ok) {
          setOptimistic(!next);
          toast.error(r.error, { id });
        } else toast.dismiss(id);
      } catch (e) {
        toast.dismiss(id);
        throw e; // redirect() from the action
      }
    });
  }

  return (
    <label
      title={optimistic ? "Test mode: synthetic data, nothing touches your real books" : "Live mode: your real books"}
      className={cn(
        "flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-full border px-2.5 text-xs font-medium transition-colors select-none",
        optimistic ? "border-warning/40 bg-warning-soft text-[#8a5a12]" : "border-border bg-card text-muted-foreground hover:text-navy",
      )}
    >
      {pending ? <Loader2 className="size-3.5 animate-spin" /> : null}
      <span>
        Test<span className="hidden sm:inline"> mode</span>
      </span>
      <Switch
        size="sm"
        checked={optimistic}
        disabled={pending}
        onCheckedChange={toggle}
        aria-label="Test mode"
        className="data-checked:bg-[#d97706]"
      />
    </label>
  );
}
