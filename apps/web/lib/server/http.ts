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
  return ipKey(fwd?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local");
}

/**
 * The rate-limit key for an address: IPv4 as is, IPv6 by its /64, since one
 * host usually holds a whole /64 and could otherwise rotate through it.
 */
export function ipKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1];
  const [head, tail] = ip.split("%")[0].split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = tail === undefined ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return `${full
    .slice(0, 4)
    .map((x) => (parseInt(x, 16) || 0).toString(16))
    .join(":")}::/64`;
}

// ponytail: per-instance memory, so limits reset on cold start and are not
// shared across serverless instances. Move to the `rate_limits` table in
// starter_configs/schema.sql when the relayer runs on more than one instance.
const windows = new Map<string, number[]>();

/**
 * Sliding-window limiter. Returns seconds to wait when over the limit, else 0.
 * With `record` false it only checks, so a route can count a hit once the work succeeded.
 */
export function rateLimit(key: string, limit: number, windowMs: number, record = true): number {
  const now = Date.now();
  const hits = (windows.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    windows.set(key, hits);
    return Math.ceil((windowMs - (now - hits[0])) / 1000);
  }
  if (record) hits.push(now);
  windows.set(key, hits);
  if (windows.size > 5000) for (const [k, v] of windows) if (!v.some((t) => now - t < windowMs)) windows.delete(k);
  return 0;
}

// ponytail: per-instance memory, like the limiter above.
const memo = new Map<string, { until: number; value: object }>();

/** Keep `value` under `key` until `until` (unix seconds). */
export function remember(key: string, until: number, value: object, now = Math.floor(Date.now() / 1000)) {
  for (const [k, v] of memo) if (v.until < now) memo.delete(k);
  memo.set(key, { until, value });
}

/** The value kept under `key`, or null once it has expired. */
export function recall(key: string, now = Math.floor(Date.now() / 1000)): object | null {
  const hit = memo.get(key);
  return hit && hit.until >= now ? hit.value : null;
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
