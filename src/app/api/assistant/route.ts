import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getBusinessContext } from "@/lib/auth/context";
import { answerQuestion } from "@/lib/agents/analyst-agent";
import { rateLimit } from "@/lib/rate-limit";

const body = z.object({ question: z.string().trim().min(2).max(1000) });

/** Finance Analyst Agent endpoint — scoped to the caller's active business only. */
export async function POST(req: NextRequest) {
  const ctx = await getBusinessContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const rl = rateLimit(`assistant:${ctx.user.id}`, 30, 10 * 60_000);
  if (!rl.ok) return NextResponse.json({ error: `Too many questions. Try again in ${rl.retryAfterSec}s.` }, { status: 429 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Ask a question between 2 and 1000 characters." }, { status: 400 });
  try {
    const answer = await answerQuestion(ctx, parsed.data.question);
    return NextResponse.json(answer);
  } catch (err) {
    console.error("[assistant]", err);
    return NextResponse.json({ error: "The assistant could not answer right now." }, { status: 500 });
  }
}
