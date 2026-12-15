import { AlertTriangle, ShieldAlert } from "lucide-react";
import { Amount } from "@/components/app/primitives";
import type { TaxResult } from "@/lib/tax/engine";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";

/** Renders a deterministic tax-engine result: every figure is a line of the computation. */
export function TaxResultView({ result, status }: { result: TaxResult; status: string }) {
  if (result.status === "professional_review_required") {
    return (
      <div className="rounded-xl border border-warning/50 bg-warning-soft/60 p-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#8a5a12]">
          <ShieldAlert className="size-4" /> Professional review required
        </div>
        <p className="mt-1 text-xs text-[#8a5a12]">FinanceOS did not produce an estimate, because a confident figure is not possible yet:</p>
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-[#8a5a12]">
          {[...result.reasons, ...result.missing].map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {status !== "approved" ? (
        <div className="flex items-center gap-2 rounded-lg border border-dashed border-warning/60 px-3 py-2 text-xs text-[#8a5a12]">
          <AlertTriangle className="size-3.5 shrink-0" /> Draft for professional review — not tax advice and not a filing. FinanceOS never pays tax or files returns.
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <Figure label="Estimated liability for the year" value={result.gross_liability} />
        <Figure label="Net of verified credits" value={result.net_liability} />
        {result.excess_paid ? (
          <Figure label="Paid in excess of the estimate" value={result.excess_paid} strong />
        ) : (
          <Figure label="Remaining after advance tax paid" value={result.remaining} strong />
        )}
      </div>
      <table className="w-full text-sm">
        <tbody className="divide-y">
          {result.steps.map((s, i) => (
            <tr key={i}>
              <td className="py-1.5 pr-3">
                {s.label}
                {s.note ? <div className="text-[11px] text-muted-foreground">{s.note}</div> : null}
              </td>
              <td className="num py-1.5 text-right whitespace-nowrap">
                <Amount value={s.amount} currency />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {result.advance_tax_applicable ? (
        <div>
          <div className="mb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Instalments</div>
          <table className="w-full text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1 text-left font-medium">Due</th>
                <th className="py-1 text-right font-medium">Cumulative</th>
                <th className="py-1 text-right font-medium">Required by then</th>
                <th className="py-1 text-right font-medium">Paid by then</th>
                <th className="py-1 text-right font-medium">Shortfall</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {result.instalments.map((i) => (
                <tr key={i.label} className={cn(i.state === "past" && i.shortfall > 0 && "text-danger")}>
                  <td className="py-1.5">
                    {formatDate(i.due_date)} <span className="text-muted-foreground">({i.state === "past" ? "past" : "upcoming"})</span>
                  </td>
                  <td className="num py-1.5 text-right">{i.cumulative_pct}%</td>
                  <td className="num py-1.5 text-right">
                    <Amount value={i.required_cumulative} />
                  </td>
                  <td className="num py-1.5 text-right">
                    <Amount value={i.paid_by_due} />
                  </td>
                  <td className="num py-1.5 text-right">{i.shortfall ? <Amount value={i.shortfall} /> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Below the advance-tax threshold in the approved rule — no instalments are due on this estimate.</p>
      )}
      <div className="grid gap-3 text-xs sm:grid-cols-2">
        <List title="Assumptions" items={result.assumptions} />
        <List title="Flags for the reviewer" items={[...result.flags, ...result.missing]} warn />
      </div>
      <div className="rounded-lg bg-secondary/50 p-3 text-[11px] text-muted-foreground">
        Rule: <strong className="text-foreground">{result.rule.label}</strong> (v{result.rule.version}) · last verified {result.rule.last_verified_on ? formatDate(result.rule.last_verified_on) : "—"} · {result.engine_version}
        {result.rule.sources.length ? <div className="mt-1">Sources: {result.rule.sources.join("; ")}</div> : null}
      </div>
    </div>
  );
}

function Figure({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className={cn("rounded-lg border p-3", strong && "border-brand/40 bg-brand-soft/40")}>
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="num mt-1 text-lg font-semibold text-navy">
        <Amount value={value} currency />
      </div>
    </div>
  );
}

function List({ title, items, warn }: { title: string; items: string[]; warn?: boolean }) {
  return (
    <div>
      <div className="mb-1 font-semibold text-navy">{title}</div>
      {items.length ? (
        <ul className={cn("list-disc space-y-0.5 pl-4", warn ? "text-[#8a5a12]" : "text-muted-foreground")}>
          {items.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">None</p>
      )}
    </div>
  );
}

