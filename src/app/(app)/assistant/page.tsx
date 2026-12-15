import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader, PageSkeleton } from "@/components/app/primitives";
import { requirePageContext } from "@/lib/auth/context";
import { isOpenAIConfigured } from "@/lib/env";
import { SUGGESTED_QUESTIONS } from "@/lib/agents/analyst-agent";
import { AssistantChat } from "./assistant-chat";

export const metadata: Metadata = { title: "Ask FinanceOS" };

export default function AssistantPage() {
  return (
    <Suspense fallback={<PageSkeleton rows={1} />}>
      <Assistant />
    </Suspense>
  );
}

async function Assistant() {
  const ctx = await requirePageContext();
  return (
    <>
      <PageHeader
        title="Ask FinanceOS"
        description={`Ask about ${ctx.business.name}'s books. Every number is calculated from your posted entries by deterministic functions — the AI never invents figures.`}
      />
      <AssistantChat suggestions={SUGGESTED_QUESTIONS} businessName={ctx.business.name} aiEnabled={isOpenAIConfigured()} />
    </>
  );
}
