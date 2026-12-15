import * as React from "react";
import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, Info } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatAmount, formatINR } from "@/lib/money";
import { Skeleton } from "@/components/ui/skeleton";

export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  eyebrow?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0">
        {eyebrow ? <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-brand uppercase">{eyebrow}</div> : null}
        <h1 className="text-[24px] leading-8 font-semibold tracking-[-0.02em] text-navy">{title}</h1>
        {description ? <p className="mt-1.5 max-w-2xl text-[13px] leading-5 text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="no-print flex flex-wrap items-center gap-2 lg:justify-end">{actions}</div> : null}
    </div>
  );
}

export function Panel({
  title,
  description,
  action,
  children,
  className,
  bodyClassName,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("overflow-hidden rounded-xl border bg-card shadow-card", className)}>
      {title || action ? (
        <header className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border/70 bg-[#f8fafc] px-4 py-3 sm:px-5">
          <div className="min-w-0">
            {title ? <h2 className="text-[14px] leading-5 font-semibold text-navy">{title}</h2> : null}
            {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
          </div>
          {action ? <div className="no-print min-w-0 max-w-full">{action}</div> : null}
        </header>
      ) : null}
      <div className={cn("p-5", bodyClassName)}>{children}</div>
    </section>
  );
}

export function Amount({
  value,
  className,
  currency = false,
  colored = false,
  parens = false,
}: {
  value: number | null | undefined;
  className?: string;
  currency?: boolean;
  colored?: boolean;
  parens?: boolean;
}) {
  const v = value ?? null;
  return (
    <span
      className={cn(
        "num whitespace-nowrap",
        colored && v !== null && v < 0 && "text-danger",
        colored && v !== null && v > 0 && "text-success",
        className,
      )}
    >
      {currency ? formatINR(v) : formatAmount(v, { parens })}
    </span>
  );
}

/**
 * Headline money: rupees at full weight, paise muted and smaller (₹4,95,000.00 → ₹4,95,000 + .00).
 * `compact` shows lakhs/crores (₹4.95L) for dense contexts, with the exact value in a tooltip.
 */
export function Money({ value, compact = false, className, signed = false }: { value: number | null | undefined; compact?: boolean; className?: string; signed?: boolean }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return <span className={cn("num", className)}>—</span>;
  const exact = formatINR(value);
  if (compact) {
    return (
      <span className={cn("num whitespace-nowrap", className)} title={exact}>
        {signed && value > 0 ? "+" : ""}
        {formatINR(value, { compact: true })}
      </span>
    );
  }
  const [whole, paise] = exact.split(".");
  return (
    <span className={cn("num whitespace-nowrap", className)}>
      {signed && value > 0 ? "+" : ""}
      {whole}
      <span className="text-[0.62em] font-medium opacity-45">.{paise}</span>
    </span>
  );
}

export function Delta({ current, previous, invert = false }: { current: number; previous: number; invert?: boolean }) {
  if (!previous && !current) return <span className="text-xs text-muted-foreground">No activity</span>;
  if (!previous) return <span className="text-xs text-muted-foreground">No prior-period data</span>;
  const pct = ((current - previous) / Math.abs(previous)) * 100;
  const up = pct >= 0;
  const good = invert ? !up : up;
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-xs font-medium", good ? "text-success" : "text-danger")}>
      {up ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
      {Math.abs(pct).toFixed(1)}%<span className="ml-1 font-normal text-muted-foreground">vs previous period</span>
    </span>
  );
}

export function StatCard({
  label,
  value,
  footer,
  href,
  tone,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  footer?: React.ReactNode;
  href?: string;
  /** danger: overdue or wrong; warning: waiting on someone (a to-do, not a problem). */
  tone?: "default" | "danger" | "warning" | "success";
  hint?: string;
}) {
  const accent = tone === "danger" ? "bg-danger" : tone === "warning" ? "bg-warning" : tone === "success" ? "bg-success" : "bg-brand";
  const tint = tone === "danger" ? "from-danger-soft/70" : tone === "warning" ? "from-warning-soft/70" : tone === "success" ? "from-success-soft/70" : "from-brand-soft/70";
  const body = (
    <div className={cn("group relative flex h-full min-w-0 flex-col justify-between gap-2 overflow-hidden rounded-xl border bg-gradient-to-b to-card to-70% px-3.5 py-3 shadow-card sm:gap-3 sm:px-5 sm:py-4 transition-all duration-150", tint, href && "hover:-translate-y-px hover:border-brand/25 hover:shadow-card-hover")}>
      <span aria-hidden className={cn("absolute inset-x-0 top-0 h-[3px]", accent)} />
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground sm:text-[12px]">
        {label}
        {hint ? (
          <span title={hint} className="cursor-help">
            <Info className="size-3" />
          </span>
        ) : null}
      </div>
      <div className={cn("num truncate text-[18px] leading-7 font-semibold tracking-[-0.025em] text-navy sm:text-[24px]", tone === "danger" && "text-danger", tone === "warning" && "text-[#a86a10]", tone === "success" && "text-success")}>{value}</div>
      <div className="min-h-4 text-[11px] sm:text-[12px]">{footer}</div>
    </div>
  );
  return href ? (
    <Link href={href} className="block h-full">
      {body}
    </Link>
  ) : (
    body
  );
}

const TONES = {
  neutral: "bg-secondary text-secondary-foreground border-transparent",
  info: "bg-brand-soft text-brand border-transparent",
  success: "bg-success-soft text-success border-transparent",
  warning: "bg-warning-soft text-[#a86a10] border-transparent",
  danger: "bg-danger-soft text-danger border-transparent",
  navy: "bg-navy text-white border-transparent",
} as const;

export type Tone = keyof typeof TONES;

export function StatusBadge({ tone = "neutral", children, className, dot = true }: { tone?: Tone; children: React.ReactNode; className?: string; dot?: boolean }) {
  return (
    <span className={cn("inline-flex h-5 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium whitespace-nowrap", TONES[tone], className)}>
      {dot ? <span className="size-1.5 rounded-full bg-current opacity-80" /> : null}
      {children}
    </span>
  );
}

const STATUS_TONES: Record<string, Tone> = {
  posted: "success",
  approved: "success",
  paid: "success",
  matched: "success",
  completed: "success",
  confirmed: "success",
  active: "success",
  draft: "neutral",
  uploaded: "neutral",
  excluded: "neutral",
  not_applicable: "neutral",
  revoked: "neutral",
  declined: "neutral",
  processing: "info",
  in_progress: "info",
  suggested: "info",
  invited: "info",
  pending_approval: "warning",
  needs_review: "warning",
  partially_paid: "warning",
  pending: "warning",
  unmatched: "warning",
  requested: "warning",
  open: "warning",
  rejected: "danger",
  failed: "danger",
  unpaid: "danger",
  overdue: "danger",
  cancelled: "neutral",
  fulfilled: "success",
  in_review: "info",
  changes_requested: "warning",
  closed: "success",
  responded: "info",
  onboarding: "info",
  paused: "neutral",
  ended: "neutral",
  superseded: "neutral",
  pending_review: "warning",
  retired: "neutral",
  unverified: "warning",
  verified: "success",
  mismatch: "danger",
  received: "info",
  under_review: "info",
  accepted: "success",
  not_requested: "neutral",
  withdrawn: "neutral",
  disabled: "neutral",
};

export function StateBadge({ status, label }: { status: string; label?: string }) {
  return <StatusBadge tone={STATUS_TONES[status] ?? "neutral"}>{label ?? status.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())}</StatusBadge>;
}

