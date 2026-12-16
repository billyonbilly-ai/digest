import { createHash, timingSafeEqual } from "node:crypto";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time check of "Authorization: Bearer <secret>". */
export function hasCronSecret(authorization: string | null, secret: string): boolean {
  const header = authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return token.length > 0 && secret.length > 0 && timingSafeEqual(digest(token), digest(secret));
}
