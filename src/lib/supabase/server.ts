import "server-only";
import { cookies } from "next/headers";
import { io } from "next/cache";
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

/**
 * User-scoped Supabase client. It carries the signed-in user's JWT, so Postgres Row
 * Level Security applies to every query made with it.
 */
export async function createSupabaseServerClient(): Promise<SupabaseClient> {
  const cookieStore = await cookies();
  // Supabase reads Date.now() as soon as the client loads the session (to check token
  // expiry). With partialPrefetching, cookies() resolves during the runtime prefetch
  // prerender, so that read raised "unstable value Date.now() while prerendering" on
  // every page. io() ends the prerender here; everything after it runs per request.
  await io();
  return createServerClient(env.supabaseUrl, env.supabaseAnonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(toSet) {
        try {
          for (const { name, value, options } of toSet) cookieStore.set(name, value, options);
        } catch {
          // Called from a Server Component: cookies are read-only there. The proxy
          // refreshes the session cookie on the next request, so this is safe to ignore.
        }
      },
    },
  });
}

let admin: SupabaseClient | null = null;

/**
 * Service-role client. BYPASSES RLS — only used server-side for operations that must
 * cross tenant boundaries by design (accepting invitations, CA access requests by email,
 * seeding demo data) and always after an explicit authorization check in code.
 */
export function createSupabaseAdminClient(): SupabaseClient {
  if (!env.supabaseServiceRoleKey) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY is required for this operation.");
  }
  if (!admin) {
    admin = createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return admin;
}
