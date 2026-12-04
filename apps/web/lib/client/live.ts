/**
 * Everything the browser does against a live cluster: reads of the connected
 * wallet's own accounts, and the transactions it signs. Each transaction is
 * dry-run first, so an order the program would reject never opens the wallet.
 */
import { Buffer } from "buffer";
import {
  type Connection,
  Ed25519Program,
  PublicKey,
  type TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import bs58 from "bs58";
import { type ClusterConfig, PREDICT_DAO, PREDICT_PROGRAM_ID } from "@/lib/config";
import {
  FLUME_PASS_SIZE,
  type FlumePassAccount,
  PASS_WALLET_OFFSET,
  decodeFlumePass,
  lpPositionPda,
  lpShieldClaimedPda,
  tokenAmount,
} from "@/lib/flume/accounts";
import {
  DISCRIMINATORS,
  type SwapParams,
  claimLpShieldIx,
  registerFlumePassIx,
  swapPublicIx,
  swapVerifiedIx,
} from "@/lib/flume/program";
import { TxError, buildV0, explainError, explainLogs, simulateOrThrow, withSwapPreamble } from "@/lib/flume/tx";
import type { Direction } from "@/lib/pmamm";
import type { ApiError, Attestation, MarketView } from "@/lib/types";

// Solana's libraries expect Node's Buffer to exist in the browser.
if (typeof globalThis.Buffer === "undefined") globalThis.Buffer = Buffer;

export type Phase = "checking" | "signing" | "confirming";

export interface LiveCtx {
  connection: Connection;
  cfg: ClusterConfig;
  wallet: PublicKey;
  signTransaction: (tx: VersionedTransaction) => Promise<VersionedTransaction>;
  onPhase?: (phase: Phase) => void;
}

/** A non-2xx answer from one of our own API routes. */
export class ApiFailure extends Error {
  readonly code: string;
  readonly missing?: string[];
  constructor(body: Partial<ApiError>, status: number) {
    super(body.message ?? `The Flume API answered ${status}.`);
    this.code = body.error ?? "HTTP_" + status;
    this.missing = body.missing;
  }
}

export async function api<T>(url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new ApiFailure({ error: "NETWORK", message: "Could not reach the Flume API. Check your connection." }, 0);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiFailure(json, res.status);
  return json as T;
}

const pk = (v: string) => new PublicKey(v);
const programs = (cfg: ClusterConfig) => ({ flume: cfg.flumeProgramId, predict: PREDICT_PROGRAM_ID });
const mints = (m: MarketView) => ({ usdc: pk(m.collateralMint), yes: pk(m.yesMint), no: pk(m.noMint) });

function flumeProgram(cfg: ClusterConfig): PublicKey {
  if (!cfg.flumeProgramId) throw new TxError("Not configured", "No Flume program id is set for this cluster.");
  return pk(cfg.flumeProgramId);
}

async function send(
  ctx: LiveCtx,
  tx: VersionedTransaction,
  blockhash: string,
  lastValidBlockHeight: number,
  skipPreflight = false,
): Promise<string> {
  ctx.onPhase?.("signing");
  const signed = await ctx.signTransaction(tx);
  ctx.onPhase?.("confirming");
  const signature = await ctx.connection.sendRawTransaction(signed.serialize(), { maxRetries: 3, skipPreflight });
  let res;
  try {
    res = await ctx.connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  } catch {
    // The wait gave up (block height passed, socket dropped), which does not mean
    // the transaction did not land: ask the cluster before telling the user anything.
    const status = (await ctx.connection.getSignatureStatuses([signature], { searchTransactionHistory: true }).catch(() => null))
      ?.value[0];
    if (!status || (!status.err && status.confirmationStatus === "processed")) {
      const err = new TxError(
        "Not confirmed",
        "The network did not confirm it in time, and it may still land. Check the explorer before sending it again.",
      );
      err.signature = signature;
      err.cluster = ctx.cfg.cluster;
      throw err;
    }
    if (!status.err) return signature;
    res = { value: { err: status.err } };
  }
  if (res.value.err) {
    const info = await ctx.connection
      .getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 })
      .catch(() => null);
    const err =
      explainLogs(info?.meta?.logMessages, programs(ctx.cfg)) ??
      new TxError("Transaction failed", `It landed, but the program rejected it (${JSON.stringify(res.value.err)}).`);
    err.signature = signature;
    err.cluster = ctx.cfg.cluster;
    throw err;
  }
  return signature;
}

