/**
 * The world the app runs while a cluster has no RPC or router program
 * configured: three markets on the local router model and one test wallet.
 * It lives in this tab's memory and resets on reload. Rejections carry the
 * same codes and wording the deployed program's errors map to.
 */
import { type Direction, isUsdcIn, isUsdcOut } from "../pmamm.ts";
import { type PassState, EMPTY_PASS } from "../flume/fees.ts";
import { FLUME_ERRORS, PREDICT_ERRORS } from "../flume/program.ts";
import { TxError } from "../flume/tx.ts";
import type { MarketView } from "../types.ts";
import {
  type SimMarket,
  RouterError,
  createMarket,
  depositLiquidity,
  predictSwap,
  shieldShare,
  swapPublic,
  swapVerified,
  syncExternalFees,
} from "./engine.ts";

const USDC = 1_000_000;
export const SIM_STARTING_USDC = 1_000 * USDC;
/** Solana targets 400 ms slots; the model keeps the same clock. */
export const simSlot = (nowSecs: number) => Math.floor(nowSecs * 2.5);

export type Lane = "verified" | "public";

export interface SimLp {
  shares: number;
  deposited: number;
  /** USDC paid by `claim_lp_shield`, once claimed. */
  shieldClaimed: number | null;
}

interface World {
  markets: SimMarket[];
  usdc: number;
  tokens: Record<string, { yes: number; no: number }>;
  pass: PassState | null;
  lp: Record<string, SimLp>;
}

/** An immutable view of the world; replaced after every change. */
export interface SimSnapshot {
  markets: MarketView[];
  usdc: number;
  tokens: World["tokens"];
  pass: PassState | null;
  lp: World["lp"];
}

function build(now: number): World {
  const day = 86_400;
  const opened = now - 6 * 3600;
  const seeds = [
    { id: "sim-btc", name: "BTC closes above $150,000 on 31 December", priceBps: 6200, liquidity: 25_000, days: 28 },
    { id: "sim-fed", name: "Fed cuts rates at the December meeting", priceBps: 4100, liquidity: 12_000, days: 6 },
    { id: "sim-eth", name: "ETH spot ETFs see net inflows this week", priceBps: 7100, liquidity: 8_000, days: 2.25 },
  ];
  const markets = seeds.map((s) => {
    const m = createMarket({
      id: s.id,
      name: s.name,
      priceBps: s.priceBps,
      liquidity: s.liquidity * USDC,
      endTs: Math.floor(now + s.days * day),
      now: opened,
      protectedByFlume: true,
      surplus: 20 * USDC,
    });
    // Some history, so the router's ledgers are not empty: a bot that calls
    // PREDICT directly, a public order, a verified order, another bypass.
    const scale = s.liquidity / 25_000;
    predictSwap(m, "usdcToYes", Math.floor(420 * scale * USDC), opened + 3600);
    swapPublic(m, "usdcToNo", Math.floor(260 * scale * USDC), opened + 2 * 3600, simSlot(opened + 2 * 3600));
    swapVerified(m, { ...EMPTY_PASS }, "usdcToYes", 60 * USDC, opened + 4 * 3600, simSlot(opened + 4 * 3600));
    predictSwap(m, "usdcToNo", Math.floor(310 * scale * USDC), now - 900);
    return m;
  });
  return { markets, usdc: SIM_STARTING_USDC, tokens: {}, pass: null, lp: {} };
}

const view = (m: SimMarket): MarketView => ({
  pda: m.id,
  name: m.name,
  cluster: "devnet",
  simulated: true,
  pool: { ...m.pool },
  totalLpShares: m.totalLpShares,
  collateralMint: "",
  yesMint: "",
  noMint: "",
  marketVault: "",
  router: m.config && {
    flumeConfig: "",
    authoritySigner: "",
    telemetryPda: "",
    creatorUsdc: "",
    verifierPubkey: "",
    config: { ...m.config },
    telemetry: { ...m.telemetry },
    pendingBypass: Math.max(0, m.vault - m.config.trackedVaultBalance),
  },
});

let world: World | null = null;
let snapshot: SimSnapshot | null = null;
const listeners = new Set<() => void>();
const nowSecs = () => Math.floor(Date.now() / 1000);

const snap = (w: World): SimSnapshot => ({
  markets: w.markets.map(view),
  usdc: w.usdc,
  tokens: structuredClone(w.tokens),
  pass: w.pass && { ...w.pass },
  lp: structuredClone(w.lp),
});

function live(): World {
  if (!world) {
    world = build(nowSecs());
    snapshot = snap(world);
  }
  return world;
}

function publish() {
  snapshot = snap(live());
  listeners.forEach((l) => l());
}

export const simStore = {
  subscribe(cb: () => void) {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  },
  getSnapshot(): SimSnapshot | null {
    live();
    return snapshot;
  },
  getServerSnapshot: (): SimSnapshot | null => null,
};

/** A model rejection, in the words the live app uses for the same program error. */
function explain(e: unknown): TxError {
  if (e instanceof TxError) return e;
  if (e instanceof RouterError) {
    const info = FLUME_ERRORS[e.code]?.name === e.name ? FLUME_ERRORS[e.code] : PREDICT_ERRORS[e.code];
    return new TxError(e.name, info?.message ?? e.message, e.code, e.name);
  }
  return new TxError("Simulation error", e instanceof Error ? e.message : String(e));
}

