import { cn } from "@/lib/utils";

export function LogoMark({ className, inverted = false }: { className?: string; inverted?: boolean }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={cn("size-7", className)}>
      <rect width="32" height="32" rx="8" fill={inverted ? "#2563EB" : "#14243A"} />
      <path d="M9 22V10h10" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M9 16h7" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" fill="none" />
      <circle cx="22.5" cy="21.5" r="2.6" fill={inverted ? "#BFD3FB" : "#2563EB"} />
    </svg>
  );
}

export function Logo({ className, inverted = false }: { className?: string; inverted?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark inverted={inverted} />
      <span className={cn("text-[15px] font-semibold tracking-tight", inverted ? "text-white" : "text-navy")}>FinanceOS</span>
    </span>
  );
}