/**
 * Build, dry-run, sign, send, confirm. Returns the signature. `landRejected`
 * skips the dry-run so a doomed order is sent anyway and its rejection lands on
 * chain with a signature: only for the devnet demo of the limits.
 */
async function run(ctx: LiveCtx, instructions: TransactionInstruction[], landRejected = false): Promise<string> {
  try {
    ctx.onPhase?.("checking");
    const alt = ctx.cfg.altAddress ? pk(ctx.cfg.altAddress) : null;
    const built = await buildV0(ctx.connection, ctx.wallet, instructions, alt);
    if (!landRejected) await simulateOrThrow(ctx.connection, built.tx, programs(ctx.cfg));
    return await send(ctx, built.tx, built.blockhash, built.lastValidBlockHeight, landRejected);
  } catch (e) {
    throw explainError(e, programs(ctx.cfg));
  }
}

/** The FlumePass bound to a wallet: `memcmp` on `bound_wallet` at offset 40. */
export async function fetchPass(
  connection: Connection,
  cfg: ClusterConfig,
  wallet: PublicKey,
): Promise<{ address: string; pass: FlumePassAccount } | null> {
  const accounts = await connection.getProgramAccounts(flumeProgram(cfg), {
    commitment: "confirmed",
    filters: [{ dataSize: FLUME_PASS_SIZE }, { memcmp: { offset: PASS_WALLET_OFFSET, bytes: wallet.toBase58() } }],
  });
  if (!accounts.length) return null;
  return { address: accounts[0].pubkey.toBase58(), pass: decodeFlumePass(accounts[0].account.data) };
}

export interface Balances {
  usdc: number;
  yes: number;
  no: number;
}

export async function fetchBalances(connection: Connection, wallet: PublicKey, market: MarketView): Promise<Balances> {
  const m = mints(market);
  const infos = await connection.getMultipleAccountsInfo(
    [m.usdc, m.yes, m.no].map((mint) => getAssociatedTokenAddressSync(mint, wallet)),
    "confirmed",
  );
  return { usdc: tokenAmount(infos[0]?.data), yes: tokenAmount(infos[1]?.data), no: tokenAmount(infos[2]?.data) };
}

export interface SwapOrder {
  lane: "verified" | "public";
  dir: Direction;
  amountIn: number;
  minOutput: number;
  /** The YES price the quote was computed at. The program prices its surcharge from its own reading; this argument is not used for it. */
  currentYesBps: number;
  /** Address of the trader's FlumePass; required on the Verified Channel. */
  flumePass?: string | null;
  /** Devnet demo: send without the dry-run so the program's rejection lands on chain. */
  landRejected?: boolean;
}

export function swap(ctx: LiveCtx, market: MarketView, o: SwapOrder): Promise<string> {
  const m = mints(market);
  const p: SwapParams = {
    program: flumeProgram(ctx.cfg),
    predictProgram: pk(PREDICT_PROGRAM_ID),
    predictDao: pk(PREDICT_DAO),
    trader: ctx.wallet,
    market: pk(market.pda),
    collateralMint: m.usdc,
    yesMint: m.yes,
    noMint: m.no,
    marketVault: pk(market.marketVault),
    direction: o.dir,
    amountIn: Math.floor(o.amountIn),
    minOutput: Math.floor(o.minOutput),
  };
  if (o.lane === "verified" && !o.flumePass) {
    return Promise.reject(new TxError("No Flume Pass", "This wallet has no Flume Pass. Verify first, or use the Public Channel."));
  }
  const ix =
    o.lane === "verified"
      ? swapVerifiedIx({ ...p, flumePass: pk(o.flumePass!) })
      : swapPublicIx({ ...p, currentYesBps: o.currentYesBps });
  const landRejected = Boolean(o.landRejected) && ctx.cfg.cluster === "devnet";
  return run(ctx, withSwapPreamble(ctx.wallet, m, [ix]), landRejected);
}

