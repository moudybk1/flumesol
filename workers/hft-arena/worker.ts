/**
 * HFT attack arena, live on devnet.
 *
 *   node workers/hft-arena/worker.ts
 *
 * Plays the storyline of `apps/web/lib/sim/arena.ts` (`runArenaModel`) with real
 * transactions: one bot against a plain PREDICT market (the control) and a market
 * behind the Flume router, plus a verified human and two Sybil attempts. Ticks have
 * the model's shape plus `txSignature` / `solscanUrl`. LP PnL is the model's
 * `lpLoss` applied to measured fills (token and vault balance deltas), and the LP
 * Shield is read from the protected market's FlumeConfig.
 *
 * Serves the contract in apps/web/README.md "Arena worker":
 *   POST /api/bot-arena/start            -> { runId }
 *   GET  /api/bot-arena/stream?runId=... -> SSE, `event: tick`, ends with RUN_COMPLETE
 * Both need `x-arena-secret: $ARENA_INTERNAL_API_SECRET`. Env: see README.md here.
 */
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";

import { PREDICT_DAO } from "../../apps/web/lib/config.ts";
import {
  authoritySignerPda,
  decodeFlumeConfig,
  decodeFlumePass,
  decodeTelemetry,
  flumeConfigPda,
  flumePassPda,
  telemetryPda,
  tokenAmount,
} from "../../apps/web/lib/flume/accounts.ts";
import { BPS, priceToBps, splitCreatorFee, surchargeBps } from "../../apps/web/lib/flume/fees.ts";
import { registerFlumePassIx, swapPublicIx, swapVerifiedIx } from "../../apps/web/lib/flume/program.ts";
import {
  SWAP_COMPUTE_UNITS,
  TxError,
  buildV0,
  explainError,
  explainLogs,
  simulateOrThrow,
  withSwapPreamble,
} from "../../apps/web/lib/flume/tx.ts";
import { type Direction, type PoolInput, type PoolState, poolState, quoteSwap } from "../../apps/web/lib/pmamm.ts";
import { attest, sandboxVerifier } from "../../apps/web/lib/server/keys.ts";
import { ARENA_DURATION_SECS, type ArenaAction, type ArenaTick } from "../../apps/web/lib/sim/arena.ts";
import { PREDICT, PROGRAM as IDL_PROGRAM, marketAddresses, predictAccounts, predictIx } from "../../scripts/admin.ts";

// The web app's own copies, so a PublicKey here is a PublicKey in lib/flume.
const webRequire = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const { ComputeBudgetProgram, Connection, Ed25519Program, Keypair, PublicKey } = webRequire("@solana/web3.js");
const spl = webRequire("@solana/spl-token");
const anchor = webRequire("@anchor-lang/core");

const USDC = 1_000_000;
/** No single bot order above this: the test pools hold ~250 USDC each. */
const MAX_ORDER = 60 * USDC;
const HUMAN_AMOUNT = 40 * USDC;
const KEEP_RUN_MS = 5 * 60_000;
const HEARTBEAT_MS = 15_000;

// ---------------------------------------------------------------- environment

