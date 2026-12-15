import "server-only";
import { z } from "zod";
import type { AccountRow } from "@/lib/db/schema";
import { isOpenAIConfigured } from "@/lib/env";
import { CATEGORY_DEFAULT_CODE } from "@/lib/accounting/chart-of-accounts";
import { structuredCompletion } from "./openai";

/**
 * ACCOUNTING AGENT
 * Input:  a description of a transaction (counterparty, narration, line items, direction)
 *         and the business's chart of accounts.
 * Output: ONE suggested account (always one that exists in this business's chart), a
 *         confidence score and a rationale.
 * Never:  posts anything. The suggestion pre-fills a draft that a human approves; the
 *         debit/credit structure itself comes from deterministic posting rules.
 */
export interface CategorisationInput {
  direction: "purchase" | "sales" | "money_out" | "money_in";
  counterparty: string | null;
  text: string;
  vendorDefaultAccountId?: string | null;
  /** Account used most often for this counterparty in posted history. */
  historyAccountId?: string | null;
}

export interface CategorisationResult {
  accountId: string;
  confidence: number;
  rationale: string;
  method: "vendor_default" | "history" | "rule" | "openai" | "fallback";
}

const RULES: { re: RegExp; code: string; label: string }[] = [
  { re: /google\s*ads|adwords|facebook|meta\s*(ads|platforms)|instagram|linkedin\s*ads|marketing|advertis|promotion|influencer|seo|campaign/i, code: CATEGORY_DEFAULT_CODE.marketing, label: "marketing/advertising keywords" },
  { re: /salary|salaries|payroll|wages|stipend|bonus/i, code: CATEGORY_DEFAULT_CODE.salaries, label: "payroll keywords" },
  { re: /\brent\b|lease|rental|co-?working|wework|awfis/i, code: CATEGORY_DEFAULT_CODE.rent, label: "rent/lease keywords" },
  { re: /aws|amazon web services|azure|google cloud|gcp|zoho|slack|notion|github|atlassian|jira|microsoft|office\s*365|adobe|figma|saas|subscription|software|hosting|domain|godaddy|shopify|razorpay\s*subscription|tally/i, code: CATEGORY_DEFAULT_CODE.software, label: "software/subscription keywords" },
  { re: /uber|ola\b|rapido|indigo|air\s*india|vistara|makemytrip|goibibo|irctc|flight|hotel|travel|cab|taxi|airbnb|oyo/i, code: CATEGORY_DEFAULT_CODE.travel, label: "travel keywords" },
  { re: /stationery|printing|courier|office\s*supplies|housekeeping|pantry|electricity|bescom|internet|broadband|airtel|jio|vodafone|bsnl|water|maintenance/i, code: CATEGORY_DEFAULT_CODE.office, label: "office/utility keywords" },
  { re: /gst\s*payment|tds\s*payment|income\s*tax|advance\s*tax|professional\s*tax|challan|stamp\s*duty|\bcbdt\b|\bcbic\b/i, code: CATEGORY_DEFAULT_CODE.taxes, label: "tax payment keywords" },
  { re: /bank\s*charges|sms\s*charges|neft\s*charges|imps\s*charges|annual\s*fee|service\s*charge|min(imum)?\s*bal/i, code: "6800", label: "bank charge keywords" },
  { re: /audit\s*fee|legal|consult|professional\s*fee|chartered\s*accountant|\bca\s*fee|retainer/i, code: "6700", label: "professional fee keywords" },
  { re: /raw\s*material|inventory|stock\s*purchase|packaging|purchase\s*of\s*goods|wholesale|freight\s*inward|merchandise/i, code: CATEGORY_DEFAULT_CODE.cogs, label: "cost-of-goods keywords" },
  { re: /laptop|computer|macbook|server|printer|furniture|equipment/i, code: "1610", label: "capital equipment keywords" },
  { re: /interest\s*(credit|received|earned)|int\.?\s*cr|fd\s*interest/i, code: "4900", label: "interest income keywords" },
];

const aiSchema = z.object({
  account_code: z.string(),
  confidence: z.number().min(0).max(1),
  rationale: z.string(),
});