/** Refuse to sign anything from the relayer that is not exactly a pass registration. */
function assertRegistrationOnly(tx: VersionedTransaction, program: PublicKey, wallet: PublicKey) {
  const keys = tx.message.staticAccountKeys;
  const ixs = tx.message.compiledInstructions;
  const ok =
    tx.message.addressTableLookups.length === 0 &&
    ixs.length === 2 &&
    keys[ixs[0].programIdIndex].equals(Ed25519Program.programId) &&
    keys[ixs[1].programIdIndex].equals(program) &&
    Buffer.from(ixs[1].data.subarray(0, 8)).toString("hex") === DISCRIMINATORS.register_flume_pass &&
    !keys[0].equals(wallet);
  if (!ok) {
    throw new TxError(
      "Unexpected transaction",
      "The relayer returned something other than a Flume Pass registration. Nothing was signed.",
    );
  }
}

/**
 * Register the attested World ID as a FlumePass bound to this wallet.
 * By default the relayer pays; with `selfPay` the trader funds the rent.
 * Throws ApiFailure (code RELAYER_PAUSED) when the relayer cannot sponsor it.
 */
export async function registerPass(
  ctx: LiveCtx,
  market: MarketView,
  att: Attestation,
  selfPay = false,
): Promise<string> {
  const program = flumeProgram(ctx.cfg);
  if (!market.router) throw new TxError("No router", "This market is not wrapped by Flume.");
  if (selfPay) {
    return run(ctx, [
      Ed25519Program.createInstructionWithPublicKey({
        publicKey: bs58.decode(att.verifierPubkey),
        message: Buffer.from(att.messageBase64, "base64"),
        signature: Buffer.from(att.signatureBase64, "base64"),
      }),
      registerFlumePassIx({
        program,
        payer: ctx.wallet,
        trader: ctx.wallet,
        flumeConfig: pk(market.router.flumeConfig),
        nullifier: Buffer.from(att.nullifierHashHex, "hex"),
        expiryTs: att.expiryTs,
      }),
    ]);
  }
  ctx.onPhase?.("checking");
  const built = await api<{ serializedTxBase64: string; blockhash: string; lastValidBlockHeight: number }>(
    "/api/relayer/register",
    {
      cluster: ctx.cfg.cluster,
      walletPubkey: ctx.wallet.toBase58(),
      flumeConfigPda: market.router.flumeConfig,
      nullifierHashHex: att.nullifierHashHex,
      expiryTs: att.expiryTs,
      messageBase64: att.messageBase64,
      signatureBase64: att.signatureBase64,
    },
  );
  try {
    const tx = VersionedTransaction.deserialize(Buffer.from(built.serializedTxBase64, "base64"));
    assertRegistrationOnly(tx, program, ctx.wallet);
    return await send(ctx, tx, built.blockhash, built.lastValidBlockHeight);
  } catch (e) {
    throw explainError(e, programs(ctx.cfg));
  }
}

/** PREDICT's own client, loaded only on the screens that need its instruction builders. */
async function predict(connection: Connection, market: MarketView) {
  const { PmAmmClient } = await import("@pm-amm/sdk");
  return PmAmmClient.readOnly(connection, pk(PREDICT_PROGRAM_ID), pk(market.collateralMint));
}

