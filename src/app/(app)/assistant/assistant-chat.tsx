"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUp, Calculator, ChevronDown, FileSearch, Info, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatINR } from "@/lib/money";
import { cn } from "@/lib/utils";

interface Ref {
  type: string;
  id?: string;
  label: string;
  href: string;
  amount?: number;
}
interface Result {
  tool: string;
  title: string;
  summary: string;
  calculation: string[];
  references: Ref[];
  table?: { columns: string[]; rows: (string | number)[][] };
  unavailable?: string;
}
interface Answer {
  answer: string;
  results: Result[];
  method: "openai" | "rules";
  notice?: string;
}
type Msg = { role: "user"; text: string } | { role: "assistant"; answer: Answer } | { role: "error"; text: string };

function ResultCard({ r }: { r: Result }) {
  const [open, setOpen] = React.useState(false);
  return (
    <div className="rounded-lg border bg-card">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <span className="text-xs font-semibold text-navy">{r.title}</span>
        {r.unavailable ? <span className="text-[11px] text-warning">No data</span> : null}
      </div>
      {r.table && !r.unavailable ? (
        <div className="max-h-72 overflow-auto">
          <table className="data-table w-full text-xs">
            <thead className="sticky top-0 bg-secondary/80 text-muted-foreground">
              <tr>
                {r.table.columns.map((c, i) => (
                  <th key={c} className={cn("px-3 py-1.5 font-medium", i === 0 ? "text-left" : "text-right")}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.table.rows.map((row, i) => (
                <tr key={i} className="border-t">
                  {row.map((cell, j) => (
                    <td key={j} className={cn("px-3 py-1.5", j === 0 ? "text-left" : "num text-right")}>
                      {typeof cell === "number" ? formatINR(cell) : cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <button className="flex w-full items-center gap-1.5 border-t px-3 py-2 text-left text-[11px] text-muted-foreground hover:text-navy" onClick={() => setOpen((o) => !o)}>
        <Calculator className="size-3" /> How this was calculated
        <ChevronDown className={cn("ml-auto size-3 transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <ul className="space-y-1 border-t bg-secondary/30 px-3 py-2 text-[11px] text-muted-foreground">
          {r.calculation.map((c) => (
            <li key={c}>• {c}</li>
          ))}
        </ul>
      ) : null}
      {r.references.length ? (
        <div className="border-t px-3 py-2">
          <div className="mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <FileSearch className="size-3" /> Sources
          </div>
          <ul className="space-y-0.5">
            {r.references.map((ref, i) => (
              <li key={`${ref.href}-${i}`} className="flex items-center justify-between gap-3 text-xs">
                <Link href={ref.href} className="truncate text-brand hover:underline">
                  {ref.label}
                </Link>
                {ref.amount !== undefined ? <span className="num shrink-0 text-muted-foreground">{formatINR(ref.amount)}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function AssistantChat({ suggestions, businessName, aiEnabled }: { suggestions: string[]; businessName: string; aiEnabled: boolean }) {
  const [messages, setMessages] = React.useState<Msg[]>([]);
  const [input, setInput] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const end = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, busy]);

  async function ask(q: string) {
    const question = q.trim();
    if (!question || busy) return;
    setMessages((m) => [...m, { role: "user", text: question }]);
    setInput("");
    setBusy(true);
    try {
      const res = await fetch("/api/assistant", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question }) });
      const body = await res.json();
      if (!res.ok) setMessages((m) => [...m, { role: "error", text: body.error ?? "Something went wrong" }]);
      else setMessages((m) => [...m, { role: "assistant", answer: body as Answer }]);
    } catch {
      setMessages((m) => [...m, { role: "error", text: "Network error" }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col">
      <div className="space-y-5 pb-36">
        {messages.length === 0 ? (
          <div className="rounded-xl border bg-card p-6">
            <div className="flex items-center gap-2 text-sm font-semibold text-navy">
              <Sparkles className="size-4 text-brand" /> What would you like to know about {businessName}?
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {aiEnabled
                ? "Answers are written by OpenAI using only figures returned by FinanceOS's calculation tools, and checked before you see them."
                : "Running in rule-based mode (no OpenAI key): questions are routed to the matching calculation and answered with a templated explanation."}
            </p>
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              {suggestions.map((s) => (
                <button key={s} onClick={() => void ask(s)} className="rounded-lg border px-3 py-2.5 text-left text-sm text-navy transition-colors hover:border-brand/40 hover:bg-brand-soft/40">
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {messages.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="flex justify-end">
              <div className="max-w-[85%] rounded-2xl rounded-br-md bg-navy px-4 py-2.5 text-sm text-white">{m.text}</div>
            </div>
          ) : m.role === "error" ? (
            <div key={i} className="rounded-lg border border-danger/30 bg-danger-soft px-4 py-2.5 text-sm text-danger">
              {m.text}
            </div>
          ) : (
            <div key={i} className="space-y-3">
              <div className="flex gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-soft">
                  <Sparkles className="size-3.5 text-brand" />
                </span>
                <div className="min-w-0 flex-1 space-y-3">
                  <div className="text-sm leading-relaxed whitespace-pre-line text-foreground">{m.answer.answer}</div>
                  {m.answer.notice ? (
                    <div className="flex gap-1.5 rounded-md bg-warning-soft px-2.5 py-1.5 text-[11px] text-[#8a5a12]">
                      <Info className="mt-0.5 size-3 shrink-0" /> {m.answer.notice}
                    </div>
                  ) : null}
                  {m.answer.results.map((r, j) => (
                    <ResultCard key={j} r={r} />
                  ))}
                  <div className="text-[10px] text-muted-foreground">
                    {m.answer.method === "openai" ? "Worded by AI · figures from FinanceOS calculations" : "Deterministic answer · figures from FinanceOS calculations"} · not tax or investment advice
                  </div>
                </div>
              </div>
            </div>
          ),
        )}
        {busy ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Calculating from your books…
          </div>
        ) : null}
        <div ref={end} />
      </div>
      <form
        className="sticky bottom-4 rounded-2xl border bg-card p-2 shadow-lg"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(input);
        }}
      >
        <div className="flex items-end gap-2">
          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void ask(input);
              }
            }}
            rows={1}
            placeholder="Ask about revenue, expenses, cash, unpaid invoices…"
            className="max-h-40 min-h-10 resize-none border-0 shadow-none focus-visible:ring-0"
            aria-label="Your question"
          />
          <Button type="submit" size="icon" disabled={busy || !input.trim()} aria-label="Send">
            <ArrowUp />
          </Button>
        </div>
        {messages.length ? (
          <div className="flex flex-wrap gap-1.5 px-2 pt-2">
            {suggestions.slice(0, 4).map((s) => (
              <button key={s} type="button" onClick={() => void ask(s)} className="rounded-full border px-2.5 py-0.5 text-[11px] text-muted-foreground hover:text-navy">
                {s}
              </button>
            ))}
          </div>
        ) : null}
      </form>
    </div>
  );
}