function loadEnv() {
  const env = process.env;
  const missing: string[] = [];
  const problems: string[] = [];
  const need = (name: string) => {
    const v = env[name]?.trim();
    if (!v) missing.push(name);
    return v ?? "";
  };
  const keypairFile = (name: string, required = true) => {
    const path = required ? need(name) : env[name]?.trim();
    if (!path) return null;
    try {
      const bytes = Uint8Array.from(JSON.parse(readFileSync(path, "utf8")));
      if (bytes.length !== 64) throw new Error();
      return Keypair.fromSecretKey(bytes);
    } catch {
      problems.push(`${name}: ${path} is not a readable 64-byte keypair JSON file`);
      return null;
    }
  };
  const marketId = (name: string) => {
    const v = need(name);
    if (v && !(/^\d{1,20}$/.test(v) && BigInt(v) < 2n ** 64n)) problems.push(`${name} must be a u64 market id`);
    return v && /^\d{1,20}$/.test(v) ? BigInt(v) : 0n;
  };

  const rpc = need("RPC_URL");
  if (rpc && !/^https?:\/\/\S+$/.test(rpc)) problems.push("RPC_URL must be an http(s) URL");
  const secret = need("ARENA_INTERNAL_API_SECRET");
  const bot = keypairFile("ARENA_BOT_KEYPAIR");
  const human = keypairFile("ARENA_HUMAN_KEYPAIR");
  const sybil = keypairFile("ARENA_SYBIL_KEYPAIR", false);
  need("DEVNET_SANDBOX_VERIFIER_SECRET_KEY");
  const verifier = sandboxVerifier();
  if (env.DEVNET_SANDBOX_VERIFIER_SECRET_KEY?.trim() && !verifier) {
    problems.push(
      "DEVNET_SANDBOX_VERIFIER_SECRET_KEY must be a 64-byte secret key (JSON array or base58), different from VERIFIER_ED25519_SECRET_KEY",
    );
  }
  const controlId = marketId("DEVNET_CONTROL_MARKET_ID");
  const protectedId = marketId("DEVNET_PROTECTED_MARKET_ID");
  if (controlId && controlId === protectedId) problems.push("DEVNET_CONTROL_MARKET_ID and DEVNET_PROTECTED_MARKET_ID must differ");
  if (bot && human && bot.publicKey.equals(human.publicKey)) problems.push("ARENA_BOT_KEYPAIR and ARENA_HUMAN_KEYPAIR must be different wallets");
  let program = IDL_PROGRAM;
  if (env.FLUME_PROGRAM_ID?.trim()) {
    try {
      program = new PublicKey(env.FLUME_PROGRAM_ID.trim());
    } catch {
      problems.push("FLUME_PROGRAM_ID is not a public key");
    }
  }
  const port = Number(env.PORT ?? 8787);
  if (!(Number.isInteger(port) && port > 0 && port < 65536)) problems.push("PORT must be a TCP port number");

  if (missing.length || problems.length) {
    console.error("hft-arena worker: cannot start.");
    if (missing.length) console.error(`  Missing env: ${missing.join(", ")}`);
    for (const p of problems) console.error(`  ${p}`);
    console.error("  See workers/hft-arena/README.md.");
    process.exit(1);
  }
  return { rpc, secret, bot, human, sybil, verifier, controlId, protectedId, program, port };
}

const ENV = loadEnv();
// A hung RPC must not hold the one-run lock forever: every request gives up after 20 s.
const conn = new Connection(ENV.rpc, {
  commitment: "confirmed",
  fetch: (url: any, init: any) => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }),
});
const programs = { flume: ENV.program.toBase58(), predict: PREDICT.toBase58() };
const solscanUrl = (sig: string) => `https://solscan.io/tx/${sig}?cluster=devnet`;
const bn = (n: number | bigint) => new anchor.BN(n.toString());
const ata = (mint: any, owner: any) => spl.getAssociatedTokenAddressSync(mint, owner, true);
const usd = (micro: number) => (micro / USDC).toFixed(2);
const pct = (bps: number) => (bps / 100).toFixed(2) + "%";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

// ---------------------------------------------------------------- chain

interface Pool {
  label: string;
  market: any;
  mint: any;
  yesMint: any;
  noMint: any;
  marketVault: any;
  /** Where PREDICT pays the creator fee: `market.authority`'s USDC account (the router vault on the Flume pool). */
  creatorUsdc: any;
  flume: { config: any; telemetry: any } | null;
}

const fixed = (v: any) => Number(BigInt(v.toString())) / 2 ** 48;

async function loadPool(marketId: bigint, protectedByFlume: boolean): Promise<Pool> {
  const market = marketAddresses(marketId, PublicKey.default).market;
  const label = protectedByFlume ? "Flume" : "control";
  const info = await conn.getAccountInfo(market, "confirmed");
  if (!info || !info.owner.equals(PREDICT)) {
    throw new TxError("Market missing", `PREDICT has no market ${marketId} (the ${label} pool) on this cluster. Create it first (README).`);
  }
  const m = predictAccounts.decode("Market", info.data);
  let flume = null;
  if (protectedByFlume) {
    const config = flumeConfigPda(ENV.program, market);
    if (!m.authority.equals(authoritySignerPda(ENV.program, config))) {
      throw new TxError("Not a Flume market", `Market ${marketId} is not wrapped by router ${ENV.program.toBase58()}.`);
    }
    flume = { config, telemetry: telemetryPda(ENV.program, market) };
  }
  return {
    label,
    market,
    mint: m.collateral_mint,
    yesMint: m.yes_mint,
    noMint: m.no_mint,
    marketVault: m.vault,
    creatorUsdc: ata(m.collateral_mint, m.authority),
    flume,
  };
}

