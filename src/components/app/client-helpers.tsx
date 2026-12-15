"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export type ClientActionResult = { ok: true; message?: string; data?: unknown } | { ok: false; error: string; details?: string[] };

/** Pending state for forms submitted via ActionForm (which uses onSubmit, not a form action). */
const FormPendingContext = React.createContext(false);

export function SubmitButton({ children, className, variant, size, pendingText }: { children: React.ReactNode; className?: string; variant?: React.ComponentProps<typeof Button>["variant"]; size?: React.ComponentProps<typeof Button>["size"]; pendingText?: string }) {
  const status = useFormStatus();
  const ctxPending = React.useContext(FormPendingContext);
  const pending = status.pending || ctxPending;
  return (
    <Button type="submit" disabled={pending} className={className} variant={variant} size={size}>
      {pending ? <Loader2 className="animate-spin" /> : null}
      {pending && pendingText ? pendingText : children}
    </Button>
  );
}

export function showResult(r: ClientActionResult, successFallback = "Saved") {
  if (r.ok) toast.success(r.message ?? successFallback);
  else
    toast.error(r.error, {
      description: r.details?.length ? (
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          {r.details.slice(0, 6).map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      ) : undefined,
    });
}

const DESTRUCTIVE = /^(delete|remove|revoke|disable|reset|exclude|reject)\b/i;

/** "Delete this task? It cannot be undone." -> title, detail and a verb for the button. */
function splitConfirm(text: string) {
  const q = text.indexOf("?");
  const title = q >= 0 ? text.slice(0, q + 1) : text;
  const detail = q >= 0 ? text.slice(q + 1).trim() : "";
  const verb = title.split(/\s+/)[0].replace(/[^A-Za-z-]/g, "");
  return { title, detail, verb: verb || "Confirm", destructive: DESTRUCTIVE.test(title) };
}

/**
 * In-app replacement for window.confirm(): `const [ask, dialog] = useConfirm();` then
 * `if (!(await ask("Delete this task?"))) return;` and render {dialog}.
 */
export function useConfirm(): [(text: string) => Promise<boolean>, React.ReactNode] {
  const [state, setState] = React.useState<{ text: string; resolve: (ok: boolean) => void } | null>(null);
  const ask = React.useCallback((text: string) => new Promise<boolean>((resolve) => setState({ text, resolve })), []);
  const close = (ok: boolean) => {
    state?.resolve(ok);
    setState(null);
  };
  const c = state ? splitConfirm(state.text) : null;
  const dialog = (
    <Dialog open={!!state} onOpenChange={(o) => (!o ? close(false) : undefined)}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{c?.title}</DialogTitle>
          {c?.detail ? <DialogDescription>{c.detail}</DialogDescription> : null}
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            Go back
          </Button>
          <Button variant={c?.destructive ? "destructive" : "default"} onClick={() => close(true)} autoFocus>
            {c?.verb}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return [ask, dialog];
}

/** A button that runs a server action, optionally after an in-app confirmation, and toasts the result. */
export function ActionButton({
  action,
  children,
  confirm: confirmText,
  variant = "outline",
  size = "sm",
  className,
  successMessage,
  onDone,
  disabled,
  title,
}: {
  action: () => Promise<ClientActionResult>;
  children: React.ReactNode;
  confirm?: string;
  variant?: React.ComponentProps<typeof Button>["variant"];
  size?: React.ComponentProps<typeof Button>["size"];
  className?: string;
  successMessage?: string;
  onDone?: (r: ClientActionResult) => void;
  disabled?: boolean;
  title?: string;
}) {
  const [pending, start] = React.useTransition();
  const [ask, dialog] = useConfirm();
  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        className={className}
        disabled={pending || disabled}
        title={title}
        onClick={async () => {
          if (confirmText && !(await ask(confirmText))) return;
          start(async () => {
            const r = await action();
            showResult(r, successMessage);
            onDone?.(r);
          });
        }}
      >
        {pending ? <Loader2 className="animate-spin" /> : null}
        {children}
      </Button>
      {dialog}
    </>
  );
}

/** Wraps a <form> whose action returns an ActionResult; toasts and optionally resets. */
export function ActionForm({
  action,
  children,
  className,
  resetOnSuccess = false,
  onSuccess,
}: {
  action: (fd: FormData) => Promise<ClientActionResult>;
  children: React.ReactNode;
  className?: string;
  resetOnSuccess?: boolean;
  onSuccess?: (r: ClientActionResult) => void;
}) {
  const ref = React.useRef<HTMLFormElement>(null);
  const [errors, setErrors] = React.useState<string[] | null>(null);
  const [pending, start] = React.useTransition();
  // Submitted via onSubmit (not the `action` prop) so React does not reset the user's
  // input when the server rejects it — validation errors keep the form filled in.
  return (
    <FormPendingContext.Provider value={pending}>
      <form
        ref={ref}
        className={className}
        aria-busy={pending}
        onSubmit={(e) => {
          e.preventDefault();
          if (pending) return;
          const fd = new FormData(e.currentTarget);
          start(async () => {
            const r = await action(fd);
            showResult(r);
            if (r.ok) {
              setErrors(null);
              if (resetOnSuccess) ref.current?.reset();
              onSuccess?.(r);
            } else {
              setErrors([r.error, ...(r.details ?? [])]);
            }
          });
        }}
      >
        {errors ? (
          <div role="alert" className="mb-3 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
            {errors.map((e) => (
              <div key={e}>{e}</div>
            ))}
          </div>
        ) : null}
        {children}
      </form>
    </FormPendingContext.Provider>
  );
}

const SEGMENTS = [
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "last_3_months", label: "3 months" },
  { value: "this_fy", label: "This FY" },
  { value: "last_fy", label: "Last FY" },
];

