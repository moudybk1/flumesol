/**
 * Model run of the HFT attack arena: one arbitrage bot against two identical
 * pools, one plain PREDICT pm-AMM and one behind the Flume router.
 *
 * This is the fallback the arena shows when no devnet worker is configured.
 * Every figure comes out of `engine.ts`; nothing is scripted except the order
 * of the attacks and the size of the price shocks (seeded, so a run can be
 * replayed). Ticks use the same shape as the worker's SSE stream, minus the
 * transaction fields, because a model run has no transactions.
 */
import { type Direction, poolState, quoteSwap } from "../pmamm.ts";
import { type PassState, BPS, EMPTY_PASS, priceToBps, surchargeBps } from "../flume/fees.ts";
import {
  type SimMarket,
  RouterError,
  createMarket,
  predictSwap,
  swapPublic,
  swapVerified,
  syncExternalFees,
  walletMismatchError,
} from "./engine.ts";

export type ArenaAction =
  | "RUN_STARTED"
  | "PRICE_SHOCK"
  | "CONTROL_SNIPED"
  | "BYPASS_BOT_CAPTURED"
  | "PUBLIC_TAXED"
  | "PUBLIC_REBALANCE"
  | "HUMAN_ZERO_FEE"
  | "SYBIL_BLOCKED"
  | "NO_ARBITRAGE"
  | "RUN_COMPLETE";

/** One event of a run. Field names follow the `/api/bot-arena/stream` contract. */
export interface ArenaTick {
  /** Milliseconds since the run started. */
  ts: number;
  step: number;
  action: ArenaAction;
  pool: "CONTROL" | "PROTECTED" | null;
  message: string;
  controlLpPnlUsdc: number;
  protectedLpPnlUsdc: number;
  lpShieldUsdc: number;
  /** Reference ("true") YES price the bot trades against, in bps. */
  referencePriceBps?: number;
  errorCode?: number;
  errorName?: string;
  /** Present only on live worker runs. */
  txSignature?: string;
  solscanUrl?: string;
}

export const ARENA_DURATION_SECS = 30;
const USDC = 1_000_000;
const SLOT_SECS = 0.4;
const usd = (micro: number) => (micro / USDC).toFixed(2);
const pct = (bps: number) => (bps / 100).toFixed(2) + "%";

/** Small seeded PRNG (mulberry32) so a run is reproducible from its seed. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Arb {
  dir: Direction;
  amountIn: number;
}

/**
 * The bot's order: buy the underpriced side until the pool's marginal price,
 * grossed up by `feeRate`, meets the reference price. Returns null when the
 * gap is inside the fee, which is the whole point of charging one.
 */
function sizeArb(m: SimMarket, refPrice: number, now: number, feeRate: (dir: Direction) => number): Arb | null {
  const s = poolState(m.pool, now);
  for (const dir of ["usdcToYes", "usdcToNo"] as const) {
    const f = feeRate(dir);
    const ref = dir === "usdcToYes" ? refPrice : 1 - refPrice;
    const sidePrice = (p: number) => (dir === "usdcToYes" ? p : 1 - p);
    const target = ref * (1 - f);
    if (sidePrice(s.price) >= target) continue;
    let lo = 0;
    let hi = s.lEff * 4;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      // PREDICT takes its own 2% inside quoteSwap; only the router surcharge comes off first.
      const after = sidePrice(quoteSwap(s, dir, mid * (1 - (f - 0.02))).priceAfter);
      if (after < target) lo = mid;
      else hi = mid;
    }
    const amountIn = Math.floor(lo);
    if (amountIn >= USDC / 100) return { dir, amountIn };
  }
  return null;
}