/** One batched read of everything a fill is measured from. */
async function snap(pool: Pool, trader: any, minContextSlot?: number) {
  const keys = [pool.market, pool.marketVault, pool.creatorUsdc, ata(pool.mint, trader), ata(pool.yesMint, trader), ata(pool.noMint, trader)];
  if (pool.flume) keys.push(pool.flume.config, pool.flume.telemetry);
  const { context, value } = await conn.getMultipleAccountsInfoAndContext(keys, { commitment: "confirmed", minContextSlot });
  const [market, vault, creator, usdc, yes, no, config, telemetry] = value;
  if (!market) throw new TxError("Market missing", `The ${pool.label} market account disappeared.`);
  const m = predictAccounts.decode("Market", market.data);
  const input: PoolInput = {
    lZero: fixed(m.l_zero),
    reserveYes: fixed(m.reserve_yes),
    reserveNo: fixed(m.reserve_no),
    endTs: m.end_ts.toNumber(),
    lastAccrualTs: m.last_accrual_ts.toNumber(),
    resolved: m.resolved,
    winningSide: m.winning_side,
  };
  const state = poolState(input, Math.floor(Date.now() / 1000));
  if (state.resolved || state.expired) throw new TxError("Market closed", `The ${pool.label} market has ended or is resolved.`);
  if (pool.flume && (!config || !telemetry)) throw new TxError("Router accounts missing", "The Flume market has no FlumeConfig or telemetry.");
  const cfg = config ? decodeFlumeConfig(config.data) : null;
  const creatorAmount = tokenAmount(creator?.data);
  return {
    slot: context.slot,
    state,
    vault: tokenAmount(vault?.data),
    creator: creatorAmount,
    usdc: tokenAmount(usdc?.data),
    yes: tokenAmount(yes?.data),
    no: tokenAmount(no?.data),
    cfg,
    tel: telemetry ? decodeTelemetry(telemetry.data) : null,
    /** LP Shield including creator fees in the vault that the router books on its next call. */
    shield: cfg ? cfg.lpShieldPool + splitCreatorFee(Math.max(0, creatorAmount - cfg.trackedVaultBalance)).shield : 0,
  };
}
type Snap = Awaited<ReturnType<typeof snap>>;

/** What a USDC buy took from the LPs, from balance deltas: tokens out at reference value, less USDC into the pool. */
function fill(dir: Direction, before: Snap, after: Snap, ref: number) {
  const out = dir === "usdcToYes" ? after.yes - before.yes : after.no - before.no;
  const curveIn = after.vault - before.vault;
  return { out, curveIn, loss: out * (dir === "usdcToYes" ? ref : 1 - ref) - curveIn };
}

/** RPC failures in plain words; everything else through the app's own explainer. */
function explain(e: unknown): TxError {
  const msg = (e as Error)?.message ?? String(e);
  if (!(e instanceof TxError) && /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|socket hang up|timeout|aborted/i.test(msg)) {
    return new TxError("RPC unreachable", "The worker could not reach RPC_URL. Check the endpoint and that it serves devnet.");
  }
  return explainError(e, programs);
}

/** Simulate, then send and wait for `confirmed`. Throws a named TxError on failure. */
async function sendTx(signers: any[], ixs: any[]) {
  const { tx, blockhash, lastValidBlockHeight } = await buildV0(conn, signers[0].publicKey, ixs);
  await simulateOrThrow(conn, tx, programs);
  tx.sign(signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 3 });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) {
    const landed = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    throw explainLogs(landed?.meta?.logMessages, programs) ?? new TxError("Transaction failed", `${sig} failed: ${JSON.stringify(res.value.err)}`);
  }
  return { sig, slot: res.context.slot };
}

/**
 * An order that must be rejected. The rejection comes from simulation; with `land`
 * it is then sent with skipPreflight so it fails on chain and has a signature.
 */
