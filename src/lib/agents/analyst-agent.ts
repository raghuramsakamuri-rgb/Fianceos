import "server-only";
import type OpenAI from "openai";
import type { BusinessContext } from "@/lib/auth/context";
import { env } from "@/lib/env";
import { formatINR } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { CATEGORY_LABELS } from "@/lib/accounting/chart-of-accounts";
import type { ExpenseCategory } from "@/lib/db/schema";
import { getOpenAI } from "./openai";
import { categoryFromText, FinanceTools, periodFromText, type PeriodArg, type ToolResult } from "./finance-tools";
import { logAgentRun } from "@/lib/services/audit";

/**
 * FINANCE ANALYST AGENT
 * Input:  a natural-language question from an authenticated user of ONE business.
 * Output: an answer, the calculation steps, references to source records, and the data
 *         tables used — all produced by deterministic tools (finance-tools.ts).
 * Guard:  when an LLM writes the prose, every rupee amount in its answer must appear in the
 *         tool outputs; otherwise the answer is discarded and the deterministic summary used.
 */
export interface AssistantAnswer {
  answer: string;
  results: Omit<ToolResult, "amounts" | "data">[];
  method: "openai" | "rules";
  notice?: string;
}

type ToolName =
  | "profit_and_loss"
  | "expenses_by_category"
  | "largest_expenses"
  | "revenue"
  | "outstanding_receivables"
  | "outstanding_payables"
  | "cash_position"
  | "profit_trend"
  | "attention_items";

const PERIOD_SCHEMA = {
  type: "object",
  properties: {
    preset: { type: "string", enum: ["this_month", "last_month", "last_3_months", "this_quarter", "this_fy", "last_fy"] },
    month: { type: "string", description: "A specific calendar month as YYYY-MM" },
  },
};

const TOOL_DEFS: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  { type: "function", function: { name: "profit_and_loss", description: "Revenue, expenses and net profit for a period.", parameters: { type: "object", properties: { period: PERIOD_SCHEMA } } } },
  {
    type: "function",
    function: {
      name: "expenses_by_category",
      description: "Total spend for a period, optionally for one category, with the underlying transactions.",
      parameters: { type: "object", properties: { period: PERIOD_SCHEMA, category: { type: "string", enum: Object.keys(CATEGORY_LABELS).filter((c) => c !== "revenue") } } },
    },
  },
  { type: "function", function: { name: "largest_expenses", description: "Largest individual expense transactions in a period.", parameters: { type: "object", properties: { period: PERIOD_SCHEMA, limit: { type: "integer" } } } } },
  { type: "function", function: { name: "revenue", description: "Revenue for a period, split by customer.", parameters: { type: "object", properties: { period: PERIOD_SCHEMA } } } },
  { type: "function", function: { name: "outstanding_receivables", description: "Customers with unpaid invoices (accounts receivable), including overdue.", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "outstanding_payables", description: "Vendors the business still owes (accounts payable), including overdue.", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "cash_position", description: "Current cash and bank balance from the books and latest bank statement.", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "profit_trend", description: "Monthly revenue, expenses and profit for the last N months.", parameters: { type: "object", properties: { months: { type: "integer" } } } } },
  { type: "function", function: { name: "attention_items", description: "Items needing action: documents to review, entries to approve, unreconciled bank lines, overdue compliance and invoices.", parameters: { type: "object", properties: {} } } },
];

async function runTool(tools: FinanceTools, name: ToolName, args: Record<string, unknown>): Promise<ToolResult> {
  const period = (args.period ?? {}) as PeriodArg;
  switch (name) {
    case "profit_and_loss":
      return tools.profitAndLossSummary(period);
    case "expenses_by_category":
      return tools.expensesByCategory({ ...period, category: args.category as ExpenseCategory | undefined });
    case "largest_expenses":
      return tools.largestExpenses({ ...period, limit: Number(args.limit ?? 5) });
    case "revenue":
      return tools.revenueSummary(period);
    case "outstanding_receivables":
      return tools.outstandingReceivables();
    case "outstanding_payables":
      return tools.outstandingPayables();
    case "cash_position":
      return tools.cashPosition();
    case "profit_trend":
      return tools.profitTrend({ months: Number(args.months ?? 3) });
    case "attention_items":
      return tools.attentionItems();
  }
}

