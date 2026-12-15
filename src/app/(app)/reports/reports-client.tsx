"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { NativeSelect } from "@/components/ui/native-select";

export function CompareSelect({ value }: { value: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (
    <NativeSelect
      aria-label="Compare with"
      className="w-64"
      value={value}
      onChange={(e) => {
        const sp = new URLSearchParams(params.toString());
        sp.set("compare", e.target.value);
        router.replace(`${pathname}?${sp.toString()}`);
      }}
    >
      <option value="previous">Compare: previous period</option>
      <option value="last_year">Compare: same period last year</option>
      <option value="none">No comparison</option>
    </NativeSelect>
  );
}
