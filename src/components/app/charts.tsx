"use client";

import * as React from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatINR } from "@/lib/money";

/** Validated categorical pair (dataviz validator: all checks pass on #fff). */
export const SERIES = { revenue: "#2563EB", expenses: "#D9762B" } as const;

function compact(n: number) {
  const abs = Math.abs(n);
  if (abs >= 1e7) return `${(n / 1e7).toFixed(1)}Cr`;
  if (abs >= 1e5) return `${(n / 1e5).toFixed(1)}L`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(0)}k`;
  return String(Math.round(n));
}

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: readonly { payload?: unknown }[]; label?: unknown }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload as { revenue: number; expenses: number; profit: number };
  return (
    <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
      <div className="mb-1.5 font-medium text-navy">{String(label ?? "")}</div>
      {[
        ["Revenue", row.revenue, SERIES.revenue],
        ["Expenses", row.expenses, SERIES.expenses],
      ].map(([name, v, c]) => (
        <div key={name as string} className="flex items-center justify-between gap-6">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className="size-2 rounded-sm" style={{ background: c as string }} />
            {name}
          </span>
          <span className="num font-medium text-foreground">{formatINR(v as number)}</span>
        </div>
      ))}
      <div className="mt-1.5 flex justify-between gap-6 border-t pt-1.5">
        <span className="text-muted-foreground">Net profit</span>
        <span className="num font-semibold text-foreground">{formatINR(row.profit)}</span>
      </div>
    </div>
  );
}

export function RevenueExpenseChart({ data }: { data: { label: string; revenue: number; expenses: number; profit: number }[] }) {
  const [table, setTable] = React.useState(false);
  if (data.every((d) => !d.revenue && !d.expenses)) {
    return (
      <div className="flex h-64 flex-col items-center justify-center rounded-lg border border-dashed text-center">
        <div className="text-[13px] font-medium text-navy">No revenue or expenses yet</div>
        <p className="mt-1 max-w-xs text-[12px] text-muted-foreground">Monthly revenue and expenses appear here as soon as invoices and bills are posted.</p>
      </div>
    );
  }
  return (
    <div>
      <div className="mb-3 flex items-center gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm" style={{ background: SERIES.revenue }} /> Revenue
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm" style={{ background: SERIES.expenses }} /> Expenses
        </span>
        <button className="ml-auto text-brand hover:underline" onClick={() => setTable((t) => !t)}>
          {table ? "Show chart" : "Show table"}
        </button>
      </div>
      {table ? (
        <table className="data-table w-full text-xs">
          <thead>
            <tr className="border-b text-muted-foreground">
              <th className="py-1.5 text-left font-medium">Month</th>
              <th className="text-right font-medium">Revenue</th>
              <th className="text-right font-medium">Expenses</th>
              <th className="text-right font-medium">Net profit</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.label} className="border-b last:border-0">
                <td className="py-1.5">{d.label}</td>
                <td className="num text-right">{formatINR(d.revenue)}</td>
                <td className="num text-right">{formatINR(d.expenses)}</td>
                <td className="num text-right font-medium">{formatINR(d.profit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} barGap={2} barCategoryGap="28%" margin={{ top: 4, right: 4, bottom: 0, left: -8 }}>
              <CartesianGrid vertical={false} stroke="#eef0f3" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#697586" }} />
              <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#697586" }} tickFormatter={compact} width={48} />
              <Tooltip content={(p) => <ChartTooltip active={p.active} payload={p.payload} label={p.label} />} cursor={{ fill: "rgba(20,36,58,0.04)" }} />
              <Bar dataKey="revenue" name="Revenue" fill={SERIES.revenue} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
              <Bar dataKey="expenses" name="Expenses" fill={SERIES.expenses} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

/** Single-series ranked breakdown: one hue, labelled rows (no legend needed). */
export function BreakdownBars({ rows, total }: { rows: { label: string; amount: number; href?: string }[]; total: number }) {
  const max = Math.max(...rows.map((r) => r.amount), 1);
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.label} className="group" title={`${r.label}: ${formatINR(r.amount)}${r.href ? " — click to see the transactions" : ""}`}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-xs">
            {r.href ? (
              <a href={r.href} className="text-foreground hover:text-brand hover:underline">
                {r.label}
              </a>
            ) : (
              <span className="text-foreground">{r.label}</span>
            )}
            <span className="num text-muted-foreground">
              <span className="font-medium text-foreground">{formatINR(r.amount)}</span> · {total ? Math.round((r.amount / total) * 100) : 0}%
            </span>
          </div>
          <div className="h-2 rounded-full bg-secondary">
            <div className="h-2 rounded-full bg-brand transition-opacity group-hover:opacity-80" style={{ width: `${Math.max((r.amount / max) * 100, 2)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;

/** Single-series daily cash balance: one hue, soft fill, crosshair tooltip. */
export function CashTrendChart({ data, height = 140 }: { data: { date: string; balance: number }[]; height?: number }) {
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 6, right: 2, bottom: 0, left: 2 }}>
          <defs>
            <linearGradient id="cashFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={SERIES.revenue} stopOpacity={0.16} />
              <stop offset="100%" stopColor={SERIES.revenue} stopOpacity={0} />
            </linearGradient>
          </defs>
          <XAxis dataKey="date" tickFormatter={shortDate} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={48} tick={{ fontSize: 11, fill: "#697586" }} />
          {/* Start at ₹0 so small dips are not exaggerated; only go below zero if the balance does. */}
          <YAxis hide domain={[(min: number) => Math.min(0, min), "auto"]} />
          <Tooltip
            cursor={{ stroke: "#9aa4b2", strokeWidth: 1, strokeDasharray: "3 3" }}
            content={(p) =>
              p.active && p.payload?.length ? (
                <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                  <div className="text-muted-foreground">{shortDate(String(p.label))}</div>
                  <div className="num mt-0.5 font-semibold text-navy">{formatINR((p.payload[0].payload as { balance: number }).balance)}</div>
                </div>
              ) : null
            }
          />
          <Area type="monotone" dataKey="balance" stroke={SERIES.revenue} strokeWidth={2} fill="url(#cashFill)" isAnimationActive={false} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "#fff" }} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