async function expectRejection(signers: any[], ixs: any[], land: boolean) {
  const { tx, blockhash, lastValidBlockHeight } = await buildV0(conn, signers[0].publicKey, ixs);
  let err: TxError | null = null;
  try {
    await simulateOrThrow(conn, tx, programs);
  } catch (e) {
    if (!(e instanceof TxError) || e.code === undefined) throw e;
    err = e;
  }
  if (!err) throw new TxError("Not blocked", "The router accepted an order it should have rejected; it was not sent.");
  if (!land) return { err, sig: undefined };
  try {
    tx.sign(signers);
    const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 3 });
    await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
    return { err, sig };
  } catch (e) {
    console.warn(`rejected order not landed: ${(e as Error).message}`);
    return { err, sig: undefined };
  }
}

const mints = (p: Pool) => ({ usdc: p.mint, yes: p.yesMint, no: p.noMint });

/** PREDICT `swap` called directly, router or not; the creator fee goes to `market.authority`'s account. */
function directSwapIxs(p: Pool, trader: any, dir: Direction, amountIn: number) {
  return withSwapPreamble(trader, mints(p), [
    predictIx(
      "swap",
      { direction: { [dir[0].toUpperCase() + dir.slice(1)]: {} }, amount_in: bn(amountIn), min_output: bn(0) },
      {
        signer: trader,
        market: p.market,
        collateral_mint: p.mint,
        yes_mint: p.yesMint,
        no_mint: p.noMint,
        vault: p.marketVault,
        user_collateral: ata(p.mint, trader),
        user_yes: ata(p.yesMint, trader),
        user_no: ata(p.noMint, trader),
        dao_usdc: ata(p.mint, new PublicKey(PREDICT_DAO)),
        creator_usdc: p.creatorUsdc,
      },
    ),
  ]);
}

// ponytail: minOutput 0 on every arena order; the pools are test pools and the fill is measured after.
const swapParams = (p: Pool, trader: any, direction: Direction, amountIn: number) => ({
  program: ENV.program,
  predictProgram: PREDICT,
  predictDao: new PublicKey(PREDICT_DAO),
  trader,
  market: p.market,
  collateralMint: p.mint,
  yesMint: p.yesMint,
  noMint: p.noMint,
  marketVault: p.marketVault,
  direction,
  amountIn,
  minOutput: 0,
});

/** The arena human's World ID stand-in: fixed per wallet, so it registers once. */
const humanNullifier = (wallet: any) => createHash("sha256").update(`flume-arena-human:${wallet.toBase58()}`).digest();

/** Register the human's Flume Pass if it has none. Returns the pass and the registration signature, if one was sent. */
async function ensurePass(flume: Pool) {
  const nullifier = humanNullifier(ENV.human.publicKey);
  const pass = flumePassPda(ENV.program, nullifier);
  const existing = await conn.getAccountInfo(pass, "confirmed");
  if (existing) {
    if (!decodeFlumePass(existing.data).boundWallet.equals(ENV.human.publicKey)) {
      throw new TxError("Pass bound elsewhere", "The arena human's Flume Pass is bound to another wallet.");
    }
    return { pass, sig: null as string | null };
  }
  const cfgInfo = await conn.getAccountInfo(flume.flume!.config, "confirmed");
  const cfg = decodeFlumeConfig(cfgInfo!.data);
  if (!Buffer.from(cfg.verifierPubkey).equals(ENV.verifier!.publicKey.toBuffer())) {
    throw new TxError(
      "Verifier mismatch",
      "The Flume market's verifier is not DEVNET_SANDBOX_VERIFIER_SECRET_KEY's public key, so the arena human cannot register a pass.",
    );
  }
  const att = attest(ENV.verifier!, ENV.human.publicKey, nullifier);
  const { sig } = await sendTx(
    [ENV.human],
    [
      Ed25519Program.createInstructionWithPublicKey({
        publicKey: ENV.verifier!.publicKey.toBytes(),
        message: Buffer.from(att.messageBase64, "base64"),
        signature: Buffer.from(att.signatureBase64, "base64"),
      }),
      registerFlumePassIx({
        program: ENV.program,
        payer: ENV.human.publicKey,
        trader: ENV.human.publicKey,
        flumeConfig: flume.flume!.config,
        nullifier,
        expiryTs: att.expiryTs,
      }),
    ],
  );
  return { pass, sig };
}

// ---------------------------------------------------------------- the run (mirrors runArenaModel)

