import { CheckCircle2, ShieldCheck } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { appMode, isOpenAIConfigured } from "@/lib/env";

const POINTS = [
  "Invoices and receipts read, validated and posted as balanced double-entry",
  "Bank reconciliation with a deterministic matching engine",
  "P&L, balance sheet and cash flow from approved entries only",
  "Ask questions about your books — every number traced to a source",
];

export default function AuthLayout({ children }: LayoutProps<"/">) {
  const mode = appMode();
  return (
    <div className="grid min-h-screen lg:grid-cols-[1fr_1.05fr]">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-navy bg-[radial-gradient(ellipse_at_top_left,rgba(37,99,235,0.35),transparent_55%),radial-gradient(ellipse_at_bottom_right,rgba(37,99,235,0.18),transparent_50%)] p-12 text-white lg:flex">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.035)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.035)_1px,transparent_1px)] bg-[size:40px_40px] [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_75%)]" />
        <Logo inverted className="relative" />
        <div className="relative max-w-md">
          <p className="text-xs font-medium tracking-[0.14em] text-[#8fb0f5] uppercase">For Indian SMEs and their CAs</p>
          <h1 className="mt-3 text-[34px] leading-[1.15] font-semibold tracking-[-0.025em]">Your AI-powered finance department.</h1>
          <ul className="mt-8 space-y-2.5">
            {POINTS.map((p) => (
              <li key={p} className="flex gap-3 rounded-lg border border-white/[0.06] bg-white/[0.03] px-3.5 py-2.5 text-sm text-[#d3dbe7] backdrop-blur-sm">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[#6e9bf7]" />
                {p}
              </li>
            ))}
          </ul>
        </div>
        <div className="relative flex items-center gap-2 text-xs text-[#8a99ad]">
          <ShieldCheck className="size-4" />
          Tenant-isolated data · AI never posts without human approval · Full audit trail
        </div>
        <div aria-hidden className="pointer-events-none absolute -right-40 -bottom-40 size-[28rem] rounded-full border border-white/5" />
        <div aria-hidden className="pointer-events-none absolute -right-24 -bottom-24 size-[20rem] rounded-full border border-white/5" />
      </aside>
      <main className="flex flex-col bg-card px-5 py-8 sm:px-10">
        <div className="lg:hidden">
          <Logo />
        </div>
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">{children}</div>
        <p className="text-center text-[11px] text-muted-foreground">
          {mode === "local" ? "Local mode — data is stored on this server, not in Supabase." : "Secured by Supabase Auth."}{" "}
          {isOpenAIConfigured() ? "AI extraction enabled." : "AI features run in rule-based mode (no OpenAI key)."}
        </p>
      </main>
    </div>
  );
}
