import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./types";

const encoder = new TextEncoder();

/**
 * Admin routes (upload, edit, delete) need `Authorization: Bearer <ADMIN_TOKEN>`.
 * Browsing and downloading stay open. For team sign-in, put Cloudflare Access
 * in front of /admin* and /api/* writes as well (see README).
 */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const expected = c.env.ADMIN_TOKEN;
  if (!expected) {
    return c.json({ error: "ADMIN_TOKEN is not configured on this Worker." }, 503);
  }
  const header = c.req.header("Authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!(await tokensMatch(given, expected))) {
    return c.json({ error: "Unauthorised" }, 401);
  }
  await next();
};

async function tokensMatch(a: string, b: string): Promise<boolean> {
  // Hash both so the comparison is fixed-length, then compare in constant time.
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}
