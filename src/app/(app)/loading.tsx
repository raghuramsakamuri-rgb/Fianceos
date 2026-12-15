import { PageSkeleton } from "@/components/app/primitives";

/**
 * Shown the moment a menu item is clicked, while the next page renders on the server.
 * Without it the old page stayed on screen with no feedback until the new one was ready.
 */
export default function Loading() {
  return <PageSkeleton />;
}
