/**
 * Enforces the core rule mechanically:
 *   "Never use an LLM to calculate financial statements or post accounting entries."
 * 1. Deterministic modules (ledger engine, posting rules, reports, dashboard, reconciliation,
 *    invoices/payments, the accounting service) must not be able to reach the LLM client,
 *    directly or through any chain of imports.
 * 2. Only the accounting service may move a journal entry to "posted".
 * 3. The assistant's grounding guard rejects any number the model derived itself.
 */
import { describe, expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { answerIsGrounded, numbersInText } from "@/lib/agents/analyst-agent";

const ROOT = path.resolve(import.meta.dirname, "..", "src");

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return spec === "openai" ? "pkg:openai" : null;
  for (const ext of [".ts", ".tsx", "/index.ts"]) if (fs.existsSync(base + ext)) return base + ext;
  return null;
}

function importsOf(file: string): string[] {
  const src = fs.readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of src.matchAll(/(?:import|export)\s+(?:type\s+)?(?:[^"']*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)) {
    // Type-only imports carry no runtime code.
    if (/^\s*(import|export)\s+type\s/.test(m[0])) continue;
    const r = resolveImport(file, m[1] ?? m[2]);
    if (r) out.push(r);
  }
  return out;
}

/** Returns the import chain from `entry` to an LLM module, or null if none exists. */
function pathToLlm(entry: string): string[] | null {
  const llm = (f: string) => f === "pkg:openai" || f.endsWith(path.join("agents", "openai.ts"));
  const seen = new Set<string>();
  const stack: string[][] = [[entry]];
  while (stack.length) {
    const chain = stack.pop()!;
    const f = chain[chain.length - 1];
    if (llm(f)) return chain;
    if (seen.has(f) || f.startsWith("pkg:")) continue;
    seen.add(f);
    for (const dep of importsOf(f)) stack.push([...chain, dep]);
  }
  return null;
}

const DETERMINISTIC = [
  "lib/accounting/engine.ts",
  "lib/accounting/posting-rules.ts",
  "lib/accounting/drilldown.ts",
  "lib/accounting/chart-of-accounts.ts",
  "lib/reconciliation/engine.ts",
  "lib/services/accounting.ts",
  "lib/services/reports.ts",
  "lib/services/dashboard.ts",
  "lib/services/invoices.ts",
  "lib/services/reconciliation.ts",
  "lib/services/bank.ts",
  "lib/agents/finance-tools.ts",
  "lib/agents/validate-extraction.ts",
  "app/api/reports/export/route.ts",
  "app/(app)/reports/page.tsx",
  // Managed service: tax workings, close, operations and import adapters.
  "lib/tax/engine.ts",
  "lib/tax/rules.ts",
  "lib/services/tax.ts",
  "lib/services/close.ts",
  "lib/services/period-lock.ts",
  "lib/services/operations.ts",
  "lib/services/imports.ts",
  "lib/integrations/adapters.ts",
  "lib/agents/operations-agent.ts",
  "app/actions/tax.ts",
  "app/actions/close.ts",
  "components/app/tax-result.tsx",
];

describe("architecture: no LLM in deterministic accounting code", () => {
  for (const rel of DETERMINISTIC) {
    test(rel, () => {
      const chain = pathToLlm(path.join(ROOT, rel));
      expect(chain?.map((c) => path.relative(ROOT, c)) ?? null).toBeNull();
    });
  }

  test("only the accounting service can mark a journal entry as posted", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, f.name);
        if (f.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(f.name)) {
          const src = fs.readFileSync(full, "utf8");
          // A direct write of status "posted" to journal_entries, bypassing validation.
          if (/update\(\s*"journal_entries"[\s\S]{0,200}status:\s*"posted"/.test(src) && !full.endsWith(path.join("services", "accounting.ts"))) offenders.push(path.relative(ROOT, full));
        }
      }
    };
    walk(ROOT);
    expect(offenders).toEqual([]);
  });
});

describe("assistant grounding guard", () => {
  const tool = {
    title: "Profit & loss — November 2026",
    summary: "For November 2026, revenue was ₹5,08,000.00, total expenses were ₹6,34,000.00, giving a net loss of ₹1,26,000.00.",
    calculation: ["Net margin = net profit ÷ revenue = -24.8%; gross margin = 43.1%"],
    references: [],
    amounts: [508000, 634000, -126000],
  };
  test("accepts figures copied verbatim", () => {
    expect(answerIsGrounded("Revenue in November 2026 was ₹5,08,000.00 and you made a loss of ₹1,26,000.00 (net margin -24.8%).", [tool])).toBe(true);
  });
  test("rejects amounts the model computed or invented", () => {
    expect(answerIsGrounded("Revenue plus expenses came to ₹11,42,000.00.", [tool])).toBe(false);
  });
  test("rejects rounded conversions (lakh, crore, k); exact restatements are harmless", () => {
    expect(answerIsGrounded("Revenue was about ₹5.1 lakh.", [tool])).toBe(false);
    expect(answerIsGrounded("Revenue was ₹510k.", [tool])).toBe(false);
    expect(answerIsGrounded("Revenue was ₹508k.", [tool])).toBe(true); // exactly ₹5,08,000
    expect(answerIsGrounded("Revenue was ₹5,08,000.", [tool])).toBe(true); // same value, no decimals shown
  });
  test("rejects percentages the model derived", () => {
    expect(answerIsGrounded("Expenses were 125% of revenue.", [tool])).toBe(false);
  });
  test("number parsing scales Indian units", () => {
    expect(numbersInText("₹15.2 lakh and 2 crore and 12.5%")).toEqual([1520000, 20000000, 12.5]);
  });
});
