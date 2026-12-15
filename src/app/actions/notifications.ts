"use server";

import { refresh } from "next/cache";
import { getSessionUser, getUserStore } from "@/lib/auth/session";

export async function markNotificationsRead(ids?: string[]) {
  const user = await getSessionUser();
  if (!user) return { ok: false as const, error: "Not signed in" };
  const db = await getUserStore();
  const now = new Date().toISOString();
  if (ids?.length) {
    await db.update("notifications", [["user_id", "eq", user.id], ["id", "in", ids]], { read_at: now });
  } else {
    await db.update("notifications", [["user_id", "eq", user.id], ["read_at", "is", null]], { read_at: now });
  }
  refresh();
  return { ok: true as const };
}
