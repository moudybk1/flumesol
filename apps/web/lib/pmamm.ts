/**
 * pm-AMM curve math (float64) for quoting and for the local simulation.
 *
 * Port of PREDICT's published helper
 * (https://predict-pm-amm.dev/helpers/pm-amm-helpers.ts) onto plain numbers,
 * so it runs in the browser, in route handlers and under `node --test`
 * without any chain types. All reserves and amounts are raw 6-dp units.
 *
 * The curve: x = L(uΦ(u)+φ(u)−u), y = L(uΦ(u)+φ(u)), u = (y−x)/L, P(YES) = Φ(u).
 */

export type Direction =
  | "usdcToYes"
  | "usdcToNo"
  | "yesToUsdc"
  | "noToUsdc"
  | "yesToNo"
  | "noToYes";

/** Index = the `direction: u8` the programs expect. */
export const DIRECTIONS: readonly Direction[] = [
  "usdcToYes",
  "usdcToNo",
  "yesToUsdc",
  "noToUsdc",
  "yesToNo",
  "noToYes",
];

/** PREDICT charges 2% on the USDC leg of every swap; YES<->NO is free. */
export const PREDICT_FEE_BPS = 200;
/** The program clamps the sell-side z to ±5.9. */
const Z_CLAMP = 5.9;

export const isUsdcIn = (d: Direction) => d === "usdcToYes" || d === "usdcToNo";
export const isUsdcOut = (d: Direction) => d === "yesToUsdc" || d === "noToUsdc";

/** Standard normal pdf. */
export function phi(z: number): number {
  return Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);
}

/** Standard normal cdf (Abramowitz & Stegun 7.1.26, the same form the SDK uses). */
export function capitalPhi(z: number): number {
  if (z < -8) return 0;
  if (z > 8) return 1;
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + p * x);
  const erf = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

const base = (u: number) => u * capitalPhi(u) + phi(u);