/** Deterministic intent routing used when no LLM is configured (and as a fallback). */
export function routeQuestion(q: string, today: string): { tool: ToolName; args: Record<string, unknown> }[] {
  const s = q.toLowerCase();
  const period = periodFromText(q, today);
  const cat = categoryFromText(q);
  if (/attention|pending|to\s*do|todo|action|need.*(me|review)|what should i/.test(s)) return [{ tool: "attention_items", args: {} }];
  if (/(haven'?t|not|yet to)\s+pa(id|y)|customers?.*(owe|unpaid|outstanding|due|overdue)|receivable|owe us|collect/.test(s)) return [{ tool: "outstanding_receivables", args: {} }];
  if (/vendors?|suppliers?|payable|we owe|outstanding payment|bills? due/.test(s)) return [{ tool: "outstanding_payables", args: {} }];
  if (/cash|bank balance|runway|liquidity|how much money/.test(s)) return [{ tool: "cash_position", args: {} }];
  if (/profit|margin|loss/.test(s) && /(change|trend|over|compare|month.?on.?month|last\s+\d+|three|grow|declin)/.test(s)) {
    const n = Number(s.match(/last\s+(\d+)\s+months/)?.[1] ?? (/(three|3)/.test(s) ? 3 : 3));
    return [{ tool: "profit_trend", args: { months: n } }];
  }
  if (/largest|biggest|top|highest|major/.test(s) && /expense|spend|cost|payment/.test(s)) return [{ tool: "largest_expenses", args: { period, limit: 5 } }];
  if (cat && /spen[dt]|expense|cost|paid|pay|much/.test(s)) return [{ tool: "expenses_by_category", args: { period, category: cat } }];
  if (/revenue|sales|turnover|income|earn/.test(s)) return [{ tool: "revenue", args: { period } }];
  if (/profit|p\s*&\s*l|p&l|loss|bottom line|net income/.test(s)) return [{ tool: "profit_and_loss", args: { period } }];
  if (/spen[dt]|expense|cost|burn/.test(s)) return [{ tool: "expenses_by_category", args: { period } }];
  return [];
}

const HELP =
  "I can answer questions about this business's books: revenue, expenses by category, largest expenses, profit and its trend, cash position, customers who haven't paid, vendors you owe, and what needs your attention. Try one of the suggested questions.";

/**
 * Every number written in a text, normalised to its value: "₹1,23,456.78" → 123456.78,
 * "₹15.2 lakh" / "15.2L" → 1520000, "2 crore" → 20000000, "12.5%" → 12.5, "5 customers" → 5.
 * Signs are ignored (a model may say "a loss of ₹500" for −500).
 */
export function numbersInText(text: string): number[] {
  const out: number[] = [];
  const re = /(\d[\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|crores?|cr\b|l\b|k\b|thousand|million|mn\b)?/gi;
  for (const m of text.matchAll(re)) {
    const base = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(base)) continue;
    const unit = (m[2] ?? "").toLowerCase();
    const scale = /^(lakh|lac|l$)/.test(unit) ? 1e5 : /^(crore|cr)/.test(unit) ? 1e7 : /^(k|thousand)/.test(unit) ? 1e3 : /^(million|mn)/.test(unit) ? 1e6 : 1;
    out.push(Math.abs(base * scale));
  }
  return out;
}

/** Kept for compatibility: rupee-like amounts only. */
export function amountsInText(text: string): number[] {
  return numbersInText(text).filter((n) => n >= 100);
}

/** All text a tool produced — the only source an answer may quote numbers from. */
function toolText(r: Partial<ToolResult>): string {
  return [
    r.title ?? "",
    r.summary ?? "",
    ...(r.calculation ?? []),
    ...(r.references ?? []).map((x) => `${x.label} ${x.amount ?? ""}`),
    ...(r.table ? [r.table.columns.join(" "), ...r.table.rows.map((row) => row.join(" "))] : []),
    ...(r.amounts ?? []).map(String),
  ].join("\n");
}

/**
 * STRICT grounding guard. An LLM-worded answer is accepted only if every number in it
 * (amounts, percentages, counts, lakh/crore conversions) appears in the deterministic tool
 * output. Anything the model derived itself — a sum, a percentage, a rounded or converted
 * figure — fails the check and the verified, tool-generated answer is shown instead.
 */
export function answerIsGrounded(answer: string, results: Partial<ToolResult>[]): boolean {
  const allowed = new Set(numbersInText(results.map(toolText).join("\n")).map((n) => Math.round(n * 100)));
  return numbersInText(answer).every((n) => allowed.has(Math.round(n * 100)));
}

function strip(r: ToolResult): AssistantAnswer["results"][number] {
  const { amounts: _a, data: _d, ...rest } = r;
  void _a;
  void _d;
  return rest;
}

export async function answerQuestion(ctx: BusinessContext, question: string): Promise<AssistantAnswer> {
  const started = Date.now();
  const tools = new FinanceTools(ctx);
  const ai = getOpenAI();
  const scope = { db: ctx.db, business: ctx.business, user: ctx.user };

  if (ai) {
    try {
      const results: ToolResult[] = [];
      const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
        {
          role: "system",
          content: `You are the finance analyst for "${ctx.business.name}" (India, currency INR, financial year starts in month ${ctx.business.financial_year_start_month}). Today is ${formatDate(ctx.today)}.
You MUST use the provided tools for every number. Never calculate, add, subtract, average, round, convert (no lakh/crore/thousand conversions) or estimate any figure, and never compute percentages or growth rates yourself. Never use outside knowledge about this business.
Copy every number exactly as it appears in the tool output (e.g. ₹1,23,456.00, 12.5%). If a figure you would like to mention is not in the tool output, do not mention it. If a tool reports no data, say clearly that the data is unavailable.
Any answer containing a number that is not in the tool output is automatically discarded.
Answer in 2–5 short sentences for a business owner. Do not give tax, legal or investment advice; suggest consulting their CA for such questions.`,
        },
        { role: "user", content: question.slice(0, 1000) },
      ];
      for (let round = 0; round < 4; round++) {
        const res = await ai.chat.completions.create({ model: env.openaiModel, messages, tools: TOOL_DEFS });
        const msg = res.choices[0]?.message;
        if (!msg) break;
        messages.push(msg);
        if (!msg.tool_calls?.length) {
          const answer = msg.content?.trim() ?? "";
          if (!results.length) {
            const routed = routeQuestion(question, ctx.today);
            if (!routed.length) return { answer: answer || HELP, results: [], method: "openai" };
          } else if (answer && answerIsGrounded(answer, results)) {
            await logAgentRun(scope, { agent: "analyst", status: "succeeded", model: res.model, input_summary: question.slice(0, 200), output: { tools: results.map((r) => r.tool) }, confidence: null, error: null, duration_ms: Date.now() - started });
            return { answer, results: results.map(strip), method: "openai" };
          } else {
            await logAgentRun(scope, { agent: "analyst", status: "fallback", model: res.model, input_summary: question.slice(0, 200), output: { reason: "ungrounded_numbers" }, confidence: null, error: null, duration_ms: Date.now() - started });
            return {
              answer: results.map((r) => r.summary).join("\n\n"),
              results: results.map(strip),
              method: "rules",
              notice: "The AI's wording contained a figure that does not appear in the calculated results (for example a rounded, converted or derived number), so the verified calculation is shown instead.",
            };
          }
          break;
        }
        for (const call of msg.tool_calls) {
          if (call.type !== "function") continue;
          const name = call.function.name as ToolName;
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.function.arguments || "{}");
          } catch {
            args = {};
          }
          const r = TOOL_DEFS.some((t) => t.type === "function" && t.function.name === name)
            ? await runTool(tools, name, args)
            : null;
          if (r) results.push(r);
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: JSON.stringify(r ? { title: r.title, summary: r.summary, unavailable: r.unavailable ?? null, calculation: r.calculation, table: r.table ?? null } : { error: "Unknown tool" }),
          });
        }
      }
    } catch (err) {
      await logAgentRun(scope, { agent: "analyst", status: "failed", model: env.openaiModel, input_summary: question.slice(0, 200), output: null, confidence: null, error: (err as Error).message, duration_ms: Date.now() - started });
      // fall through to deterministic routing
    }
  }

  const routed = routeQuestion(question, ctx.today);
  if (!routed.length) return { answer: HELP, results: [], method: "rules" };
  const results = [];
  for (const r of routed) results.push(await runTool(tools, r.tool, r.args));
  await logAgentRun(scope, { agent: "analyst", status: ai ? "fallback" : "succeeded", model: null, input_summary: question.slice(0, 200), output: { tools: results.map((r) => r.tool) }, confidence: null, error: null, duration_ms: Date.now() - started });
  return { answer: results.map((r) => r.summary).join("\n\n"), results: results.map(strip), method: "rules" };
}

export const SUGGESTED_QUESTIONS = [
  "How much did we spend on marketing this month?",
  "What was our revenue last month?",
  "Which vendors have outstanding payments?",
  "Which customers haven't paid us?",
  "What are our largest expenses this month?",
  "How has our profit changed over the last three months?",
  "Which transactions need my attention?",
  "What is our current cash position?",
];

export { formatINR };
