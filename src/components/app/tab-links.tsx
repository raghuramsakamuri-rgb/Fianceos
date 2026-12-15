import Link from "next/link";
import { cn } from "@/lib/utils";

/** Server-rendered tab bar driven by a search param (keeps tabs linkable and shareable). */
export function TabLinks({ tabs, active, base, param = "tab", keep = {} }: { tabs: { key: string; label: string; count?: number }[]; active: string; base: string; param?: string; keep?: Record<string, string> }) {
  return (
    <div className="no-print mb-4 flex gap-1 overflow-x-auto border-b" role="tablist">
      {tabs.map((t) => {
        const sp = new URLSearchParams({ ...keep, [param]: t.key });
        return (
          <Link
            key={t.key}
            role="tab"
            aria-selected={active === t.key}
            href={`${base}?${sp.toString()}`}
            className={cn(
              "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-[13px] font-medium whitespace-nowrap transition-colors",
              active === t.key ? "border-brand text-brand" : "border-transparent text-muted-foreground hover:border-border hover:text-navy",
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
