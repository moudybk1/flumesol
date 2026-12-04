/**
 * Flume router fee rules, as specified for the `flume_router` program
 * (master pack 01 §3.3–3.4 and 04 §2.3–2.4). Pure functions: the quote panel,
 * the quote API and the local simulation all price through this one file, so
 * what a trader is shown is what the router rules produce.
 *
 * Amounts are micro-USDC as numbers (exact below 2^53, i.e. ~$9 billion).
 */
import {
  type Direction,
  type PoolState,
  type SwapQuote,
  isUsdcIn,
  minOutput,
  quoteSwap,
} from "../pmamm.ts";

export const BPS = 10_000;
/** Share of each creator fee (and of bypass fees) that funds the LP Shield. */
export const SHIELD_SHARE_OF_CREATOR_FEE = 0.8;
/** Share of each public-channel surcharge that funds the LP Shield. */
export const SHIELD_SHARE_OF_SURCHARGE = 0.85;
export const MAX_SURCHARGE_BPS = 100;

/** Router limits and pools from a `FlumeConfig` account. */
export interface RouterConfig {
  humanSizeCap: number;
  humanHourlyCap: number;
  humanDailyBonusCap: number;
  humanCooldownSecs: number;
  trackedVaultBalance: number;
  lpShieldPool: number;
  humanRebateSurplus: number;
  protocolTreasuryAccrued: number;
}

/** Program defaults (04 §1.2). */
export const DEFAULT_ROUTER_CONFIG: RouterConfig = {
  humanSizeCap: 250_000_000,
  humanHourlyCap: 1_000_000_000,
  humanDailyBonusCap: 5_000_000,
  humanCooldownSecs: 20,
  trackedVaultBalance: 0,
  lpShieldPool: 0,
  humanRebateSurplus: 0,
  protocolTreasuryAccrued: 0,
};

/** Per-human rate-limit state from a `FlumePass` account. */
export interface PassState {
  lastTradeTs: number;
  hourWindowStart: number;
  hourWindowVolume: number;
  dayWindowStart: number;
  dayBonusClaimed: number;
  totalTrades: number;
  totalFeesSaved: number;
}

export const EMPTY_PASS: PassState = {
  lastTradeTs: 0,
  hourWindowStart: 0,
  hourWindowVolume: 0,
  dayWindowStart: 0,
  dayBonusClaimed: 0,
  totalTrades: 0,
  totalFeesSaved: 0,
};

/** Counters from a `FlumeTelemetry` account. */
export interface TelemetryState {
  humanVolume: number;
  publicVolume: number;
  humanTxCount: number;
  publicTxCount: number;
  bypassFeesCaptured: number;
  humanRebatesPaid: number;
  lastYesPriceBps: number;
  lastUpdateSlot: number;
}

/** PREDICT splits its 2% fee 50/50 between its DAO and `market.authority`. */
export const creatorShare = (predictFee: number) => Math.floor(predictFee / 2);

/** A creator fee arriving in the vault: 80% LP Shield, 20% human rebate surplus. */
export function splitCreatorFee(amount: number): { shield: number; surplus: number } {
  const shield = Math.floor(amount * SHIELD_SHARE_OF_CREATOR_FEE);
  return { shield, surplus: amount - shield };
}

/** A public-channel surcharge: 85% LP Shield, 15% protocol treasury. */
export function splitSurcharge(amount: number): { shield: number; treasury: number } {
  const shield = Math.floor(amount * SHIELD_SHARE_OF_SURCHARGE);
  return { shield, treasury: amount - shield };
}

export interface Surcharge {
  bps: number;
  /** True when the order pushes the pool further from 50/50. */
  worsensSkew: boolean;
}

/**
 * Public-channel router surcharge (01 §3.4). Only USDC-input legs are
 * surcharged, and only when they worsen LP inventory skew: buying YES above
 * 55% or buying NO below 45%. An order that rebalances the pool pays 0 bps.
 */
export function surchargeBps(
  currentYesBps: number,
  lastYesBps: number,
  slotsElapsed: number,
  dir: Direction,
): Surcharge {
  const worsensSkew =
    (dir === "usdcToYes" && currentYesBps > 5500) || (dir === "usdcToNo" && currentYesBps < 4500);
  if (!worsensSkew) return { bps: 0, worsensSkew: false };
  const dP = Math.abs(currentYesBps - lastYesBps);
  const raw = slotsElapsed < 25 ? 25 + 2 * dP : 25 + Math.floor(dP / 2);
  return { bps: Math.min(MAX_SURCHARGE_BPS, raw), worsensSkew: true };
}

export const priceToBps = (price: number) => Math.round(price * BPS);

/** Volume already used in the pass's current hourly window. */
/** Volume still counted against the hourly cap: it drains linearly over the hour since the last USDC-in order. */
export function hourVolumeUsed(pass: PassState, now: number): number {
  const elapsed = Math.max(0, now - pass.hourWindowStart);
  return elapsed >= 3600 ? 0 : Math.floor((pass.hourWindowVolume * (3600 - elapsed)) / 3600);
}

