/**
 * GET /api/stats/onchain
 * Totals read straight from FlumeConfig, FlumeTelemetry and FlumePass accounts
 * on each configured cluster. Nothing here comes from a database, so the
 * numbers are exactly what the program has recorded.
 */
import { connection } from "next/server";
import { CLUSTERS, clusterConfig } from "@/lib/config";
import { countPasses, loadMarkets } from "@/lib/server/chain";
import { clientIp, limited, ok, rateLimit } from "@/lib/server/http";
import { type ClusterStats, type OnchainStats, routerTotals } from "@/lib/types";

export async function GET(req: Request) {
  await connection();
  const wait = rateLimit(`stats:${clientIp(req)}`, 30, 60_000);
  if (wait) return limited(wait);

  const clusters = await Promise.all(
    CLUSTERS.map(async (cluster): Promise<ClusterStats> => {
      const cfg = clusterConfig(cluster);
      const empty: ClusterStats = {
        cluster,
        ready: cfg.ready,
        flumeProgramId: cfg.flumeProgramId,
        slot: null,
        verifiedHumans: 0,
        markets: [],
        ...routerTotals([]),
      };
      if (!cfg.ready) return empty;
      try {
        const [{ markets, slot }, verifiedHumans] = await Promise.all([loadMarkets(cluster), countPasses(cluster)]);
        return { ...empty, slot, verifiedHumans, markets, ...routerTotals(markets) };
      } catch {
        return { ...empty, error: "Could not read this cluster from the RPC." };
      }
    }),
  );

  const live = clusters.filter((c) => c.ready);
  return ok({
    ok: true,
    // Every figure is read straight from chain accounts; there is no indexer to reconcile against.
    allReadsSucceeded: live.length > 0 && live.every((c) => !c.error),
    readAt: Date.now(),
    clusters,
  } satisfies OnchainStats);
}
