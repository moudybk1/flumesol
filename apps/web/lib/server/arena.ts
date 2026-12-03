/**
 * The arena worker is a separate long-lived process (workers/hft-arena) that
 * owns the devnet bot keys and sends the attack transactions. These routes are
 * its public face: they add the rate limit, attach the shared secret and pass
 * its responses through. The worker serves the same two paths.
 */
export function arenaWorker(): { url: string; headers: Record<string, string> } | null {
  const url = process.env.ARENA_WORKER_URL?.trim().replace(/\/+$/, "");
  if (!url || !/^https?:\/\//.test(url) || /yourdomain\.com/.test(url)) return null;
  const secret = process.env.ARENA_INTERNAL_API_SECRET?.trim();
  return { url, headers: secret ? { "x-arena-secret": secret } : {} };
}
