/**
 * POST /api/bot-arena/start (devnet only)
 * Starts one 30-second attack run on the arena worker. One run per IP per
 * minute, one run at a time across everyone (the worker shares its wallets
 * between runs, so it takes one at a time too).
 */
import { arenaWorker } from "@/lib/server/arena";
import { clientIp, fail, limited, rateLimit } from "@/lib/server/http";

const MAX_CONCURRENT = 1;
const RUN_MS = 35_000;
// ponytail: per-instance counter; the worker should enforce the global cap too.
let running: number[] = [];

export async function POST(req: Request) {
  const worker = arenaWorker();
  if (!worker) {
    return fail(503, "ARENA_WORKER_NOT_CONFIGURED", "No arena worker is connected to this deployment.", {
      missing: ["ARENA_WORKER_URL"],
    });
  }
  const now = Date.now();
  running = running.filter((t) => now - t < RUN_MS);
  if (running.length >= MAX_CONCURRENT) {
    return fail(429, "ARENA_BUSY", "An attack run is already in progress. Try again in a few seconds.");
  }
  // Counted only for a run that starts: a busy worker does not cost the minute.
  const ipKey = `arena:${clientIp(req)}`;
  const wait = rateLimit(ipKey, 1, 60_000, false);
  if (wait) return limited(wait);

  try {
    const res = await fetch(`${worker.url}/api/bot-arena/start`, {
      method: "POST",
      headers: { "content-type": "application/json", ...worker.headers },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      running.push(now);
      rateLimit(ipKey, 1, 60_000);
    }
    return new Response(await res.text(), {
      status: res.status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  } catch {
    return fail(502, "ARENA_WORKER_UNREACHABLE", "The arena worker did not respond.");
  }
}
