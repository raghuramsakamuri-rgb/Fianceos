"use client";

import * as React from "react";
import { ActionForm, SubmitButton, showResult, useConfirm } from "@/components/app/client-helpers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { commentReviewAction, decideReviewAction } from "@/app/actions/reviews";

export function CommentForm({ businessId, reviewId }: { businessId: string; reviewId: string }) {
  return (
    <ActionForm action={(fd) => commentReviewAction(businessId, reviewId, fd)} resetOnSuccess className="space-y-2">
      <div className="flex gap-2">
        <Input name="anchor" placeholder="About (e.g. Step 4, Instalment 3) — optional" className="h-8 max-w-64 text-xs" aria-label="Comment anchor" />
      </div>
      <Textarea name="body" rows={3} placeholder="Add a review comment" required aria-label="Comment" />
      <div className="flex justify-end">
        <SubmitButton size="sm" variant="outline">
          Comment
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function DecisionPanel({ businessId, reviewId, canApprove }: { businessId: string; reviewId: string; canApprove: boolean }) {
  const [comment, setComment] = React.useState("");
  const [pending, start] = React.useTransition();
  const [ask, confirmDialog] = useConfirm();
  const decide = async (d: "approved" | "rejected" | "changes_requested") => {
    if (d === "approved" && !(await ask("Approve this review? Your name, firm and the time are recorded against it."))) return;
    start(async () => showResult(await decideReviewAction(businessId, reviewId, d, comment)));
  };
  return (
    <div className="space-y-2">
      {confirmDialog}
      <Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={3} placeholder="Decision comment (required to reject or request changes)" aria-label="Decision comment" />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={pending || !canApprove} title={canApprove ? undefined : "There are no computed figures to approve"} onClick={() => decide("approved")}>
          Approve
        </Button>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => decide("changes_requested")}>
          Request changes
        </Button>
        <Button size="sm" variant="outline" className="text-danger" disabled={pending} onClick={() => decide("rejected")}>
          Reject
        </Button>
      </div>
    </div>
  );
}
