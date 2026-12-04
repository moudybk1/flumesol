/**
 * GET /api/markets/[pda]/quote?direction=&amountInMicro=&cluster=&wallet=
 * Both lanes priced side by side from reserves rescaled to now. Same code the
 * trade ticket runs in the browser; this endpoint exists for integrators.
 */
import { connection } from "next/server";
import { DEFAULT_CLUSTER, isCluster } from "@/lib/config";
import { EMPTY_PASS, type PassState, priceToBps, quotePublic, quoteVerified } from "@/lib/flume/fees";
import { DIRECTIONS, type Direction, poolState } from "@/lib/pmamm";
import { NotConfigured, findPass, loadMarkets } from "@/lib/server/chain";
import { clientIp, fail, limited, ok, rateLimit } from "@/lib/server/http";
import { parsePubkey } from "@/lib/server/keys";

export async function GET(req: Request, ctx: { params: Promise<{ pda: string }> }) {
  await connection();
  const wait = rateLimit(`quote:${clientIp(req)}`, 120, 60_000);
  if (wait) return limited(wait);

  const { pda } = await ctx.params;
  const q = new URL(req.url).searchParams;
  const cluster = q.get("cluster") ?? DEFAULT_CLUSTER;
  const direction = q.get("direction") as Direction;
  const amountIn = Number(q.get("amountInMicro"));
  if (!isCluster(cluster)) return fail(400, "INVALID_CLUSTER", "cluster must be mainnet-beta or devnet.");
  if (!DIRECTIONS.includes(direction)) {
    return fail(400, "INVALID_DIRECTION", `direction must be one of ${DIRECTIONS.join(", ")}.`);
  }
  if (!Number.isSafeInteger(amountIn) || amountIn <= 0) {
    return fail(400, "INVALID_AMOUNT", "amountInMicro must be a positive integer of raw 6-dp units.");
  }
  const walletParam = q.get("wallet");
  const wallet = walletParam ? parsePubkey(walletParam) : null;
  if (walletParam && !wallet) return fail(400, "INVALID_WALLET", "wallet is not a valid Solana address.");

  try {
    const { markets, slot, fetchedAt } = await loadMarkets(cluster);
    const market = markets.find((m) => m.pda === pda);
    if (!market?.router) return fail(404, "MARKET_NOT_FOUND", "No Flume-wrapped market at this address.");

    const found = wallet ? await findPass(cluster, wallet) : null;
    const pass: PassState = found ?? EMPTY_PASS;

    const now = Math.floor(Date.now() / 1000);
    const pool = poolState(market.pool, now);
    if (pool.resolved || pool.expired) return fail(409, "MARKET_CLOSED", "This market has ended. Trading is closed.");
    const { config, telemetry, pendingBypass } = market.router;
    // Slots advance ~2.5/s; carry the read forward to now.
    const slotNow = slot + Math.floor((Date.now() - fetchedAt) / 400);
    const v = quoteVerified(pool, config, pass, direction, amountIn, now, pendingBypass);
    const p = quotePublic(pool, telemetry, direction, amountIn, slotNow);

    return ok({
      marketPda: pda,
      yesPriceBps: priceToBps(pool.price),
      lEffNow: pool.lEff,
      amountInMicro: String(amountIn),
      flumeVerified: {
        eligible: Boolean(found) && v.block === null,
        hasPass: Boolean(found),
        blockedBy: v.block,
        effectiveFeeBps: v.effectiveFeeBps,
        baseRebateMicro: String(v.baseRebate),
        boostRebateMicro: String(v.boost),
        expectedOutMicro: String(v.swap.out),
        minOutputMicro: String(v.minOutput),
        surplusAvailable: v.boostCovered,
      },
      publicChannel: {
        predictFeeBps: 200,
        routerSurchargeBps: p.surcharge.bps,
        totalFeeBps: p.totalFeeBps,
        worsensSkew: p.surcharge.worsensSkew,
        expectedOutMicro: String(p.swap.out),
        minOutputMicro: String(p.minOutput),
      },
      humanSavingsUsdc: (p.totalFee - v.effectiveFee) / 1_000_000,
    });
  } catch (e) {
    if (e instanceof NotConfigured) return fail(503, "NOT_CONFIGURED", e.message, { missing: e.missing });
    return fail(502, "RPC_ERROR", "Could not read the market from the Solana RPC.");
  }
}
