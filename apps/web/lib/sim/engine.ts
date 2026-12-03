/**
 * A local model of a PREDICT pm-AMM pool with the Flume router in front of it.
 *
 * It applies the same curve math and the same router rules the quotes use
 * (`pmamm.ts`, `flume/fees.ts`), in the order `flume_router` is specified to
 * apply them. The app runs it when no RPC or program is configured, so every
 * flow can be exercised before deployment. Nothing here touches a chain.
 */
import {
  type Direction,
  type PoolInput,
  type SwapQuote,
  expectedDailyLvr as poolLvr,
  isUsdcIn,
  poolState,
  quoteSwap,
  reservesAtPrice,
} from "../pmamm.ts";
import {
  type PassState,
  type RouterConfig,
  type Surcharge,
  type TelemetryState,
  BPS,
  DEFAULT_ROUTER_CONFIG,
  creatorShare,
  dayBonusUsed,
  hourVolumeUsed,
  priceToBps,
  splitCreatorFee,
  splitSurcharge,
  surchargeBps,
} from "../flume/fees.ts";

export interface SimMarket {
  id: string;
  name: string;
  pool: PoolInput;
  totalLpShares: number;
  /** null models a plain PREDICT pool with no router in front of it. */
  config: RouterConfig | null;
  telemetry: TelemetryState;
  /** USDC held in the market authority's `creator_usdc` account. */
  vault: number;
  /** PREDICT DAO's half of the swap fees, for the record. */
  daoFees: number;
}

/** A rejection with the same code and name the program would return. */
export class RouterError extends Error {
  readonly code: number;
  constructor(code: number, name: string, message: string) {
    super(message);
    this.name = name;
    this.code = code;
  }
}

export const cooldownError = () =>
  new RouterError(6003, "NullifierCooldownActive", "Flume rate-limit active: wait 20s between trades");
export const walletMismatchError = () =>
  new RouterError(6004, "WalletMismatch", "Signer does not match wallet bound to this World ID nullifier");

export function createMarket(opts: {
  id: string;
  name: string;
  priceBps: number;
  /** USDC deposited by LPs, micro units. */
  liquidity: number;
  endTs: number;
  now: number;
  protectedByFlume: boolean;
  /** Seed for the human rebate surplus, micro units. */
  surplus?: number;
}): SimMarket {
  const p = opts.priceBps / BPS;
  // A deposit of D mints D pairs; the pool keeps max(x, y) = D of them.
  const unit = reservesAtPrice(p, 1);
  const lEff = opts.liquidity / Math.max(unit.x, unit.y);
  const lZero = lEff / Math.sqrt(Math.max(opts.endTs - opts.now, 1));
  const r = reservesAtPrice(p, lEff);
  const surplus = opts.surplus ?? 0;
  return {
    id: opts.id,
    name: opts.name,
    pool: {
      lZero,
      reserveYes: r.x,
      reserveNo: r.y,
      endTs: opts.endTs,
      lastAccrualTs: opts.now,
      resolved: false,
      winningSide: 0,
    },
    totalLpShares: opts.liquidity,
    config: opts.protectedByFlume
      ? { ...DEFAULT_ROUTER_CONFIG, humanRebateSurplus: surplus, trackedVaultBalance: surplus }
      : null,
    telemetry: {
      humanVolume: 0,
      publicVolume: 0,
      humanTxCount: 0,
      publicTxCount: 0,
      bypassFeesCaptured: 0,
      humanRebatesPaid: 0,
      lastYesPriceBps: opts.priceBps,
      lastUpdateSlot: 0,
    },
    vault: surplus,
    daoFees: 0,
  };
}

/** PREDICT `swap`, called directly: accrue, trade, pay the 2% fee out 50/50. */
export function predictSwap(m: SimMarket, dir: Direction, amountIn: number, now: number): SwapQuote {
  if (m.pool.resolved || now >= m.pool.endTs) {
    throw new RouterError(6002, "MarketExpired", "Market has expired");
  }
  const q = quoteSwap(poolState(m.pool, now), dir, amountIn);
  m.pool.reserveYes = q.x;
  m.pool.reserveNo = q.y;
  m.pool.lastAccrualTs = now;
  const creator = creatorShare(q.fee);
  m.vault += creator;
  m.daoFees += q.fee - creator;
  return q;
}

/**
 * `sync_external_fees`: any USDC that reached the vault outside the router is
 * a creator fee from a direct PREDICT call. Book it 80% LP Shield, 20% surplus.
 */
export function syncExternalFees(m: SimMarket): number {
  const cfg = m.config;
  if (!cfg) return 0;
  const delta = m.vault - cfg.trackedVaultBalance;
  if (delta <= 0) return 0;
  const { shield, surplus } = splitCreatorFee(delta);
  cfg.lpShieldPool += shield;
  cfg.humanRebateSurplus += surplus;
  cfg.trackedVaultBalance = m.vault;
  m.telemetry.bypassFeesCaptured += delta;
  return delta;
}

export interface VerifiedReceipt {
  swap: SwapQuote;
  baseRebate: number;
  boost: number;
  effectiveFee: number;
  bypassCaptured: number;
}