/** Solve f(u) = target for a monotonic f by bisection. */
function solveU(f: (u: number) => number, target: number, increasing: boolean): number {
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const v = f(mid);
    if (increasing ? v < target : v > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

const xFromY = (y: number, L: number) => y - L * solveU(base, y / L, true);
const yFromX = (x: number, L: number) => x + L * solveU((v) => base(v) - v, x / L, false);

/** The fields of a PREDICT `Market` account that pricing needs. */
export interface PoolInput {
  /** L_0 as a float (the account stores it as I80F48). */
  lZero: number;
  /** Reserves as last written, raw units. Only the price they encode is used; see `poolState`. */
  reserveYes: number;
  reserveNo: number;
  endTs: number;
  lastAccrualTs: number;
  resolved?: boolean;
  /** 0 = unresolved, 1 = YES, 2 = NO. */
  winningSide?: number;
}

/** A pool as the program sees it at `now`, after accrual. */
export interface PoolState {
  x: number;
  y: number;
  lEff: number;
  /** YES price in [0, 1]: the pool's marginal price, the one quotes trade from. Show this one. */
  price: number;
  /**
   * The YES price flume_router reads from the stored reserves (`math::yes_price_bps`), which
   * prices the Public Channel surcharge. Equals `price` except before the first swap after a
   * late seed deposit. Use it only to match the router.
   */
  routerPrice: number;
  secondsLeft: number;
  expired: boolean;
  resolved: boolean;
  winner: "yes" | "no" | null;
}

export const lEffAt = (lZero: number, endTs: number, t: number) =>
  lZero * Math.sqrt(Math.max(endTs - t, 1));

/** u = (y−x)/L, read off the reserves alone: they lie on the curve x = L(u·Φ(u)+φ(u)−u), y = L(u·Φ(u)+φ(u)). */
const uFromReserves = (x: number, y: number) => solveU((u) => (x - y) * base(u) + y * u, 0, true);

/**
 * The pool at `now`. Liquidity decays as L_eff = L_0·√(T−t), and the account only stores
 * reserves from the last time they were written; quoting those as they are over-promises
 * output and trips SlippageExceeded (6007).
 *
 * The reserves used for quoting (`x`, `y`) are the pool rebuilt on the curve for L_eff(now)
 * from the price the stored reserves encode. Rescaling them by L_eff(now)/L_eff(lastAccrualTs)
 * gives the same pool only when they were written exactly at `lastAccrualTs`; a pool seeded
 * after its market was created holds reserves from the deposit's time, and the curve is so
 * sensitive to reserves that do not match L that the quote came out up to 4x off until the
 * first swap.
 *
 * `price` is read off the same rebuilt pool, so the price on screen is the one a quote starts
 * from. `routerPrice` keeps the router's reading (the stored reserves scaled by that ratio)
 * for the surcharge. Before that first swap the two can differ by over half a point on a pool
 * seeded away from 50/50.
 */
export function poolState(m: PoolInput, now: number): PoolState {
  const secondsLeft = Math.max(m.endTs - now, 0);
  const lEff = lEffAt(m.lZero, m.endTs, now);
  const lLast = lEffAt(m.lZero, m.endTs, m.lastAccrualTs);
  const scale = lLast > 0 ? lEff / lLast : 0;
  const empty = m.reserveYes + m.reserveNo === 0;
  const u = empty ? 0 : uFromReserves(m.reserveYes, m.reserveNo);
  const x = empty ? 0 : lEff * (base(u) - u);
  const y = empty ? 0 : lEff * base(u);
  const winner = m.winningSide === 1 ? "yes" : m.winningSide === 2 ? "no" : null;
  const settled = winner === "yes" ? 1 : 0;
  const price = winner ? settled : lEff > 0 ? capitalPhi(u) : 0.5;
  const routerPrice = winner ? settled : lEff > 0 ? capitalPhi(((m.reserveNo - m.reserveYes) * scale) / lEff) : 0.5;
  return {
    x,
    y,
    lEff,
    price,
    routerPrice,
    secondsLeft,
    expired: secondsLeft === 0,
    resolved: Boolean(m.resolved),
    winner,
  };
}

/** Pool value V(P) = L_eff·φ(Φ⁻¹(P)), in raw units. */
export const poolValue = (s: Pick<PoolState, "x" | "y" | "lEff">) =>
  s.lEff > 0 ? s.lEff * phi((s.y - s.x) / s.lEff) : 0;

/**
 * Expected loss-versus-rebalancing over the next 24 hours at the current price. Raw units.
 *
 * The pm-AMM paper (§8) gives the instantaneous rate V(P) / (2·T) per day for T days left, which
 * grows without bound as T → 0. With L_eff = L_0·√(T−t) the pool value falls as √T, and
 * integrating that rate over a horizon h gives V·(1 − √(1 − h/T)): the same V·h/(2T) while
 * h ≪ T, and exactly V once the market ends inside the horizon, so it never exceeds the pool.
 */
export const expectedDailyLvr = (s: Pick<PoolState, "x" | "y" | "lEff" | "secondsLeft">) =>
  s.secondsLeft > 0 ? poolValue(s) * (1 - Math.sqrt(Math.max(0, 1 - 86_400 / s.secondsLeft))) : 0;

/** Reserves that put a pool of liquidity `lEff` at YES price `price`. */
export function reservesAtPrice(price: number, lEff: number): { x: number; y: number } {
  const u = solveU(capitalPhi, price, true);
  return { x: lEff * (base(u) - u), y: lEff * base(u) };
}

export interface CurveResult {
  /** Gross amount the curve pays out, before any output-side fee. */
  out: number;
  /** Reserves after the trade. */
  x: number;
  y: number;
}

/** Trade `dIn` (already net of any input fee) against the curve. */
export function swapOnCurve(
  s: Pick<PoolState, "x" | "y" | "lEff">,
  dir: Direction,
  dIn: number,
): CurveResult {
  const { x, y, lEff: L } = s;
  const clampZ = (z: number) => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));
  switch (dir) {
    case "usdcToYes": {
      // dIn USDC mints dIn YES + dIn NO; the NO goes into the pool.
      const y2 = y + dIn;
      const x2 = xFromY(y2, L);
      return { out: dIn + (x - x2), x: x2, y: y2 };
    }
    case "usdcToNo": {
      const x2 = x + dIn;
      const y2 = yFromX(x2, L);
      return { out: dIn + (y - y2), x: x2, y: y2 };
    }
    case "yesToUsdc": {
      // Sell enough YES for NO to hold c matched pairs, then redeem them.
      const y2 = L * base(clampZ((y - x - dIn) / L));
      const c = y - y2;
      return { out: c, x: x + dIn - c, y: y2 };
    }
    case "noToUsdc": {
      const z = clampZ((y - x + dIn) / L);
      const x2 = L * (base(z) - z);
      const c = x - x2;
      return { out: c, x: x2, y: y + dIn - c };
    }
    case "yesToNo": {
      const x2 = x + dIn;
      const y2 = yFromX(x2, L);
      return { out: y - y2, x: x2, y: y2 };
    }
    case "noToYes": {
      const y2 = y + dIn;
      const x2 = xFromY(y2, L);
      return { out: x - x2, x: x2, y: y2 };
    }
  }
}

export interface SwapQuote {
  /** What the trader receives, raw units, net of PREDICT's fee. */
  out: number;
  /** PREDICT's 2% fee, charged on the USDC leg (raw USDC units). */
  fee: number;
  /** USDC value the fee was charged on: the input on a buy, the gross output on a sell. */
  feeBase: number;
  /** YES price after the trade. */
  priceAfter: number;
  /** Reserves after the trade. */
  x: number;
  y: number;
}

/** Exact quote for PREDICT `swap(direction, amountIn, minOutput)`, fee included. */
export function quoteSwap(s: PoolState, dir: Direction, amountIn: number): SwapQuote {
  if (!(amountIn > 0) || s.lEff <= 0) {
    return { out: 0, fee: 0, feeBase: 0, priceAfter: s.price, x: s.x, y: s.y };
  }
  const feeIn = isUsdcIn(dir) ? Math.floor((amountIn * PREDICT_FEE_BPS) / 10_000) : 0;
  const curve = swapOnCurve(s, dir, amountIn - feeIn);
  const gross = Math.max(Math.floor(curve.out), 0);
  const feeOut = isUsdcOut(dir) ? Math.floor((gross * PREDICT_FEE_BPS) / 10_000) : 0;
  return {
    out: gross - feeOut,
    fee: feeIn + feeOut,
    feeBase: isUsdcIn(dir) ? amountIn : isUsdcOut(dir) ? gross : 0,
    priceAfter: capitalPhi((curve.y - curve.x) / s.lEff),
    x: curve.x,
    y: curve.y,
  };
}

/** `minOutput` for a quote with `slippageBps` tolerance (default 1%). */
export const minOutput = (out: number, slippageBps = 100) =>
  Math.floor((out * (10_000 - slippageBps)) / 10_000);
