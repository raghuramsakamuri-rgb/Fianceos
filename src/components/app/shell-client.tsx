"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  BookOpenCheck,
  Briefcase,
  Building2,
  CalendarCheck2,
  Check,
  ChevronsUpDown,
  FileText,
  Gauge,
  Landmark,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Scale,
  Settings,
  ShieldCheck,
  Sparkles,
  Stamp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Logo } from "@/components/brand/logo";
import { cn } from "@/lib/utils";
import { logoutAction } from "@/app/actions/auth";
import { switchBusinessAction } from "@/app/actions/business";
import { markNotificationsRead } from "@/app/actions/notifications";

export type Persona = "admin" | "operator" | "ca" | "client";

export interface ShellData {
  user: { name: string; email: string };
  persona: Persona;
  business: { id: string; name: string; isDemo: boolean; role: string; via: "member" | "ca" | "staff"; firmName: string | null; canManage: boolean } | null;
  businesses: { id: string; name: string; role: string; via: "member" | "ca" | "staff"; isDemo: boolean }[];
  isFirmMember: boolean;
  isRuleApprover: boolean;
  counts: { documents: number; entries: number; reconciliation: number; compliance: number; requests: number; reviews: number; exceptions: number };
  mode: "local" | "supabase";
  ai: boolean;
}

type NavItem = { href: string; label: string; icon: React.ElementType; count?: keyof ShellData["counts"] };