/** Boost already claimed in the pass's current 24h window. */
export const dayBonusUsed = (pass: PassState, now: number) =>
  now - pass.dayWindowStart >= 86_400 ? 0 : pass.dayBonusClaimed;

export const cooldownLeft = (cfg: RouterConfig, pass: PassState, now: number) =>
  Math.max(0, pass.lastTradeTs + cfg.humanCooldownSecs - now);

export type VerifiedBlock = "cooldown" | "sizeCap" | "hourlyCap";

/** Why `swap_verified` would reject this order right now, if it would. */
export function verifiedBlock(
  cfg: RouterConfig,
  pass: PassState,
  dir: Direction,
  amountIn: number,
  now: number,
): VerifiedBlock | null {
  if (cooldownLeft(cfg, pass, now) > 0) return "cooldown";
  if (isUsdcIn(dir)) {
    if (amountIn > cfg.humanSizeCap) return "sizeCap";
    if (hourVolumeUsed(pass, now) + amountIn > cfg.humanHourlyCap) return "hourlyCap";
  }
  return null;
}

export interface VerifiedQuote {
  swap: SwapQuote;
  minOutput: number;
  /** PREDICT's full 2% fee. */
  predictFee: number;
  /** The 1% creator fee, returned in the same transaction. */
  baseRebate: number;
  /** Extra rebate on entry legs, paid from the human rebate surplus. */
  boost: number;
  /** predictFee − baseRebate − boost. */
  effectiveFee: number;
  effectiveFeeBps: number;
  /** False when the surplus or the daily cap could not cover the full boost. */
  boostCovered: boolean;
  block: VerifiedBlock | null;
}

/**
 * Quote `swap_verified`. `pendingBypass` is creator-fee USDC sitting in the
 * vault that the router has not accounted for yet; `sync_external_fees` runs
 * first in every instruction, so 20% of it is available to this order's boost.
 */
export function quoteVerified(
  pool: PoolState,
  cfg: RouterConfig,
  pass: PassState,
  dir: Direction,
  amountIn: number,
  now: number,
  pendingBypass = 0,
): VerifiedQuote {
  const swap = quoteSwap(pool, dir, amountIn);
  const baseRebate = creatorShare(swap.fee);
  const surplus = cfg.humanRebateSurplus + splitCreatorFee(pendingBypass).surplus;
  const bonusLeft = Math.max(0, cfg.humanDailyBonusCap - dayBonusUsed(pass, now));
  // Boost only on entry legs: a buy-then-sell round trip always nets a loss.
  const boost = isUsdcIn(dir) ? Math.min(baseRebate, bonusLeft, surplus) : 0;
  const effectiveFee = swap.fee - baseRebate - boost;
  return {
    swap,
    minOutput: minOutput(swap.out),
    predictFee: swap.fee,
    baseRebate,
    boost,
    effectiveFee,
    effectiveFeeBps: swap.feeBase > 0 ? Math.round((effectiveFee / swap.feeBase) * BPS) : 0,
    boostCovered: !isUsdcIn(dir) || boost >= baseRebate,
    block: verifiedBlock(cfg, pass, dir, amountIn, now),
  };
}

export interface PublicQuote {
  swap: SwapQuote;
  minOutput: number;
  predictFee: number;
  surcharge: Surcharge;
  /** Router surcharge in micro-USDC, taken from the input before the swap. */
  surchargeAmount: number;
  /** The amount PREDICT actually receives. */
  netAmountIn: number;
  totalFee: number;
  totalFeeBps: number;
}

/** Quote `swap_public`. */
export function quotePublic(
  pool: PoolState,
  tel: Pick<TelemetryState, "lastYesPriceBps" | "lastUpdateSlot">,
  dir: Direction,
  amountIn: number,
  slotNow: number,
): PublicQuote {
  const surcharge = surchargeBps(
    priceToBps(pool.routerPrice),
    tel.lastYesPriceBps,
    Math.max(0, slotNow - tel.lastUpdateSlot),
    dir,
  );
  const surchargeAmount = isUsdcIn(dir) ? Math.floor((amountIn * surcharge.bps) / BPS) : 0;
  const netAmountIn = amountIn - surchargeAmount;
  const swap = quoteSwap(pool, dir, netAmountIn);
  const totalFee = swap.fee + surchargeAmount;
  const feeBase = isUsdcIn(dir) ? amountIn : swap.feeBase;
  return {
    swap,
    minOutput: minOutput(swap.out),
    predictFee: swap.fee,
    surcharge,
    surchargeAmount,
    netAmountIn,
    totalFee,
    totalFeeBps: feeBase > 0 ? Math.round((totalFee / feeBase) * BPS) : 0,
  };
}
