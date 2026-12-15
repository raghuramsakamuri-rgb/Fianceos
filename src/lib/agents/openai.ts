import "server-only";
import OpenAI from "openai";
import type { ZodType } from "zod";
import { env, isOpenAIConfigured } from "@/lib/env";

let client: OpenAI | null = null;

export function getOpenAI(): OpenAI | null {
  if (!isOpenAIConfigured()) return null;
  if (!client) client = new OpenAI({ apiKey: env.openaiApiKey, timeout: 60_000, maxRetries: 1 });
  return client;
}

export class AgentOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentOutputError";
  }
}

type ContentPart = OpenAI.Chat.Completions.ChatCompletionContentPart;

/**
 * Call the model with Structured Outputs (strict JSON schema), then validate the result
 * again with Zod. Output that fails validation is rejected — never "repaired" by guessing.
 */
export async function structuredCompletion<T>(args: {
  model?: string;
  system: string;
  user: string | ContentPart[];
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  zod: ZodType<T>;
}): Promise<{ data: T; model: string }> {
  const ai = getOpenAI();
  if (!ai) throw new AgentOutputError("OpenAI is not configured.");
  const model = args.model ?? env.openaiModel;
  const res = await ai.chat.completions.create({
    model,
    messages: [
      { role: "system", content: args.system },
      { role: "user", content: args.user },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: args.schemaName, schema: args.jsonSchema, strict: true },
    },
  });
  const choice = res.choices[0];
  if (choice?.message?.refusal) throw new AgentOutputError(`Model refused: ${choice.message.refusal}`);
  const raw = choice?.message?.content;
  if (!raw) throw new AgentOutputError("Empty model response.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AgentOutputError("Model returned invalid JSON.");
  }
  const result = args.zod.safeParse(parsed);
  if (!result.success) throw new AgentOutputError(`Model output failed validation: ${result.error.issues[0]?.message}`);
  return { data: result.data, model: res.model ?? model };
}
