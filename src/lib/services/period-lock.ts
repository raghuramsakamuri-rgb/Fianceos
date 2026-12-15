import "server-only";
import type { Store } from "@/lib/db/store";
import { monthLabel } from "@/lib/dates";

export class PeriodLockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PeriodLockedError";
  }
}

/**
 * Throw if `date` falls inside a closed month. Called by the posting service before any entry
 * is posted; the local store and a Postgres trigger enforce the same rule underneath.
 */
export async function assertPeriodOpen(db: Store, businessId: string, date: string) {
  const close = await db.findOne("monthly_closes", [["business_id", "eq", businessId], ["period", "eq", date.slice(0, 7)]]);
  if (close?.status === "closed") {
    throw new PeriodLockedError(`${monthLabel(close.period, true)} is closed. Post the correction in an open month, or ask a FinanceOS admin to reopen the month.`);
  }
}