/** One navigation per persona over the same underlying pages (no duplicated functionality). */
function navGroups(data: ShellData): { label: string | null; items: NavItem[] }[] {
  const b = data.business;
  const books: NavItem[] = [
    { href: "/documents", label: "Documents", icon: FileText, count: "documents" },
    { href: "/accounting", label: "Accounting", icon: BookOpenCheck, count: "entries" },
    { href: "/reconciliation", label: "Reconciliation", icon: ArrowLeftRight, count: "reconciliation" },
    { href: "/close", label: "Monthly close", icon: CalendarCheck2 },
    { href: "/reports", label: "Reports", icon: BarChart3 },
    { href: "/compliance", label: "Tax & Compliance", icon: ShieldCheck, count: "compliance" },
    { href: "/requests", label: "Requests & messages", icon: MessageSquare, count: "requests" },
  ];
  if (data.persona === "client") {
    return [
      {
        label: null,
        items: [
          { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
          { href: "/requests", label: "Requests & messages", icon: MessageSquare, count: "requests" },
          { href: "/documents", label: "Documents", icon: FileText },
        ],
      },
      {
        label: "Your finances",
        items: [
          { href: "/close", label: "Monthly bookkeeping", icon: CalendarCheck2 },
          { href: "/reports", label: "Reports", icon: BarChart3 },
          { href: "/compliance", label: "Tax & Compliance", icon: ShieldCheck, count: "compliance" },
          { href: "/reconciliation", label: "Reconciliation", icon: ArrowLeftRight },
          { href: "/accounting", label: "Accounting", icon: BookOpenCheck, count: "entries" },
        ],
      },
      { label: null, items: [{ href: "/assistant", label: "AI Assistant", icon: Sparkles }, ...(b ? [{ href: `/clients/${b.id}`, label: "Your service", icon: Briefcase }] : [])] },
    ];
  }
  const top: NavItem[] =
    data.persona === "ca"
      ? [
          { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
          { href: "/clients", label: "Clients", icon: Building2 },
          { href: "/ca-portal", label: "CA Review", icon: Stamp, count: "reviews" },
        ]
      : [
          { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
          { href: "/clients", label: "Clients", icon: Building2 },
          { href: "/operations", label: "Service Operations", icon: Gauge, count: "exceptions" },
        ];
  return [
    { label: null, items: top },
    ...(b ? [{ label: `Client · ${b.name}`, items: [...books, { href: `/clients/${b.id}`, label: "Client profile", icon: Briefcase } as NavItem] }] : []),
    { label: null, items: [{ href: "/assistant", label: "AI Assistant", icon: Sparkles }, ...(data.persona === "admin" || data.isRuleApprover ? [{ href: "/tax-rules", label: "Tax rules", icon: Scale } as NavItem] : [])] },
  ];
}

function initials(name: string) {
  return name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

function BusinessSwitcher({ data }: { data: ShellData }) {
  const [pending, start] = React.useTransition();
  if (!data.business) {
    return (
      <Link href="/onboarding" className="flex items-center gap-2 rounded-lg border border-dashed border-white/20 px-3 py-2 text-sm text-[#aab6c8] hover:bg-white/5 hover:text-white">
        <Building2 className="size-4" /> Add a business
      </Link>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex w-full items-center gap-2.5 rounded-lg border border-white/10 bg-white/[0.06] px-2.5 py-2 text-left transition-colors hover:bg-white/10 data-[popup-open]:bg-white/10"
        disabled={pending}
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-brand text-[11px] font-semibold text-white">{initials(data.business.name)}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-white">{data.business.name}</span>
          <span className="block truncate text-[11px] text-[#8a99ad]">
            {data.business.via === "ca" ? `Client · ${data.business.firmName ?? "CA access"}` : data.business.via === "staff" ? "Client · FinanceOS" : data.business.role.replace("_", " ")}
          </span>
        </span>
        <ChevronsUpDown className="size-3.5 shrink-0 text-[#8a99ad]" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Businesses</DropdownMenuLabel>
          {data.businesses.map((b) => (
            <DropdownMenuItem key={b.id} onClick={() => start(() => void switchBusinessAction(b.id))}>
              <span className="min-w-0 flex-1 truncate">{b.name}</span>
              {b.via === "ca" ? <span className="text-[10px] text-muted-foreground">CA</span> : b.via === "staff" ? <span className="text-[10px] text-muted-foreground">Client</span> : null}
              {b.id === data.business?.id ? <Check className="size-3.5" /> : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {data.persona === "admin" ? (
          <DropdownMenuItem render={<Link href="/clients/new" />}>
            <Building2 /> New client
          </DropdownMenuItem>
        ) : data.persona === "client" ? (
          <DropdownMenuItem render={<Link href="/onboarding" />}>
            <Building2 /> Add business
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem render={<Link href="/clients" />}>
            <Building2 /> All clients
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SidebarNav({ data, onNavigate }: { data: ShellData; onNavigate?: () => void }) {
  const pathname = usePathname();
  const active = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const item = (href: string, label: string, Icon: React.ElementType, count?: number) => (
    <Link
      key={href}
      href={href}
      onClick={onNavigate}
      className={cn(
        "group relative flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors",
        active(href)
          ? "bg-sidebar-accent text-white before:absolute before:top-2 before:bottom-2 before:-left-3 before:w-[3px] before:rounded-r-full before:bg-[#6e9bf7]"
          : "text-[#aab6c8] hover:bg-white/5 hover:text-white",
      )}
    >
      <Icon className={cn("size-4", active(href) ? "text-[#8fb0f5]" : "text-[#7d8ba1] group-hover:text-white")} />
      <span className="flex-1">{label}</span>
      {count ? <span className="num rounded-full bg-warning/20 px-1.5 text-[10px] font-semibold text-[#f5c26b]">{count}</span> : null}
    </Link>
  );
  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="px-4 pt-5 pb-4">
        <Link href="/dashboard" onClick={onNavigate}>
          <Logo inverted />
        </Link>
      </div>
      <div className="px-3 pb-3">
        <BusinessSwitcher data={data} />
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3" aria-label="Main">
        {navGroups(data).map((g, gi) => (
          <div key={gi} className={gi ? "pt-4" : ""}>
            {g.label ? <div className="truncate px-2.5 pb-1.5 text-[10px] font-semibold tracking-wider text-[#6f7f96] uppercase" title={g.label}>{g.label}</div> : null}
            <div className="space-y-0.5">{g.items.map((n) => item(n.href, n.label, n.icon, n.count ? data.counts[n.count] : undefined))}</div>
          </div>
        ))}
        <div className="px-2.5 pt-5 pb-1.5 text-[10px] font-semibold tracking-wider text-[#6f7f96] uppercase">Workspace</div>
        {data.isFirmMember && data.persona === "client" ? item("/ca-portal", "CA Review", Landmark) : null}
        {item("/settings", "Settings", Settings)}
      </nav>
      <div className="space-y-3 border-t border-white/10 p-3">
        <div className="flex flex-wrap gap-1.5 px-1 text-[10px]">
          <span className={cn("rounded px-1.5 py-0.5 font-medium", data.mode === "supabase" ? "bg-success/15 text-[#5fd39d]" : "bg-warning/20 text-[#f5c26b]")} title={data.mode === "supabase" ? "Data in Supabase Postgres with RLS" : "Local embedded store — not for production"}>
            {data.mode === "supabase" ? "Supabase" : "Local mode"}
          </span>
          <span className={cn("rounded px-1.5 py-0.5 font-medium", data.ai ? "bg-brand/25 text-[#a9c4fa]" : "bg-white/10 text-[#aab6c8]")} title={data.ai ? "OpenAI connected" : "AI runs in rule-based mode"}>
            {data.ai ? "AI: OpenAI" : "AI: rules mode"}
          </span>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger className="flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-white/5">
            <span className="flex size-7 items-center justify-center rounded-full bg-brand text-[11px] font-semibold text-white">{initials(data.user.name)}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-white">{data.user.name}</span>
              <span className="block truncate text-[11px] text-[#8a99ad]">{data.user.email}</span>
            </span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            <DropdownMenuItem render={<Link href="/settings" />}>
              <Settings /> Settings
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => void logoutAction()}>
              <LogOut /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

export function MobileNav({ data }: { data: ShellData }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={<Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open navigation" />}>
        <Menu />
      </SheetTrigger>
      <SheetContent side="left" className="w-72 p-0">
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <SidebarNav data={data} onNavigate={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}

export interface NotificationItem {
  id: string;
  title: string;
  body: string | null;
  link: string | null;
  read: boolean;
  createdAt: string;
}

export function NotificationsBell({ items, unread }: { items: NotificationItem[]; unread: number }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="icon" aria-label={`Notifications (${unread} unread)`} className="relative" />}>
        <Bell />
        {unread ? <span className="absolute top-1 right-1 flex size-4 items-center justify-center rounded-full bg-danger text-[9px] font-semibold text-white">{unread > 9 ? "9+" : unread}</span> : null}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] p-0">
        <div className="flex items-center justify-between border-b px-4 py-2.5">
          <span className="text-sm font-semibold text-navy">Notifications</span>
          {unread ? (
            <button className="text-xs text-brand hover:underline disabled:opacity-50" disabled={pending} onClick={() => start(() => void markNotificationsRead())}>
              Mark all read
            </button>
          ) : null}
        </div>
        <div className="max-h-96 overflow-y-auto">
          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-muted-foreground">You&apos;re all caught up.</p>
          ) : (
            items.map((n) => (
              <button
                key={n.id}
                className={cn("flex w-full gap-3 border-b px-4 py-3 text-left last:border-0 hover:bg-secondary", !n.read && "bg-brand-soft/40")}
                onClick={() => {
                  start(() => void markNotificationsRead([n.id]));
                  if (n.link) router.push(n.link);
                }}
              >
                <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", n.read ? "bg-transparent" : "bg-brand")} />
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium text-navy">{n.title}</span>
                  {n.body ? <span className="mt-0.5 block text-xs text-muted-foreground">{n.body}</span> : null}
                  <span className="mt-1 block text-[10px] text-muted-foreground">{n.createdAt}</span>
                </span>
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