function eligible(accounts: AccountRow[], direction: CategorisationInput["direction"]) {
  const active = accounts.filter((a) => a.is_active);
  if (direction === "sales" || direction === "money_in") return active.filter((a) => a.type === "revenue" || a.type === "liability" || a.type === "equity");
  return active.filter((a) => a.type === "expense" || a.subtype === "fixed_asset" || a.subtype === "current_asset" || a.subtype === "inventory");
}

export async function suggestAccount(input: CategorisationInput, accounts: AccountRow[], opts: { allowAi?: boolean } = {}): Promise<CategorisationResult> {
  const pool = eligible(accounts, input.direction);
  const byId = new Map(pool.map((a) => [a.id, a]));
  const byCode = new Map(pool.map((a) => [a.code, a]));

  if (input.vendorDefaultAccountId && byId.has(input.vendorDefaultAccountId)) {
    const a = byId.get(input.vendorDefaultAccountId)!;
    return { accountId: a.id, confidence: 0.95, rationale: `Default account set for ${input.counterparty ?? "this party"}: ${a.name}.`, method: "vendor_default" };
  }
  if (input.historyAccountId && byId.has(input.historyAccountId)) {
    const a = byId.get(input.historyAccountId)!;
    return { accountId: a.id, confidence: 0.9, rationale: `Previous transactions with ${input.counterparty ?? "this party"} were booked to ${a.name}.`, method: "history" };
  }
  const haystack = `${input.counterparty ?? ""} ${input.text}`;
  if (input.direction === "purchase" || input.direction === "money_out" || input.direction === "money_in") {
    for (const r of RULES) {
      const a = byCode.get(r.code);
      if (a && r.re.test(haystack)) {
        return { accountId: a.id, confidence: 0.8, rationale: `Matched ${r.label} → ${a.name}.`, method: "rule" };
      }
    }
  }
  if (input.direction === "sales") {
    const service = /service|consult|subscription|fee|support|retainer|implementation/i.test(haystack);
    const a = byCode.get(service ? "4100" : "4000");
    if (a) return { accountId: a.id, confidence: 0.75, rationale: `Sales invoice → ${a.name}${service ? " (service keywords)" : ""}.`, method: "rule" };
  }

  if ((opts.allowAi ?? true) && isOpenAIConfigured() && pool.length) {
    try {
      const list = pool.map((a) => `${a.code} | ${a.name} | ${a.type}${a.category ? ` | ${a.category}` : ""}`).join("\n");
      const { data } = await structuredCompletion({
        system:
          "You categorise Indian SME transactions into the user's chart of accounts. Choose exactly one account_code from the list provided. If unsure, choose the general 'Other Expenses' account and use a low confidence. Do not invent codes.",
        user: `Transaction direction: ${input.direction}\nCounterparty: ${input.counterparty ?? "unknown"}\nDetails: ${input.text.slice(0, 2000)}\n\nChart of accounts (code | name | type | category):\n${list}`,
        schemaName: "account_suggestion",
        jsonSchema: {
          type: "object",
          additionalProperties: false,
          required: ["account_code", "confidence", "rationale"],
          properties: {
            account_code: { type: "string", enum: pool.map((a) => a.code) },
            confidence: { type: "number" },
            rationale: { type: "string" },
          },
        },
        zod: aiSchema,
      });
      const a = byCode.get(data.account_code);
      if (a) {
        // Cap AI confidence: an AI-only categorisation always gets a human look.
        return { accountId: a.id, confidence: Math.min(data.confidence, 0.75), rationale: `AI: ${data.rationale}`, method: "openai" };
      }
    } catch (err) {
      console.error("[accounting-agent] AI categorisation failed", err);
    }
  }

  const fallbackCode = input.direction === "sales" || input.direction === "money_in" ? "4900" : "6900";
  const fb = byCode.get(fallbackCode) ?? pool[0];
  return { accountId: fb.id, confidence: 0.3, rationale: "No rule matched — defaulted to a general account. Please choose the right category.", method: "fallback" };
}