/** mulberry32, as in the model, so a run's price path is reproducible from its seed. */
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

/** The model's `sizeArb`, on a live pool, capped at MAX_ORDER. */
function sizeArb(s: PoolState, refPrice: number, feeRate: (dir: Direction) => number) {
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
      const after = sidePrice(quoteSwap(s, dir, mid * (1 - (f - 0.02))).priceAfter);
      if (after < target) lo = mid;
      else hi = mid;
    }
    const amountIn = Math.min(Math.floor(lo), MAX_ORDER);
    if (amountIn >= USDC / 100) return { dir, amountIn };
  }
  return null;
}

/**
 * After a run, the bot and the human sell what they bought back to both pools, so a
 * run costs the wallets fees, not their USDC, and the pools drift back toward where
 * they started. Off the record: the client has already closed the stream.
 */
async function unwind(pools: Pool[], tag: string) {
  const SELL_CHUNK = 100 * USDC;
  for (const [who, trader] of [["bot", ENV.bot!], ["human", ENV.human!]] as const) {
    for (const p of pools) {
      const held = await conn.getMultipleAccountsInfo([ata(p.yesMint, trader.publicKey), ata(p.noMint, trader.publicKey)], "confirmed");
      const sells = [["yesToUsdc", tokenAmount(held[0]?.data)], ["noToUsdc", tokenAmount(held[1]?.data)]] as const;
      for (const [dir, amount] of sells) {
        for (let left = amount; left >= USDC / 100; left -= SELL_CHUNK) {
          const chunk = Math.min(left, SELL_CHUNK);
          try {
            const { sig } = await sendTx([trader], directSwapIxs(p, trader.publicKey, dir, chunk));
            console.log(`[${tag}] unwind: ${who} sold ${usd(chunk)} ${dir === "yesToUsdc" ? "YES" : "NO"} on the ${p.label} pool ${sig}`);
          } catch (e) {
            console.warn(`[${tag}] unwind: ${who} could not sell on the ${p.label} pool: ${explain(e).message}`);
            break;
          }
        }
      }
    }
  }
}

interface Run {
  id: string;
  /** Serialized SSE frames, replayed to late subscribers. */
  frames: string[];
  listeners: Set<ServerResponse>;
  done: boolean;
}

