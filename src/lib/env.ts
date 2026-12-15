/**
 * Central place for configuration. Integrations switch on automatically when their
 * environment variables are present; otherwise FinanceOS runs a clearly-labelled
 * local/mock implementation. Nothing here is ever sent to the browser except the
 * NEXT_PUBLIC_* values and the boolean integration flags.
 */
export const env = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",
  storageBucket: process.env.SUPABASE_STORAGE_BUCKET ?? "documents",
  openaiApiKey: process.env.OPENAI_API_KEY ?? "",
  openaiModel: process.env.OPENAI_MODEL ?? "gpt-5-mini",
  openaiVisionModel: process.env.OPENAI_VISION_MODEL ?? process.env.OPENAI_MODEL ?? "gpt-5-mini",
  sessionSecret: process.env.SESSION_SECRET ?? "",
  appUrl: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
  demoEmail: process.env.DEMO_USER_EMAIL ?? "demo@financeos.local",
  demoPassword: process.env.DEMO_USER_PASSWORD ?? "",
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB ?? 10),
};

export function isSupabaseConfigured() {
  return Boolean(env.supabaseUrl && env.supabaseAnonKey);
}

export function isOpenAIConfigured() {
  return Boolean(env.openaiApiKey);
}

export type AppMode = "supabase" | "local";
export function appMode(): AppMode {
  return isSupabaseConfigured() ? "supabase" : "local";
}
