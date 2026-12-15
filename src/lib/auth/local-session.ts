import "server-only";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { env } from "@/lib/env";

export const LOCAL_SESSION_COOKIE = "fos_session";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

let cachedSecret: Uint8Array | null = null;

/**
 * Secret for signing local-mode session cookies. Uses SESSION_SECRET when set; otherwise
 * a random secret generated once and kept in the local data directory (never hardcoded).
 */
function secret(): Uint8Array {
  if (cachedSecret) return cachedSecret;
  if (env.sessionSecret && env.sessionSecret.length >= 32) {
    cachedSecret = new TextEncoder().encode(env.sessionSecret);
    return cachedSecret;
  }
  const dir = process.env.LOCAL_DATA_DIR ?? (process.env.VERCEL ? "/tmp/financeos" : path.join(process.cwd(), ".data"));
  const file = path.join(dir, "session-secret");
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(file)) fs.writeFileSync(file, randomBytes(48).toString("base64"), { mode: 0o600 });
    cachedSecret = new TextEncoder().encode(fs.readFileSync(file, "utf8").trim());
  } catch {
    cachedSecret = randomBytes(48);
  }
  return cachedSecret;
}

export async function signLocalSession(userId: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE_SECONDS}s`)
    .sign(secret());
}

export async function verifyLocalSession(token: string | undefined): Promise<string | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret(), { algorithms: ["HS256"] });
    return typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}

export const localSessionCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: MAX_AGE_SECONDS,
};