async function play(run: Run) {
  let t0 = Date.now();
  const rand = prng(Math.floor(Math.random() * 1_000_000));
  const bot = ENV.bot!;
  const human = ENV.human!;
  const sybil = ENV.sybil ?? Keypair.generate();
  let step = 0;
  let controlLoss = 0;
  let protectedLoss = 0;
  let shieldStart = 0;
  let shield = 0;
  let ref = 0.5;
  let pools: Pool[] = [];

  const emit = (action: ArenaAction, pool: ArenaTick["pool"], message: string, extra: Partial<ArenaTick> = {}) => {
    const tick: ArenaTick = {
      ts: Date.now() - t0,
      step: step++,
      action,
      pool,
      message,
      controlLpPnlUsdc: -controlLoss / USDC,
      protectedLpPnlUsdc: (shield - shieldStart - protectedLoss) / USDC,
      lpShieldUsdc: (shield - shieldStart) / USDC,
      referencePriceBps: priceToBps(ref),
      ...extra,
    };
    console.log(`[${run.id.slice(0, 8)}] ${tick.action}${tick.txSignature ? ` ${tick.txSignature}` : ""}${tick.errorName ? ` ${tick.errorName}` : ""}`);
    const frame = `event: tick\ndata: ${JSON.stringify(tick)}\n\n`;
    run.frames.push(frame);
    for (const res of run.listeners) res.write(frame);
  };
  const tx = (sig: string) => ({ txSignature: sig, solscanUrl: solscanUrl(sig) });
  /** Each beat starts at the model's time, or right away if the previous one ran over. */
  const at = (secs: number) => sleep(t0 + secs * 1000 - Date.now());
  const side = (dir: Direction) => (dir === "usdcToYes" ? "YES" : "NO");
  const affordable = (want: number, s: Snap) => {
    if (s.usdc < USDC / 100) throw new TxError("Bot out of USDC", "Fund the ARENA_BOT_KEYPAIR wallet with devnet USDC.");
    return Math.min(want, s.usdc);
  };

  try {
    const [control, flume] = await Promise.all([loadPool(ENV.controlId, false), loadPool(ENV.protectedId, true)]);
    pools = [control, flume];
    const [c0, f0] = await Promise.all([snap(control, bot.publicKey), snap(flume, bot.publicKey)]);
    shieldStart = shield = f0.shield;
    ref = c0.state.price;
    t0 = Date.now(); // the clock starts once the pools are read, so the beats keep the model's spacing
    emit(
      "RUN_STARTED",
      null,
      `Two devnet pools: plain PREDICT at ${pct(priceToBps(c0.state.price))} YES with ${usd(c0.vault)} USDC in its vault, and the Flume pool at ${pct(priceToBps(f0.state.price))} with ${usd(f0.vault)} USDC. Every order below is a real transaction.`,
    );

    const shock = async (t: number, points: number) => {
      await at(t);
      ref = Math.min(0.95, Math.max(0.05, ref + points / 100));
      emit("PRICE_SHOCK", null, `Reference price moves to ${pct(priceToBps(ref))}. Both pools are now stale.`);
    };

    const snipeControl = async (t: number) => {
      await at(t);
      const before = await snap(control, bot.publicKey);
      const arb = sizeArb(before.state, ref, () => 0.02);
      if (!arb) return emit("NO_ARBITRAGE", "CONTROL", "Control pool: the gap is inside PREDICT's 2.00% fee. No trade.");
      const amount = affordable(arb.amountIn, before);
      const { sig, slot } = await sendTx([bot], directSwapIxs(control, bot.publicKey, arb.dir, amount));
      const f = fill(arb.dir, before, await snap(control, bot.publicKey, slot), ref);
      controlLoss += f.loss;
      emit(
        "CONTROL_SNIPED",
        "CONTROL",
        `[SNIPED] Bot buys ${side(arb.dir)} with ${usd(amount)} USDC on the control pool. LPs lose ${usd(f.loss)}; none of the ${usd(amount - f.curveIn)} fee reaches them.`,
        tx(sig),
      );
    };

    const bypassProtected = async (t: number) => {
      await at(t);
      const before = await snap(flume, bot.publicKey);
      const arb = sizeArb(before.state, ref, () => 0.02);
      if (!arb) return emit("NO_ARBITRAGE", "PROTECTED", "Flume pool: the gap is inside the fee. No trade.");
      const amount = affordable(arb.amountIn, before);
      const { sig, slot } = await sendTx([bot], directSwapIxs(flume, bot.publicKey, arb.dir, amount));
      const after = await snap(flume, bot.publicKey, slot);
      protectedLoss += fill(arb.dir, before, after, ref).loss;
      shield = after.shield;
      emit(
        "BYPASS_BOT_CAPTURED",
        "PROTECTED",
        `[CAPTURED] Bot calls PREDICT directly with ${usd(amount)} USDC, skipping the router. The 1% creator fee still lands in Flume's vault: ${usd(after.creator - before.creator)} arrived, ${usd(after.shield - before.shield)} of it booked to the LP Shield on the router's next call.`,
        tx(sig),
      );
    };

    const publicProtected = async (t: number) => {
      await at(t);
      const before = await snap(flume, bot.publicKey);
      const tel = before.tel!;
      const surcharge = (dir: Direction) =>
        surchargeBps(priceToBps(before.state.routerPrice), tel.lastYesPriceBps, before.slot - tel.lastUpdateSlot, dir);
      const arb = sizeArb(before.state, ref, (dir) => 0.02 + surcharge(dir).bps / BPS);
      if (!arb) {
        return emit("NO_ARBITRAGE", "PROTECTED", "Flume pool: after the Public Channel surcharge the trade no longer pays. The bot stands down.");
      }
      const amount = affordable(arb.amountIn, before);
      const quoted = surcharge(arb.dir);
      const ix = swapPublicIx({ ...swapParams(flume, bot.publicKey, arb.dir, amount), currentYesBps: priceToBps(before.state.routerPrice) });
      const { sig, slot } = await sendTx([bot], withSwapPreamble(bot.publicKey, mints(flume), [ix]));
      const after = await snap(flume, bot.publicKey, slot);
      protectedLoss += fill(arb.dir, before, after, ref).loss;
      const added = after.shield - before.shield;
      shield = after.shield;
      if (quoted.worsensSkew) {
        emit(
          "PUBLIC_TAXED",
          "PROTECTED",
          `[TAXED] Bot buys ${side(arb.dir)} with ${usd(amount)} USDC through the Public Channel, pushing the pool further off balance. Surcharge ${pct(quoted.bps)} quoted on top of 2.00%; ${usd(added)} to the LP Shield.`,
          tx(sig),
        );
      } else {
        emit(
          "PUBLIC_REBALANCE",
          "PROTECTED",
          `[REBALANCE] Bot buys ${side(arb.dir)} with ${usd(amount)} USDC through the Public Channel, moving the pool back toward 50/50. No surcharge; ${usd(added)} of the base fee to the LP Shield.`,
          tx(sig),
        );
      }
    };

    const jitter = () => (rand() - 0.5) * 1.6;

    await shock(2, 7 + jitter());
    await snipeControl(4);
    await bypassProtected(6);

    // The human: the same 40 USDC YES order on both pools, verified on Flume.
    await at(9);
    const registered = await ensurePass(flume);
    if (registered.sig) console.log(`[${run.id.slice(0, 8)}] registered the arena human's Flume Pass: ${registered.sig}`);
    const verifiedIxs = (trader: any) =>
      withSwapPreamble(trader, mints(flume), [
        swapVerifiedIx({ ...swapParams(flume, trader, "usdcToYes", HUMAN_AMOUNT), flumePass: registered.pass }),
      ]);
    const hf0 = await snap(flume, human.publicKey);
    const verified = await sendTx([human], verifiedIxs(human.publicKey));
    const humanAt = Date.now();
    const hf1 = await snap(flume, human.publicKey, verified.slot);
    const hc0 = await snap(control, human.publicKey);
    const plain = await sendTx([human], directSwapIxs(control, human.publicKey, "usdcToYes", HUMAN_AMOUNT));
    console.log(`[${run.id.slice(0, 8)}] human's control-pool fill: ${plain.sig}`);
    const hc1 = await snap(control, human.publicKey, plain.slot);
    const fv = fill("usdcToYes", hf0, hf1, ref);
    const fc = fill("usdcToYes", hc0, hc1, ref);
    protectedLoss += fv.loss;
    controlLoss += fc.loss;
    shield = hf1.shield;
    const rebate = HUMAN_AMOUNT - (hf0.usdc - hf1.usdc);
    const effectiveFee = HUMAN_AMOUNT - fv.curveIn - rebate;
    emit(
      "HUMAN_ZERO_FEE",
      "PROTECTED",
      `[HUMAN] ${registered.sig ? "A person registers a Flume Pass, then buys" : "A person buys"} YES with ${usd(HUMAN_AMOUNT)} USDC on each pool. On the control pool they pay the full ${usd(HUMAN_AMOUNT - fc.curveIn)} fee. Verified on Flume, ${usd(rebate)} comes back in the same transaction: effective fee ${pct(Math.round((effectiveFee / HUMAN_AMOUNT) * BPS))}.`,
      tx(verified.sig),
    );

    // Same World ID again, then a fresh wallet holding the same pass.
    await at(12);
    const again = await expectRejection([human], verifiedIxs(human.publicKey), true);
    emit(
      "SYBIL_BLOCKED",
      "PROTECTED",
      `[BLOCKED] Same World ID trades again ${Math.round((Date.now() - humanAt) / 1000)} s later. Rejected: ${again.err.errorName ?? again.err.title} (${again.err.code}).`,
      { errorCode: again.err.code, errorName: again.err.errorName, ...(again.sig ? tx(again.sig) : {}) },
    );
    await at(14);
    // The bot pays the fee and the token-account rent, so the simulation runs the router even though the fresh wallet holds nothing.
    const sybilIxs = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: SWAP_COMPUTE_UNITS }),
      ...[flume.mint, flume.yesMint, flume.noMint].map((mint) =>
        spl.createAssociatedTokenAccountIdempotentInstruction(bot.publicKey, ata(mint, sybil.publicKey), sybil.publicKey, mint),
      ),
      swapVerifiedIx({ ...swapParams(flume, sybil.publicKey, "usdcToYes", HUMAN_AMOUNT), flumePass: registered.pass }),
    ];
    const mismatch = await expectRejection([bot, sybil], sybilIxs, false);
    emit(
      "SYBIL_BLOCKED",
      "PROTECTED",
      `[BLOCKED] Fresh wallet presents the same Flume Pass. Rejected in simulation: ${mismatch.err.errorName ?? mismatch.err.title} (${mismatch.err.code}). One human, one bound wallet.`,
      { errorCode: mismatch.err.code, errorName: mismatch.err.errorName },
    );

    await shock(17, 6 + jitter());
    await snipeControl(19);
    await publicProtected(21);

    await shock(24, -(9 + jitter()));
    await snipeControl(26);
    await publicProtected(28);

    await at(ARENA_DURATION_SECS);
    emit(
      "RUN_COMPLETE",
      null,
      `Run complete. Control LPs ${usd(-controlLoss)} USDC. Flume LPs ${usd(shield - shieldStart - protectedLoss)} USDC after ${usd(shield - shieldStart)} of LP Shield.`,
    );
  } catch (e) {
    const err = explain(e);
    console.error(`[${run.id.slice(0, 8)}] stopped: ${err.title}: ${err.message}`);
    if (step === 0) emit("RUN_STARTED", null, "The bot could not read the two devnet pools.");
    emit("RUN_COMPLETE", null, `Run stopped: ${err.title}. ${err.message} Figures above are up to that point.`, {
      ...(err.code !== undefined ? { errorCode: err.code } : {}),
      ...(err.errorName ? { errorName: err.errorName } : {}),
    });
  }
  if (pools.length) await unwind(pools, run.id.slice(0, 8)).catch((e) => console.warn(`unwind failed: ${explain(e).message}`));
}

