"use client";

import { RotateCcw } from "lucide-react";
import { ActionButton } from "@/components/app/client-helpers";
import { resetDemoAction } from "@/app/actions/business";

export function ResetDemoButton() {
  return (
    <ActionButton
      action={resetDemoAction}
      variant="ghost"
      size="xs"
      className="ml-auto shrink-0 text-[#8a5a12] hover:bg-warning/15"
      confirm="Reset the demo workspace? All changes you made to the demo data will be discarded and fresh synthetic data generated."
      successMessage="Demo data reset"
    >
      <RotateCcw /> Reset<span className="hidden sm:inline"> demo data</span>
    </ActionButton>
  );
}
