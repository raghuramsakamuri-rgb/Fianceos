"use client";

import * as React from "react";
import Link from "next/link";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { AUDIT_CATEGORIES, auditLabel } from "@/lib/audit/labels";

export interface AuditRowView {
  id: string;
  when: string;
  action: string;
  summary: string;
  who: string;
  automated: boolean;
  client?: string;
  href?: string | null;
}

/** Audit log with plain-English event names and filters (category, person, client, text). */
export function AuditLogTable({ rows, showClient = false }: { rows: AuditRowView[]; showClient?: boolean }) {
  const [category, setCategory] = React.useState("");
  const [who, setWho] = React.useState("");
  const [client, setClient] = React.useState("");
  const [q, setQ] = React.useState("");
  const labelled = React.useMemo(() => rows.map((r) => ({ ...r, ...auditLabel(r.action) })), [rows]);
  const people = [...new Set(rows.map((r) => r.who))].sort();
  const clients = [...new Set(rows.map((r) => r.client ?? ""))].filter(Boolean).sort();
  const categories = AUDIT_CATEGORIES.filter((c) => labelled.some((r) => r.category === c));
  const needle = q.trim().toLowerCase();
  const shown = labelled.filter(
    (r) =>
      (!category || r.category === category) &&
      (!who || r.who === who) &&
      (!client || r.client === client) &&
      (!needle || `${r.label} ${r.summary} ${r.who} ${r.client ?? ""}`.toLowerCase().includes(needle)),
  );
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search events" className="h-8 pl-8 text-xs" aria-label="Search events" />
        </div>
        <NativeSelect value={category} onChange={(e) => setCategory(e.target.value)} className="h-8 text-xs" aria-label="Filter by area">
          <option value="">All areas</option>
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </NativeSelect>
        <NativeSelect value={who} onChange={(e) => setWho(e.target.value)} className="h-8 text-xs" aria-label="Filter by person">
          <option value="">Everyone</option>
          {people.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </NativeSelect>
        {showClient && clients.length > 1 ? (
          <NativeSelect value={client} onChange={(e) => setClient(e.target.value)} className="h-8 text-xs" aria-label="Filter by client">
            <option value="">All clients</option>
            {clients.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </NativeSelect>
        ) : null}
        <span className="text-meta ml-auto">
          {shown.length} of {rows.length} events
        </span>
      </div>
      {shown.length ? (
        <ul className="divide-y">
          {shown.map((r) => (
            <li key={r.id} className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:items-baseline sm:gap-4">
              <span className="w-36 shrink-0 text-xs whitespace-nowrap text-muted-foreground">{r.when}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  {r.href ? (
                    <Link href={r.href} className="font-medium text-navy hover:text-brand hover:underline">
                      {r.label}
                    </Link>
                  ) : (
                    <span className="font-medium text-navy">{r.label}</span>
                  )}
                  <span className="text-[11px] text-muted-foreground">{r.category}</span>
                </div>
                <div className="text-xs text-muted-foreground">{r.summary}</div>
              </div>
              <div className="shrink-0 text-xs sm:text-right">
                <div>
                  {r.who}
                  {r.automated ? <span className="text-muted-foreground"> (automated)</span> : null}
                </div>
                {showClient && r.client ? <div className="text-muted-foreground">{r.client}</div> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-10 text-center text-sm text-muted-foreground">No events match these filters.</p>
      )}
    </div>
  );
}
