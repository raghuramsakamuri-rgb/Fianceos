import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { io } from "next/cache";
import { appMode } from "@/lib/env";
import { getLocalStore } from "@/lib/db/local-store";
import { SupabaseStore } from "@/lib/db/supabase-store";
import type { Store } from "@/lib/db/store";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { LOCAL_SESSION_COOKIE, verifyLocalSession } from "./local-session";

export interface SessionUser {
  id: string;
  email: string;
  full_name: string | null;
}

/** The signed-in user for this request (memoised per request), or null. */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  if (appMode() === "supabase") {
    const client = await createSupabaseServerClient();
    // Verified locally (asymmetric signing key) instead of a call to Supabase Auth.
    const { data, error } = await client.auth.getClaims();
    const claims = data?.claims;
    if (error || !claims?.sub) return null;
    const profile = await new SupabaseStore(client).getById("users", claims.sub);
    const meta = (claims.user_metadata ?? {}) as { full_name?: string };
    return {
      id: claims.sub,
      email: (claims.email as string | undefined) ?? profile?.email ?? "",
      full_name: profile?.full_name ?? meta.full_name ?? null,
    };
  }
  const token = (await cookies()).get(LOCAL_SESSION_COOKIE)?.value;
  // jwtVerify checks the token's expiry against the clock; keep that out of the prerender
  // (see createSupabaseServerClient).
  await io();
  const userId = await verifyLocalSession(token);
  if (!userId) return null;
  const user = await getLocalStore().getById("users", userId);
  return user ? { id: user.id, email: user.email, full_name: user.full_name } : null;
});

/**
 * Store for tenant data, scoped to the current user. In Supabase mode this uses the
 * user's JWT, so RLS applies to every query on top of the service-layer checks.
 */
export const getUserStore = cache(async (): Promise<Store> => {
  if (appMode() === "supabase") return new SupabaseStore(await createSupabaseServerClient());
  return getLocalStore();
});

/**
 * Privileged store (service role in Supabase mode). Only for deliberate cross-tenant
 * operations, always preceded by an explicit authorization check in the caller.
 */
export function getAdminStore(): Store {
  if (appMode() === "supabase") return new SupabaseStore(createSupabaseAdminClient());
  return getLocalStore();
}