export function runArenaModel(seed: number): ArenaTick[] {
  const rand = prng(seed);
  const liquidity = 250 * USDC;
  // Model clock: the run starts an hour into the pools' life, as a real one would.
  const T0 = 3600;
  const end = T0 + 86_400;
  const slotAt = (now: number) => Math.floor(now / SLOT_SECS);
  const control = createMarket({
    id: "control",
    name: "Control pool",
    priceBps: 5000,
    liquidity,
    endTs: end,
    now: T0,
    protectedByFlume: false,
  });
  const shielded = createMarket({
    id: "protected",
    name: "Flume pool",
    priceBps: 5000,
    liquidity,
    endTs: end,
    now: T0,
    protectedByFlume: true,
    surplus: 5 * USDC,
  });
  const human: PassState = { ...EMPTY_PASS };

  let controlLoss = 0;
  let protectedLoss = 0;
  let ref = 0.5;
  let step = 0;
  const ticks: ArenaTick[] = [];
  const cfg = shielded.config!;

  const emit = (
    t: number,
    action: ArenaAction,
    pool: ArenaTick["pool"],
    message: string,
    extra: Partial<ArenaTick> = {},
  ) => {
    ticks.push({
      ts: Math.round(t * 1000),
      step: step++,
      action,
      pool,
      message,
      controlLpPnlUsdc: -controlLoss / USDC,
      protectedLpPnlUsdc: (cfg.lpShieldPool - protectedLoss) / USDC,
      lpShieldUsdc: cfg.lpShieldPool / USDC,
      referencePriceBps: priceToBps(ref),
      ...extra,
    });
  };

  /** What the LPs gave up: tokens paid out at reference value, less what the curve took in. */
  const lpLoss = (dir: Direction, out: number, curveIn: number) =>
    out * (dir === "usdcToYes" ? ref : 1 - ref) - curveIn;

  const shock = (t: number, points: number) => {
    ref = Math.min(0.95, Math.max(0.05, ref + points / 100));
    emit(t, "PRICE_SHOCK", null, `Reference price moves to ${pct(priceToBps(ref))}. Both pools are now stale.`);
  };

  const snipeControl = (t: number) => {
    const now = T0 + t;
    const arb = sizeArb(control, ref, now, () => 0.02);
    if (!arb) return emit(t, "NO_ARBITRAGE", "CONTROL", "Control pool: the gap is inside PREDICT's 2.00% fee. No trade.");
    const q = predictSwap(control, arb.dir, arb.amountIn, now);
    const loss = lpLoss(arb.dir, q.out, arb.amountIn - q.fee);
    controlLoss += loss;
    emit(
      t,
      "CONTROL_SNIPED",
      "CONTROL",
      `[SNIPED] Bot buys ${arb.dir === "usdcToYes" ? "YES" : "NO"} with ${usd(arb.amountIn)} USDC on the control pool. LPs lose ${usd(loss)}; none of the ${usd(q.fee)} fee reaches them.`,
    );
  };

  const bypassProtected = (t: number) => {
    const now = T0 + t;
    const arb = sizeArb(shielded, ref, now, () => 0.02);
    if (!arb) return emit(t, "NO_ARBITRAGE", "PROTECTED", "Flume pool: the gap is inside the fee. No trade.");
    const q = predictSwap(shielded, arb.dir, arb.amountIn, now);
    protectedLoss += lpLoss(arb.dir, q.out, arb.amountIn - q.fee);
    const before = cfg.lpShieldPool;
    const captured = syncExternalFees(shielded);
    emit(
      t,
      "BYPASS_BOT_CAPTURED",
      "PROTECTED",
      `[CAPTURED] Bot calls PREDICT directly with ${usd(arb.amountIn)} USDC, skipping the router. The 1% creator fee still lands in Flume's vault: ${usd(captured)} booked, ${usd(cfg.lpShieldPool - before)} to the LP Shield.`,
    );
  };

  const publicProtected = (t: number) => {
    const now = T0 + t;
    const slot = slotAt(now);
    const s = poolState(shielded.pool, now);
    const rate = (dir: Direction) =>
      0.02 +
      surchargeBps(
        priceToBps(s.routerPrice),
        shielded.telemetry.lastYesPriceBps,
        slot - shielded.telemetry.lastUpdateSlot,
        dir,
      ).bps /
        BPS;
    const arb = sizeArb(shielded, ref, now, rate);
    if (!arb) {
      return emit(
        t,
        "NO_ARBITRAGE",
        "PROTECTED",
        "Flume pool: after the Public Channel surcharge the trade no longer pays. The bot stands down.",
      );
    }
    const r = swapPublic(shielded, arb.dir, arb.amountIn, now, slot);
    protectedLoss += lpLoss(arb.dir, r.swap.out, arb.amountIn - r.surchargeAmount - r.swap.fee);
    const side = arb.dir === "usdcToYes" ? "YES" : "NO";
    if (r.surcharge.worsensSkew) {
      emit(
        t,
        "PUBLIC_TAXED",
        "PROTECTED",
        `[TAXED] Bot buys ${side} with ${usd(arb.amountIn)} USDC through the Public Channel, pushing the pool further off balance. Surcharge ${pct(r.surcharge.bps)} on top of 2.00%; ${usd(r.shieldAdded)} to the LP Shield.`,
      );
    } else {
      emit(
        t,
        "PUBLIC_REBALANCE",
        "PROTECTED",
        `[REBALANCE] Bot buys ${side} with ${usd(arb.amountIn)} USDC through the Public Channel, moving the pool back toward 50/50. No surcharge; ${usd(r.shieldAdded)} of the base fee to the LP Shield.`,
      );
    }
  };

  const jitter = () => (rand() - 0.5) * 1.6;

  emit(0, "RUN_STARTED", null, "Two identical pools open at 50.00% YES with 250.00 USDC of liquidity each.");

  shock(2, 7 + jitter());
  snipeControl(4);
  bypassProtected(6);

  // A person places the same order on both pools, so the comparison stays
  // like for like. Every fill is marked against the reference price, theirs
  // included. Two Sybil attempts then reuse the same World ID.
  const humanAmount = 40 * USDC;
  const plain = predictSwap(control, "usdcToYes", humanAmount, T0 + 9);
  controlLoss += lpLoss("usdcToYes", plain.out, humanAmount - plain.fee);
  const first = swapVerified(shielded, human, "usdcToYes", humanAmount, T0 + 9, slotAt(T0 + 9));
  protectedLoss += lpLoss("usdcToYes", first.swap.out, humanAmount - first.swap.fee);
  emit(
    9,
    "HUMAN_ZERO_FEE",
    "PROTECTED",
    `[HUMAN] A person buys YES with ${usd(humanAmount)} USDC on each pool. On the control pool they pay the full ${usd(plain.fee)} fee. Verified on Flume, ${usd(first.baseRebate + first.boost)} comes back in the same transaction: effective fee ${pct(Math.round((first.effectiveFee / humanAmount) * BPS))}.`,
  );
  try {
    swapVerified(shielded, human, "usdcToYes", humanAmount, T0 + 12, slotAt(T0 + 12));
  } catch (e) {
    const err = e as RouterError;
    emit(
      12,
      "SYBIL_BLOCKED",
      "PROTECTED",
      `[BLOCKED] Same World ID trades again 3 s later. Rejected: ${err.name} (${err.code}).`,
      { errorCode: err.code, errorName: err.name },
    );
  }
  const mismatch = walletMismatchError();
  emit(
    14,
    "SYBIL_BLOCKED",
    "PROTECTED",
    `[BLOCKED] Fresh wallet presents the same Flume Pass. Rejected: ${mismatch.name} (${mismatch.code}). One human, one bound wallet.`,
    { errorCode: mismatch.code, errorName: mismatch.name },
  );

  shock(17, 6 + jitter());
  snipeControl(19);
  publicProtected(21);

  shock(24, -(9 + jitter()));
  snipeControl(26);
  publicProtected(28);

  emit(
    ARENA_DURATION_SECS,
    "RUN_COMPLETE",
    null,
    `Run complete. Control LPs ${usd(-controlLoss)} USDC. Flume LPs ${usd(cfg.lpShieldPool - protectedLoss)} USDC after ${usd(cfg.lpShieldPool)} of LP Shield.`,
  );
  return ticks;
}
