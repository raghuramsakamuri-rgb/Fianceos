import "server-only";
import { ZodError } from "zod";
import { PermissionError } from "@/lib/auth/context";
import { AccountingError } from "@/lib/services/accounting";
import { CaError, DocumentError, ServiceError } from "@/lib/errors";
import { DbError } from "@/lib/db/store";
import { RateLimitError } from "@/lib/rate-limit";
import { PeriodLockedError } from "@/lib/services/period-lock";

export type ActionResult<T = undefined> =
  | { ok: true; message?: string; data?: T }
  | { ok: false; error: string; details?: string[] };

/**
 * Run a server action body and convert known errors into user-facing messages.
 * Unknown errors are logged server-side and reported generically (no internals leak).
 */
export async function runAction<T>(fn: () => Promise<{ message?: string; data?: T } | void>): Promise<ActionResult<T>> {
  try {
    const r = (await fn()) ?? {};
    return { ok: true, ...r };
  } catch (err) {
    if (err && typeof err === "object" && "digest" in err && String((err as { digest: unknown }).digest).startsWith("NEXT_REDIRECT")) {
      throw err;
    }
    if (err instanceof ZodError) {
      return { ok: false, error: "Please check the form.", details: err.issues.map((i) => `${i.path.join(".") || "value"}: ${i.message}`) };
    }
    if (err instanceof AccountingError) return { ok: false, error: err.message, details: err.details };
    if (err instanceof PermissionError || err instanceof DocumentError || err instanceof CaError || err instanceof RateLimitError || err instanceof ServiceError || err instanceof PeriodLockedError) {
      return { ok: false, error: err.message };
    }
    if (err instanceof DbError) {
      console.error("[action] database error", err);
      if (err.code === "23505") return { ok: false, error: "That record already exists." };
      if (err.code === "42501") return { ok: false, error: "The database refused this change (permission denied)." };
      // Messages raised by our own integrity triggers are safe and useful to show.
      if (/balanced|immutable|cannot be|requires approval|does not belong|is closed/i.test(err.message)) return { ok: false, error: err.message };
      return { ok: false, error: "A database error occurred. Please try again." };
    }
    console.error("[action] unexpected error", err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

export function formString(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === "string" ? v.trim() : "";
}

export function formOptional(fd: FormData, key: string): string | null {
  const v = formString(fd, key);
  return v === "" ? null : v;
}
