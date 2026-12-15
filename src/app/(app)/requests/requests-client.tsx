"use client";

import * as React from "react";
import { ActionButton, ActionForm, SubmitButton } from "@/components/app/client-helpers";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { postMessageAction, resolveRequestAction, respondRequestAction } from "@/app/actions/service";

export function RespondForm({ requestId, documents }: { requestId: string; documents: { id: string; name: string }[] }) {
  const [open, setOpen] = React.useState(false);
  if (!open)
    return (
      <Button size="sm" onClick={() => setOpen(true)}>
        Respond
      </Button>
    );
  return (
    <ActionForm action={(fd) => respondRequestAction(requestId, fd)} onSuccess={() => setOpen(false)} className="mt-2 w-full space-y-2 rounded-lg border bg-secondary/30 p-3">
      <Textarea name="text" rows={3} placeholder="Your answer, or a note about the attached document" aria-label="Response" />
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect name="document_id" defaultValue="" className="min-w-56 flex-1" aria-label="Attach an uploaded document">
          <option value="">No document attached</option>
          {documents.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </NativeSelect>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <SubmitButton size="sm">Send response</SubmitButton>
      </div>
      <p className="text-[11px] text-muted-foreground">Upload new files on the Documents page first, then attach them here.</p>
    </ActionForm>
  );
}

export function ResolveButtons({ requestId, status }: { requestId: string; status: string }) {
  if (status === "fulfilled" || status === "cancelled")
    return (
      <ActionButton variant="ghost" action={() => resolveRequestAction(requestId, "reopen")}>
        Re-open
      </ActionButton>
    );
  return (
    <span className="flex gap-1.5">
      {status === "responded" ? (
        <ActionButton variant="default" action={() => resolveRequestAction(requestId, "fulfilled")}>
          Mark resolved
        </ActionButton>
      ) : null}
      {status === "responded" ? (
        <ActionButton action={() => resolveRequestAction(requestId, "reopen")} title="Ask the client again">
          Not enough
        </ActionButton>
      ) : null}
      <ActionButton variant="ghost" confirm="Cancel this request?" action={() => resolveRequestAction(requestId, "cancelled")}>
        Cancel
      </ActionButton>
    </span>
  );
}

export function MessageComposer() {
  return (
    <ActionForm action={postMessageAction} resetOnSuccess className="flex items-end gap-2 border-t p-3">
      <Textarea name="body" rows={2} placeholder="Write a message…" className="min-h-0 flex-1" aria-label="Message" required />
      <SubmitButton size="sm">Send</SubmitButton>
    </ActionForm>
  );
}
