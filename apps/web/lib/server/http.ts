/** Small helpers shared by the route handlers. */
import type { ApiError } from "../types.ts";

export const ok = <T extends object>(body: T, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export const fail = (status: number, error: string, message: string, extra: Partial<ApiError> = {}) =>
  Response.json({ ok: false, error, message, ...extra } satisfies ApiError, {
    status,
    headers: { "cache-control": "no-store" },
  });

export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return fwd?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
}

// ponytail: per-instance memory, so limits reset on cold start and are not
// shared across serverless instances. Move to the `rate_limits` table in
// starter_configs/schema.sql when the relayer runs on more than one instance.
const windows = new Map<string, number[]>();

/** Sliding-window limiter. Returns seconds to wait when over the limit, else 0. */
export function rateLimit(key: string, limit: number, windowMs: number): number {
  const now = Date.now();
  const hits = (windows.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    windows.set(key, hits);
    return Math.ceil((windowMs - (now - hits[0])) / 1000);
  }
  hits.push(now);
  windows.set(key, hits);
  if (windows.size > 5000) for (const [k, v] of windows) if (!v.some((t) => now - t < windowMs)) windows.delete(k);
  return 0;
}

export const limited = (retryAfter: number) =>
  Response.json(
    { ok: false, error: "RATE_LIMITED", message: `Too many requests. Try again in ${retryAfter}s.` } satisfies ApiError,
    { status: 429, headers: { "retry-after": String(retryAfter), "cache-control": "no-store" } },
  );

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