/** `swap_verified` (04 §2.3). Mutates the market and the pass; throws RouterError. */
export function swapVerified(
  m: SimMarket,
  pass: PassState,
  dir: Direction,
  amountIn: number,
  now: number,
  slot: number,
): VerifiedReceipt {
  const cfg = m.config;
  if (!cfg) throw new Error("swap_verified needs a Flume-wrapped market");
  // Checks first: a rejected transaction changes no state, the sync included.
  if (now - pass.lastTradeTs < cfg.humanCooldownSecs) throw cooldownError();
  const hourUsed = hourVolumeUsed(pass, now);
  if (isUsdcIn(dir)) {
    if (amountIn > cfg.humanSizeCap) {
      throw new RouterError(6005, "HumanSizeCapExceeded", "Order exceeds $250 Flume retail size cap");
    }
    if (hourUsed + amountIn > cfg.humanHourlyCap) {
      throw new RouterError(6006, "HourlyCapExceeded", "Order exceeds $1,000 Flume rolling hourly volume cap");
    }
  }

  const bypassCaptured = syncExternalFees(m);
  const before = m.vault;
  const swap = predictSwap(m, dir, amountIn, now);
  const earned = m.vault - before;

  const bonusUsed = dayBonusUsed(pass, now);
  const boost = isUsdcIn(dir)
    ? Math.min(earned, Math.max(0, cfg.humanDailyBonusCap - bonusUsed), cfg.humanRebateSurplus)
    : 0;
  const rebate = earned + boost;
  m.vault -= rebate;
  cfg.humanRebateSurplus -= boost;
  cfg.trackedVaultBalance = m.vault;

  if (isUsdcIn(dir)) {
    if (now - pass.hourWindowStart >= 3600) pass.hourWindowStart = now;
    pass.hourWindowVolume = hourUsed + amountIn;
  }
  if (now - pass.dayWindowStart >= 86_400) pass.dayWindowStart = now;
  pass.dayBonusClaimed = bonusUsed + boost;
  pass.lastTradeTs = now;
  pass.totalTrades += 1;
  pass.totalFeesSaved += rebate;

  const t = m.telemetry;
  t.humanVolume += swap.feeBase;
  t.humanTxCount += 1;
  t.humanRebatesPaid += rebate;
  t.lastYesPriceBps = priceToBps(swap.priceAfter);
  t.lastUpdateSlot = slot;

  return { swap, baseRebate: earned, boost, effectiveFee: swap.fee - rebate, bypassCaptured };
}

export interface PublicReceipt {
  swap: SwapQuote;
  surcharge: Surcharge;
  surchargeAmount: number;
  totalFee: number;
  /** USDC this order added to the LP Shield. */
  shieldAdded: number;
  bypassCaptured: number;
}

/** `swap_public` (04 §2.4). */
export function swapPublic(
  m: SimMarket,
  dir: Direction,
  amountIn: number,
  now: number,
  slot: number,
): PublicReceipt {
  const cfg = m.config;
  if (!cfg) throw new Error("swap_public needs a Flume-wrapped market");
  const bypassCaptured = syncExternalFees(m);
  const t = m.telemetry;
  const state = poolState(m.pool, now);
  const surcharge = surchargeBps(
    priceToBps(state.routerPrice),
    t.lastYesPriceBps,
    Math.max(0, slot - t.lastUpdateSlot),
    dir,
  );
  const surchargeAmount = isUsdcIn(dir) ? Math.floor((amountIn * surcharge.bps) / BPS) : 0;
  const cut = splitSurcharge(surchargeAmount);
  m.vault += surchargeAmount;
  cfg.lpShieldPool += cut.shield;
  cfg.protocolTreasuryAccrued += cut.treasury;

  const before = m.vault;
  const swap = predictSwap(m, dir, amountIn - surchargeAmount, now);
  const earned = splitCreatorFee(m.vault - before);
  cfg.lpShieldPool += earned.shield;
  cfg.humanRebateSurplus += earned.surplus;
  cfg.trackedVaultBalance = m.vault;

  t.publicVolume += isUsdcIn(dir) ? amountIn : swap.feeBase;
  t.publicTxCount += 1;
  t.lastYesPriceBps = priceToBps(swap.priceAfter);
  t.lastUpdateSlot = slot;

  return {
    swap,
    surcharge,
    surchargeAmount,
    totalFee: swap.fee + surchargeAmount,
    shieldAdded: cut.shield + earned.shield,
    bypassCaptured,
  };
}

/** PREDICT `deposit_liquidity`, simplified: liquidity scales, the price holds. */
export function depositLiquidity(m: SimMarket, amount: number, now: number): number {
  const s = poolState(m.pool, now);
  const added = amount / (Math.max(s.x, s.y) / s.lEff);
  const scale = (s.lEff + added) / s.lEff;
  const shares = m.totalLpShares * (scale - 1);
  m.pool.reserveYes = s.x * scale;
  m.pool.reserveNo = s.y * scale;
  m.pool.lZero *= scale;
  m.pool.lastAccrualTs = now;
  m.totalLpShares += shares;
  return shares;
}

/** An LP's pro-rata share of the LP Shield pool (`claim_lp_shield`). */
export const shieldShare = (m: SimMarket, lpShares: number) =>
  m.config && m.totalLpShares > 0
    ? Math.floor((m.config.lpShieldPool * lpShares) / m.totalLpShares)
    : 0;

/** Expected LVR per day for the whole pool, raw units. */
export const expectedDailyLvr = (m: SimMarket, now: number) => poolLvr(poolState(m.pool, now));
