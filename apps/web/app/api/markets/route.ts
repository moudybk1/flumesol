/**
 * GET /api/markets?cluster=
 * Flume-wrapped PREDICT markets with router config and telemetry, plus the
 * slot they were read at. Quotes are computed from this on the client.
 */
import { connection } from "next/server";
import { DEFAULT_CLUSTER, isCluster } from "@/lib/config";
import { NotConfigured, loadMarkets } from "@/lib/server/chain";
import { clientIp, fail, limited, ok, rateLimit } from "@/lib/server/http";

export async function GET(req: Request) {
  await connection();
  const wait = rateLimit(`markets:${clientIp(req)}`, 60, 60_000);
  if (wait) return limited(wait);
  const q = new URL(req.url).searchParams;
  const cluster = q.get("cluster") ?? DEFAULT_CLUSTER;
  if (!isCluster(cluster)) return fail(400, "INVALID_CLUSTER", "cluster must be mainnet-beta or devnet.");
  try {
    // fresh=1 (right after a trade) skips the few-second cache; the rate limit above still applies.
    return ok(await loadMarkets(cluster, q.get("fresh") === "1"));
  } catch (e) {
    if (e instanceof NotConfigured) return fail(503, "NOT_CONFIGURED", e.message, { missing: e.missing });
    return fail(502, "RPC_ERROR", "Could not read markets from the Solana RPC.");
  }
}
