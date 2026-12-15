"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireContextFor } from "@/lib/auth/context";
import { runAction, formOptional, formString, type ActionResult } from "@/lib/actions";
import { addReviewComment, decideReview } from "@/lib/services/reviews";

const uuid = z.string().uuid();

export async function decideReviewAction(businessId: string, reviewId: string, decision: "approved" | "rejected" | "changes_requested", comment: string): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireContextFor(uuid.parse(businessId), "approve");
    const d = z.enum(["approved", "rejected", "changes_requested"]).parse(decision);
    await decideReview(ctx, uuid.parse(reviewId), d, comment.slice(0, 4000));
    refresh();
    return { message: d === "approved" ? "Approved — recorded with your name and time" : d === "rejected" ? "Rejected" : "Changes requested" };
  });
}

export async function commentReviewAction(businessId: string, reviewId: string, fd: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const ctx = await requireContextFor(uuid.parse(businessId), "view");
    await addReviewComment(ctx, uuid.parse(reviewId), formString(fd, "body"), formOptional(fd, "anchor"));
    refresh();
    return { message: "Comment added" };
  });
}
