"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { DOC_TYPE_LABELS } from "@/lib/labels";

export function DocumentFilters({ status, type, q }: { status: string; type: string; q: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const set = (k: string, v: string) => {
    const sp = new URLSearchParams(params.toString());
    if (v) sp.set(k, v);
    else sp.delete(k);
    router.replace(`${pathname}?${sp.toString()}`);
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Input
        placeholder="Search file name"
        defaultValue={q}
        className="h-8 w-full sm:w-40"
        onKeyDown={(e) => {
          if (e.key === "Enter") set("q", (e.target as HTMLInputElement).value);
        }}
      />
      <NativeSelect aria-label="Status" value={status} onChange={(e) => set("status", e.target.value)} className="min-w-0 flex-1 sm:w-36 sm:flex-none">
        <option value="">All statuses</option>
        <option value="needs_review">Needs review</option>
        <option value="approved">Approved</option>
        <option value="rejected">Rejected</option>
        <option value="failed">Failed</option>
        <option value="processing">Processing</option>
      </NativeSelect>
      <NativeSelect aria-label="Type" value={type} onChange={(e) => set("type", e.target.value)} className="min-w-0 flex-1 sm:w-40 sm:flex-none">
        <option value="">All types</option>
        {Object.entries(DOC_TYPE_LABELS).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
