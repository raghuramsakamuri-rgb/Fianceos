/**
 * The document to review after `currentId`, from the pending queue in display order.
 * Takes the one after the current document and wraps to the start, so finishing the
 * last document in the list still leads to any earlier one that is waiting.
 */
export function nextInQueue(pendingIds: string[], currentId: string): string | null {
  const others = pendingIds.filter((id) => id !== currentId);
  if (others.length === 0) return null;
  const idx = pendingIds.indexOf(currentId);
  if (idx < 0) return others[0];
  // `others` has the current id removed, so the item after it now sits at `idx`.
  return others[idx % others.length];
}