// ---------------------------------------------------------------- HTTP

const runs = new Map<string, Run>();
// ponytail: one run at a time, worker-wide. The bot and human wallets are shared, so parallel runs would trip over each other's fills.
let active: Run | null = null;

const secretHash = createHash("sha256").update(ENV.secret).digest();
const authorized = (req: IncomingMessage) => {
  const got = req.headers["x-arena-secret"];
  return typeof got === "string" && timingSafeEqual(createHash("sha256").update(got).digest(), secretHash);
};

function json(res: ServerResponse, status: number, body: object) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}
const failure = (res: ServerResponse, status: number, error: string, message: string) =>
  json(res, status, { ok: false, error, code: error, message });

function start(res: ServerResponse) {
  if (active) return failure(res, 429, "ARENA_BUSY", "An attack run is already in progress. Try again in a few seconds.");
  const run: Run = { id: randomUUID(), frames: [], listeners: new Set(), done: false };
  runs.set(run.id, run);
  active = run;
  play(run).finally(() => {
    run.done = true;
    active = null;
    for (const l of run.listeners) l.end();
    run.listeners.clear();
    setTimeout(() => runs.delete(run.id), KEEP_RUN_MS).unref();
  });
  json(res, 200, { runId: run.id });
}

function stream(res: ServerResponse, runId: string | null) {
  const run = runId ? runs.get(runId) : undefined;
  if (!run) return failure(res, 404, "RUN_NOT_FOUND", "No run with this id on the worker.");
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  for (const frame of run.frames) res.write(frame);
  if (run.done) return res.end();
  run.listeners.add(res);
  const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), HEARTBEAT_MS);
  res.on("close", () => {
    clearInterval(heartbeat);
    run.listeners.delete(res);
  });
}

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://worker");
  const route = `${req.method} ${url.pathname}`;
  if (route !== "POST /api/bot-arena/start" && route !== "GET /api/bot-arena/stream") {
    return failure(res, 404, "NOT_FOUND", "Unknown route.");
  }
  if (!authorized(req)) return failure(res, 401, "UNAUTHORIZED", "Missing or wrong x-arena-secret.");
  if (route === "POST /api/bot-arena/start") return start(res);
  return stream(res, url.searchParams.get("runId"));
}).listen(ENV.port, process.env.HOST ?? "127.0.0.1", () => {
  console.log(
    `hft-arena worker on :${ENV.port}. Router ${ENV.program.toBase58()}, control market ${ENV.controlId}, Flume market ${ENV.protectedId}, bot ${ENV.bot!.publicKey.toBase58()}, human ${ENV.human!.publicKey.toBase58()}.`,
  );
});
