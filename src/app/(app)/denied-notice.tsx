"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

const PAGES: Record<string, string> = {
  "tax-rules": "Tax rules are maintained by FinanceOS administrators and partner CAs.",
  clients: "The client list is for the FinanceOS team.",
  "new-client": "Only FinanceOS administrators can add clients.",
  operations: "Service Operations is for the FinanceOS team.",
  "ca-portal": "The CA portal is for CA firms. FinanceOS staff work from Service Operations.",
  edit: "Your role in this business is view-only for that. Ask the business owner for edit access.",
  upload: "Your role in this business can't upload documents.",
  approve: "Your role in this business can't approve entries.",
  manage: "Only the business owner or an admin can do that.",
};

/** Explains a permission redirect (…?denied=page) instead of silently changing the page. */
export function DeniedNotice() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const denied = params.get("denied");
  React.useEffect(() => {
    if (!denied) return;
    toast.info("You don't have access to that page", { id: `denied-${denied}`, description: PAGES[denied] ?? "Your role doesn't include it, so we brought you here instead." });
    const rest = new URLSearchParams(params);
    rest.delete("denied");
    router.replace(rest.size ? `${pathname}?${rest}` : pathname, { scroll: false });
  }, [denied, params, pathname, router]);
  return null;
}
