import "server-only";
import type { AgentRunRow } from "@/lib/db/schema";
import type { Store } from "@/lib/db/store";
import { getAdminStore } from "@/lib/auth/session";

export interface AuditInput {
  action: string;
  entityType: string;
  entityId?: string | null;
  summary: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  actorType?: "user" | "agent" | "system";
}

interface AuditScope {
  db: Store;
  business: { id: string };
  user: { id: string };
}

/**
 * Append-only audit trail. In Supabase the audit_logs table has no UPDATE/DELETE
 * policies, so entries cannot be altered after the fact. Failures to audit are raised:
 * a critical operation that cannot be audited should not silently succeed.
 */
export async function audit(scope: AuditScope, input: AuditInput) {
  await scope.db.insert("audit_logs", {
    business_id: scope.business.id,
    actor_id: input.actorType === "system" ? null : scope.user.id,
    actor_type: input.actorType ?? "user",
    action: input.action,
    entity_type: input.entityType,
    entity_id: input.entityId ?? null,
    summary: input.summary,
    before: input.before ?? null,
    after: input.after ?? null,
    metadata: input.metadata ?? null,
  });
}

export async function logAgentRun(
  scope: AuditScope,
  run: Omit<AgentRunRow, "id" | "created_at" | "business_id" | "created_by">,
) {
  try {
    await scope.db.insert("agent_runs", { ...run, business_id: scope.business.id, created_by: scope.user.id });
  } catch (err) {
    // Agent telemetry must never break the user's operation.
    console.error("[agent_runs] failed to log run", err);
  }
}

export interface NotifyInput {
  businessId: string | null;
  type: string;
  title: string;
  body?: string | null;
  link?: string | null;
  dedupeKey?: string | null;
}

/**
 * Notifications are written with the privileged store because they target *other*
 * users (e.g. tell a business owner that a CA requested access). Callers must have
 * already authorized the triggering action.
 */
export async function notifyUsers(userIds: string[], n: NotifyInput) {
  const db = getAdminStore();
  const unique = [...new Set(userIds)];
  for (const userId of unique) {
    const dedupe = n.dedupeKey ? `${n.dedupeKey}:${userId}` : null;
    if (dedupe && (await db.findOne("notifications", [["dedupe_key", "eq", dedupe]]))) continue;
    try {
      await db.insert("notifications", {
        user_id: userId,
        business_id: n.businessId,
        type: n.type,
        title: n.title,
        body: n.body ?? null,
        link: n.link ?? null,
        dedupe_key: dedupe,
        read_at: null,
      });
    } catch (err) {
      console.error("[notifications] insert failed", err);
    }
  }
}

/** Notify every active member of a business that holds one of the given roles. */
export async function notifyBusinessMembers(
  businessId: string,
  n: Omit<NotifyInput, "businessId">,
  roles: string[] = ["owner", "admin", "accountant"],
) {
  const db = getAdminStore();
  const members = await db.list("business_members", {
    where: [
      ["business_id", "eq", businessId],
      ["status", "eq", "active"],
    ],
  });
  const ids = members.filter((m) => m.user_id && roles.includes(m.role)).map((m) => m.user_id!) ;
  await notifyUsers(ids, { ...n, businessId });
}
