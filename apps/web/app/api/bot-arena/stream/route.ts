/**
 * GET /api/bot-arena/stream?runId= (devnet only)
 * Relays the worker's Server-Sent Events for one run, unbuffered.
 */
import { connection } from "next/server";
import { arenaWorker } from "@/lib/server/arena";
import { clientIp, fail, limited, rateLimit } from "@/lib/server/http";

export async function GET(req: Request) {
  await connection();
  const worker = arenaWorker();
  if (!worker) {
    return fail(503, "ARENA_WORKER_NOT_CONFIGURED", "No arena worker is connected to this deployment.");
  }
  const wait = rateLimit(`arena-stream:${clientIp(req)}`, 10, 60_000);
  if (wait) return limited(wait);
  const runId = new URL(req.url).searchParams.get("runId") ?? "";
  if (!/^[0-9a-fA-F-]{36}$/.test(runId)) return fail(400, "INVALID_RUN_ID", "runId must be a UUID.");

  // A worker that never answers is given up on after 10 s; once headers arrive,
  // only the client leaving ends the stream.
  const headersTimeout = new AbortController();
  const timer = setTimeout(() => headersTimeout.abort(), 10_000);
  try {
    const upstream = await fetch(`${worker.url}/api/bot-arena/stream?runId=${runId}`, {
      headers: { accept: "text/event-stream", ...worker.headers },
      signal: AbortSignal.any([req.signal, headersTimeout.signal]),
    });
    clearTimeout(timer);
    if (!upstream.ok || !upstream.body) {
      return fail(upstream.status === 404 ? 404 : 502, "ARENA_STREAM_FAILED", "The arena worker has no stream for this run.");
    }
    return new Response(upstream.body, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  } catch {
    clearTimeout(timer);
    return fail(502, "ARENA_WORKER_UNREACHABLE", "The arena worker did not respond.");
  }
}