export function EmptyState({ icon, title, description, action }: { icon?: React.ReactNode; title: string; description?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed px-6 py-10 text-center">
      {icon ? <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-secondary text-muted-foreground">{icon}</div> : null}
      <div className="text-sm font-medium text-navy">{title}</div>
      {description ? <p className="mt-1 max-w-sm text-xs text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function Confidence({ value, compact = false }: { value: number | null | undefined; compact?: boolean }) {
  if (value === null || value === undefined) return <span className="text-xs text-muted-foreground">—</span>;
  const pct = Math.round(value * 100);
  const tone = value >= 0.8 ? "bg-success" : value >= 0.5 ? "bg-warning" : "bg-danger";
  return (
    <span className="inline-flex items-center gap-1.5" title={`Confidence ${pct}%`}>
      <span className="h-1.5 w-10 overflow-hidden rounded-full bg-secondary">
        <span className={cn("block h-full rounded-full", tone)} style={{ width: `${Math.max(pct, 4)}%` }} />
      </span>
      {!compact ? <span className="num text-[11px] text-muted-foreground">{pct}%</span> : null}
    </span>
  );
}

export function PageSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading">
      <div className="space-y-2">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-4 w-80" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-28 rounded-xl" />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-56 rounded-xl" />
      ))}
    </div>
  );
}

export function KeyValue({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-medium text-foreground">{children}</span>
    </div>
  );
}

export function SyntheticTag() {
  return (
    <span className="rounded border border-dashed border-warning/60 px-1 text-[10px] font-medium tracking-wide text-[#a86a10] uppercase" title="Synthetic demo data — not real">
      Synthetic
    </span>
  );
}