function market(w: World, id: string): SimMarket {
  const m = w.markets.find((x) => x.id === id);
  if (!m) throw new TxError("Market not found", "This simulated market no longer exists. Reset the simulation.");
  return m;
}

export interface SimFill {
  out: number;
  /** Fee kept after rebates, micro-USDC. */
  fee: number;
  /** USDC returned to the wallet in the same step. */
  rebate: number;
}

export function simSwap(marketId: string, lane: Lane, dir: Direction, amountIn: number): SimFill {
  const w = live();
  try {
    const m = market(w, marketId);
    if (!isUsdcIn(dir) && !isUsdcOut(dir)) {
      throw new TxError("Not available here", "The simulation trades between USDC and outcome tokens only.");
    }
    const bag = (w.tokens[m.id] ??= { yes: 0, no: 0 });
    const side = dir === "yesToUsdc" ? "yes" : "no";
    const have = isUsdcIn(dir) ? w.usdc : bag[side];
    if (!Number.isSafeInteger(amountIn) || amountIn <= 0) {
      throw new TxError("Enter an amount", "The order amount must be greater than zero.");
    }
    if (amountIn > have) {
      throw new TxError(
        "Insufficient balance",
        `The test wallet does not hold enough ${isUsdcIn(dir) ? "USDC" : side.toUpperCase()} for this order.`,
      );
    }
    const now = nowSecs();
    let out: number;
    let fee: number;
    let rebate = 0;
    if (lane === "verified") {
      if (!w.pass) throw new RouterError(6004, "WalletMismatch", "No Flume Pass is bound to this wallet");
      const r = swapVerified(m, w.pass, dir, amountIn, now, simSlot(now));
      out = r.swap.out;
      fee = r.effectiveFee;
      rebate = r.baseRebate + r.boost;
    } else {
      const r = swapPublic(m, dir, amountIn, now, simSlot(now));
      out = r.swap.out;
      fee = r.totalFee;
    }
    out = Math.floor(out);
    if (isUsdcIn(dir)) {
      w.usdc -= amountIn;
      bag[dir === "usdcToYes" ? "yes" : "no"] += out;
    } else {
      bag[side] -= amountIn;
      w.usdc += out;
    }
    w.usdc += rebate;
    return { out, fee, rebate };
  } catch (e) {
    throw explain(e);
  } finally {
    publish();
  }
}

/** Stands in for the World ID scan and `register_flume_pass`. */
export function simIssuePass() {
  const w = live();
  w.pass ??= { ...EMPTY_PASS };
  publish();
}

export function simDeposit(marketId: string, amount: number) {
  const w = live();
  try {
    const m = market(w, marketId);
    const now = nowSecs();
    if (m.pool.resolved || now >= m.pool.endTs) throw new RouterError(6002, "MarketExpired", "Market has expired");
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new TxError("Enter an amount", "The deposit must be greater than zero.");
    }
    if (amount > w.usdc) {
      throw new TxError("Insufficient balance", "The test wallet does not hold enough USDC for this deposit.");
    }
    const shares = depositLiquidity(m, amount, now);
    w.usdc -= amount;
    const lp = (w.lp[m.id] ??= { shares: 0, deposited: 0, shieldClaimed: null });
    lp.shares += shares;
    lp.deposited += amount;
  } catch (e) {
    throw explain(e);
  } finally {
    publish();
  }
}

/** `resolve_market_admin`: books any unsynced fees, then closes the market. */
export function simResolve(marketId: string, winner: "yes" | "no") {
  const w = live();
  const m = market(w, marketId);
  syncExternalFees(m);
  m.pool.resolved = true;
  m.pool.winningSide = winner === "yes" ? 1 : 2;
  publish();
}

/** PREDICT `claim_winnings`: winning tokens redeem 1:1 for USDC. Returns the payout. */
export function simClaimWinnings(marketId: string): number {
  const w = live();
  try {
    const m = market(w, marketId);
    if (!m.pool.resolved) throw new RouterError(6001, "MarketNotResolved", "Market is not resolved");
    const bag = w.tokens[m.id] ?? { yes: 0, no: 0 };
    const payout = m.pool.winningSide === 1 ? bag.yes : bag.no;
    w.tokens[m.id] = { yes: 0, no: 0 };
    w.usdc += payout;
    return payout;
  } catch (e) {
    throw explain(e);
  } finally {
    publish();
  }
}

/** `claim_lp_shield`: pro-rata by LP shares, once per LP per market. Returns the payout. */
export function simClaimShield(marketId: string): number {
  const w = live();
  try {
    const m = market(w, marketId);
    const lp = w.lp[m.id];
    if (!m.pool.resolved) throw new RouterError(6007, "MarketNotResolved", "Market is not resolved");
    if (!lp || lp.shares <= 0) throw new RouterError(6009, "ZeroLpShares", "No LP shares");
    if (lp.shieldClaimed !== null) {
      throw new TxError("Already claimed", "This wallet has already claimed its LP Shield share for this market.");
    }
    const payout = shieldShare(m, lp.shares);
    m.vault -= payout;
    m.config!.trackedVaultBalance = m.vault;
    w.usdc += payout;
    lp.shieldClaimed = payout;
    return payout;
  } catch (e) {
    throw explain(e);
  } finally {
    publish();
  }
}

export function simReset() {
  world = build(nowSecs());
  publish();
}
