import Link from "next/link";
import { cn } from "@/lib/utils";

/** Server-rendered tab bar driven by a search param (keeps tabs linkable and shareable). */
export function TabLinks({ tabs, active, base, param = "tab", keep = {} }: { tabs: { key: string; label: string; count?: number }[]; active: string; base: string; param?: string; keep?: Record<string, string> }) {
  return (
    <div className="no-print mb-4 flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl border bg-secondary/70 p-1" role="tablist">
      {tabs.map((t) => {
        const sp = new URLSearchParams({ ...keep, [param]: t.key });
        return (
          <Link
            key={t.key}
            role="tab"
            aria-selected={active === t.key}
            href={`${base}?${sp.toString()}`}
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium whitespace-nowrap transition-all",
              active === t.key ? "bg-card text-navy shadow-card ring-1 ring-border" : "text-muted-foreground hover:bg-card/60 hover:text-navy",
            )}
          >
            {t.label}
            {t.count ? <span className="num rounded-full bg-warning-soft px-1.5 text-[10px] font-semibold text-[#a86a10]">{t.count}</span> : null}
          </Link>
        );
      })}
    </div>
  );
}