/** Period selector: a segmented control on desktop (the most-used filter stays visible), a select on mobile. */
export function PeriodFilter({ preset, from, to, className }: { preset: string; from: string; to: string; className?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [custom, setCustom] = React.useState(preset === "custom");
  const [range, setRange] = React.useState({ from, to });
  const push = (next: Record<string, string | null>) => {
    const sp = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v === null) sp.delete(k);
      else sp.set(k, v);
    }
    router.push(`${pathname}?${sp.toString()}`, { scroll: false });
  };
  const pick = (v: string) => {
    if (v === "custom") {
      setCustom(true);
      return;
    }
    setCustom(false);
    push({ preset: v, from: null, to: null });
  };
  const active = custom ? "custom" : preset;
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <div role="radiogroup" aria-label="Period" className="hidden h-8 items-center rounded-lg border bg-card p-0.5 md:inline-flex">
        {[...SEGMENTS, { value: "custom", label: "Custom" }].map((s) => (
          <button
            key={s.value}
            type="button"
            role="radio"
            aria-checked={active === s.value}
            onClick={() => pick(s.value)}
            className={cn(
              "h-7 rounded-md px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors",
              active === s.value ? "bg-navy text-white shadow-sm" : "text-muted-foreground hover:bg-secondary hover:text-navy",
            )}
          >
            {s.label}
          </button>
        ))}
      </div>
      <NativeSelect aria-label="Period" value={active} className="w-44 md:hidden" onChange={(e) => pick(e.target.value)}>
        {[...SEGMENTS, { value: "custom", label: "Custom range" }].map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </NativeSelect>
      {custom ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (range.from && range.to && range.from <= range.to) push({ preset: "custom", from: range.from, to: range.to });
            else toast.error("Choose a valid date range.");
          }}
        >
          <Input type="date" aria-label="From" className="h-8 w-36" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
          <span className="text-xs text-muted-foreground">to</span>
          <Input type="date" aria-label="To" className="h-8 w-36" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
          <Button type="submit" size="sm" variant="outline">
            Apply
          </Button>
        </form>
      ) : null}
    </div>
  );
}

export function PrintButton() {
  return (
    <Button variant="outline" size="sm" onClick={() => window.print()}>
      Print
    </Button>
  );
}