export interface LpView {
  /** I80F48 shares as a float; only meaningful against the pool total. */
  shares: number;
  /** This wallet's fraction of the pool, 0 to 1. */
  poolShare: number;
  deposited: number;
  /** Residual tokens accrued and not yet claimed; null where not tracked. */
  pendingYes: number | null;
  pendingNo: number | null;
  /** USDC already paid by `claim_lp_shield`; true when claimed on chain (amount unknown). */
  shieldClaimed: number | boolean | null;
}

export async function fetchLp(
  connection: Connection,
  cfg: ClusterConfig,
  wallet: PublicKey,
  market: MarketView,
): Promise<LpView | null> {
  const marketPk = pk(market.pda);
  const [pos, claimed, mkt] = await connection.getMultipleAccountsInfo(
    [
      lpPositionPda(pk(PREDICT_PROGRAM_ID), marketPk, wallet),
      lpShieldClaimedPda(flumeProgram(cfg), marketPk, wallet),
      marketPk,
    ],
    "confirmed",
  );
  if (!pos || !mkt) return null;
  const [{ i80f48ToNumber }, client] = await Promise.all([import("@pm-amm/sdk/math"), predict(connection, market)]);
  const coder = client.program.coder.accounts;
  const p = coder.decode("lpPosition", pos.data);
  const m = coder.decode("market", mkt.data);
  const shares = i80f48ToNumber(p.shares);
  const total = i80f48ToNumber(m.totalLpShares);
  const pending = (cum: unknown, checkpoint: unknown, excess: { toString(): string }) =>
    Math.max(0, (i80f48ToNumber(cum as bigint) - i80f48ToNumber(checkpoint as bigint)) * shares) + Number(excess.toString());
  return {
    shares,
    poolShare: total > 0 ? shares / total : 0,
    deposited: Number(p.collateralDeposited.toString()),
    pendingYes: pending(m.cumYesPerShare, p.yesPerShareCheckpoint, p.excessYes),
    pendingNo: pending(m.cumNoPerShare, p.noPerShareCheckpoint, p.excessNo),
    shieldClaimed: Boolean(claimed),
  };
}

export async function lpDeposit(ctx: LiveCtx, market: MarketView, amount: number): Promise<string> {
  const client = await predict(ctx.connection, market);
  const m = mints(market);
  const ix = await client.ix.depositLiquidity({
    signer: ctx.wallet,
    market: pk(market.pda),
    amount: Math.floor(amount),
    collateralMint: m.usdc,
  });
  return run(ctx, withSwapPreamble(ctx.wallet, m, [ix]));
}

export type ClaimStep = "residuals" | "winnings" | "shield";

/**
 * One post-resolution claim. `winningTokens` is the wallet's balance of the
 * winning outcome token: PREDICT's `claim_winnings` takes an explicit amount.
 */
export async function claim(ctx: LiveCtx, market: MarketView, step: ClaimStep, winningTokens = 0): Promise<string> {
  const m = mints(market);
  const marketPk = pk(market.pda);
  if (step === "shield") {
    return run(ctx, [
      createAssociatedTokenAccountIdempotentInstruction(
        ctx.wallet,
        getAssociatedTokenAddressSync(m.usdc, ctx.wallet),
        ctx.wallet,
        m.usdc,
      ),
      claimLpShieldIx({
        program: flumeProgram(ctx.cfg),
        predictProgram: pk(PREDICT_PROGRAM_ID),
        lpOwner: ctx.wallet,
        market: marketPk,
        collateralMint: m.usdc,
      }),
    ]);
  }
  const client = await predict(ctx.connection, market);
  if (step === "winnings" && winningTokens <= 0) {
    throw new TxError("Nothing to claim", "This wallet holds none of the winning outcome token.");
  }
  const ix =
    step === "residuals"
      ? await client.ix.claimLpResiduals({ signer: ctx.wallet, market: marketPk })
      : await client.ix.claimWinnings({
          signer: ctx.wallet,
          market: marketPk,
          amount: Math.floor(winningTokens),
          collateralMint: m.usdc,
        });
  return run(ctx, withSwapPreamble(ctx.wallet, m, [ix]));
}
