/**
 * flume_router in LiteSVM, against a stand-in for PREDICT (tests/mock_predict).
 *
 * The four instructions the web client sends are built by the client's own
 * builders (apps/web/lib/flume/program.ts), wrapped the way the client wraps
 * them, and what they leave on chain is read back with the client's decoders
 * and compared with the client's own fee quotes. Admin instructions come from
 * scripts/admin.ts, the same code the admin runs, built on the emitted IDL.
 *
 * Run: `anchor build`, then `npm test` (which builds the stand-in first).
 * The stand-in has PREDICT's interface, layouts and fee rule but not its
 * curve, so nothing here proves behaviour against PREDICT's real bytecode.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { getTransactionDecoder } from "@solana/kit";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";

import { PREDICT_DAO as PREDICT_DAO_ADDRESS } from "../apps/web/lib/config.ts";
import {
  FLUME_CONFIG_SIZE,
  FLUME_PASS_SIZE,
  FLUME_TELEMETRY_SIZE,
  PASS_WALLET_OFFSET,
  authoritySignerPda,
  decodeFlumeConfig,
  decodeFlumePass,
  decodeTelemetry,
  flumeConfigPda,
  flumePassPda,
  lpPositionPda,
  lpShieldClaimedPda,
  shieldSnapshotPda,
  telemetryPda,
  tokenAmount,
} from "../apps/web/lib/flume/accounts.ts";
import {
  DEFAULT_ROUTER_CONFIG,
  creatorShare,
  priceToBps,
  quotePublic,
  quoteVerified,
  splitCreatorFee,
  splitSurcharge,
} from "../apps/web/lib/flume/fees.ts";
import {
  DISCRIMINATORS,
  FLUME_ERRORS,
  claimLpShieldIx,
  registerFlumePassIx,
  registrationMessage,
  swapPublicIx,
  swapVerifiedIx,
} from "../apps/web/lib/flume/program.ts";
import { withSwapPreamble } from "../apps/web/lib/flume/tx.ts";
import { poolState } from "../apps/web/lib/pmamm.ts";
import {
  PREDICT,
  PROGRAM as ROUTER,
  UPGRADEABLE_LOADER,
  createMarketIxs as adminCreateMarketIxs,
  fundSurplusIx,
  idl as routerIdl,
  idlIx,
  marketAddresses,
  closeOutIx,
  resolveIx as adminResolveIx,
  routerIx,
  withdrawTreasuryIx,
} from "../scripts/admin.ts";

// The client's own copies of these packages, so a PublicKey here is a PublicKey there.
const webRequire = createRequire(new URL("../apps/web/package.json", import.meta.url));
const {
  ComputeBudgetProgram,
  Ed25519Program,
  Keypair,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} = webRequire("@solana/web3.js");
const spl = webRequire("@solana/spl-token");
const anchor = webRequire("@anchor-lang/core");
const nacl = webRequire("tweetnacl");

// ---------------------------------------------------------------- artifacts

const file = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
function artifact(path: string, how: string): Buffer {
  if (!existsSync(file(path))) throw new Error(`${path} is missing: ${how}`);
  return readFileSync(file(path));
}
// Read on first use, so the interface checks below run from the IDL alone.
const routerSo = () => artifact("target/deploy/flume_router.so", "run `anchor build`");
const mockSo = () => artifact("target/mock/mock_predict.so", "run `npm run build:mock`");
const predictIdl = JSON.parse(
  artifact("apps/web/node_modules/@pm-amm/sdk/src/idl/pm_amm.json", "run `npm install` in apps/web").toString(),
);

const PREDICT_DAO = new PublicKey(PREDICT_DAO_ADDRESS);

const USDC = 1_000_000;
const NOW = 1_800_000_000;
const END_TS = NOW + 30 * 86_400;
const MARKET_ID = 7n;
/** Lamports handed to the authority PDA to pay PREDICT's account rent; the rest comes back. */
const SEED_RENT = 100_000_000;

// ---------------------------------------------------------------- IDL helpers

const predictCoder = new anchor.BorshInstructionCoder(predictIdl);
const predictAccounts = new anchor.BorshAccountsCoder(predictIdl);
const bn = (n: number | bigint) => new anchor.BN(n.toString());

/** An instruction for PREDICT, built from PREDICT's own IDL. */
const predictIx = (name: string, args: object, accounts: Record<string, any>) =>
  idlIx(predictIdl, predictCoder, name, args, accounts);

const WIDTHS: Record<string, number> = { pubkey: 32, u128: 16, i128: 16, u64: 8, i64: 8, u32: 4, u16: 2, u8: 1, bool: 1 };
function widthOf(type: any): number {
  if (typeof type === "string" && WIDTHS[type]) return WIDTHS[type];
  if (type?.array) return widthOf(type.array[0]) * type.array[1];
  throw new Error(`unsized IDL type ${JSON.stringify(type)}`);
}
/** Byte layout of an Anchor account: 8-byte discriminator, then the fields in order. */
function layout(idl: any, name: string) {
  const def = idl.types.find((t: any) => t.name === name);
  assert.ok(def, `the ${idl.metadata.name} IDL has no type ${name}`);
  const offsets: Record<string, number> = {};
  const widths: Record<string, number> = {};
  let size = 8;
  for (const field of def.type.fields) {
    offsets[field.name] = size;
    widths[field.name] = widthOf(field.type);
    size += widths[field.name];
  }
  return { size, offsets, widths };
}

// ---------------------------------------------------------------- the world

const addr = (key: any) => key.toBase58();
const ata = (mint: any, owner: any) => spl.getAssociatedTokenAddressSync(mint, owner, true);
/** A fixed 32-byte id, used as a World ID nullifier. */
const id = (label: string) => createHash("sha256").update(label).digest();

type World = ReturnType<typeof bareWorld>;

const dataOf = (w: World, key: any): Uint8Array | null => {
  const account = w.svm.getAccount(addr(key));
  return account.exists ? account.data : null;
};
const now = (w: World) => Number(w.svm.getClock().unixTimestamp);
const slot = (w: World) => Number(w.svm.getClock().slot);
function advance(w: World, seconds: number, slots = seconds * 2) {
  const clock = w.svm.getClock();
  clock.unixTimestamp += BigInt(seconds);
  clock.slot += BigInt(slots);
  w.svm.setClock(clock);
}

function setAccount(w: World, key: any, owner: any, data: Uint8Array, executable = false) {
  w.svm.setAccount({
    address: addr(key),
    programAddress: addr(owner),
    data,
    executable,
    lamports: w.svm.minimumBalanceForRentExemption(BigInt(data.length)),
    space: BigInt(data.length),
  } as any);
}

/** Header of an upgradeable loader ProgramData account: deployed at slot 0, upgradable by `authority`. */
function programDataHeader(authority: any): Buffer {
  const header = Buffer.alloc(45);
  header.writeUInt32LE(3, 0);
  header[12] = 1;
  authority.toBuffer().copy(header, 13);
  return header;
}

function submit(w: World, ixs: any[], signers: any[]) {
  const message = new TransactionMessage({
    payerKey: signers[0].publicKey,
    recentBlockhash: w.svm.latestBlockhash(),
    instructions: ixs,
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign(signers);
  const result = w.svm.sendTransaction(getTransactionDecoder().decode(tx.serialize()));
  w.svm.expireBlockhash(); // so a repeated transaction is a new transaction
  return result;
}

/** Send a transaction that must succeed. */
function send(w: World, ixs: any[], signers: any[]) {
  const result = submit(w, ixs, signers);
  if (result instanceof FailedTransactionMetadata) assert.fail(`transaction failed: ${result.toString()}`);
  return result;
}

/** Send a transaction that must fail; returns its custom error code (null if none) and its logs. */
function reject(w: World, ixs: any[], signers: any[]) {
  const result = submit(w, ixs, signers);
  assert.ok(result instanceof FailedTransactionMetadata, "the transaction should have failed");
  const outer: any = result.err();
  const inner = typeof outer?.err === "function" ? outer.err() : null;
  const code: number | null = inner !== null && typeof inner === "object" && "code" in inner ? inner.code : null;
  return { code, logs: result.meta().logs().join("\n"), text: result.toString() };
}

/** Send a transaction that must fail with this FlumeError, raised by the router itself. */
function rejectsWith(w: World, ixs: any[], signers: any[], code: number) {
  const failure = reject(w, ixs, signers);
  assert.equal(failure.code, code, failure.text);
  assert.match(failure.logs, new RegExp(`Error Code: ${FLUME_ERRORS[code].name}\\. Error Number: ${code}\\.`), failure.text);
}

/** Programs, a USDC stand-in and the addresses of market 7. No market yet. */
function bareWorld() {
  const svm = new LiteSVM();
  const clock = svm.getClock();
  clock.unixTimestamp = BigInt(NOW);
  svm.setClock(clock);

  const admin = Keypair.generate(); // the router's upgrade authority
  const relayer = Keypair.generate();
  const verifier = Keypair.generate();
  const usdcMint = Keypair.generate();
  for (const key of [admin, relayer]) svm.airdrop(addr(key.publicKey), 100_000_000_000n as any);

  const usdc = usdcMint.publicKey;
  const w = { svm, admin, relayer, verifier, usdc, ...marketAddresses(MARKET_ID, usdc) };

  // The router as an upgradeable program whose upgrade authority is `admin`.
  setAccount(w, w.programData, UPGRADEABLE_LOADER, Buffer.concat([programDataHeader(admin.publicKey), routerSo()]));
  const programAccount = Buffer.alloc(36);
  programAccount.writeUInt32LE(2, 0);
  w.programData.toBuffer().copy(programAccount, 4);
  setAccount(w, ROUTER, UPGRADEABLE_LOADER, programAccount, true);
  svm.addProgram(addr(PREDICT), mockSo());

  send(
    w,
    [
      SystemProgram.createAccount({
        fromPubkey: admin.publicKey,
        newAccountPubkey: usdc,
        lamports: Number(svm.minimumBalanceForRentExemption(BigInt(spl.MINT_SIZE))),
        space: spl.MINT_SIZE,
        programId: spl.TOKEN_PROGRAM_ID,
      }),
      spl.createInitializeMint2Instruction(usdc, 6, admin.publicKey, null),
      // PREDICT's DAO already has its fee account on a real cluster.
      spl.createAssociatedTokenAccountIdempotentInstruction(admin.publicKey, ata(usdc, PREDICT_DAO), PREDICT_DAO, usdc),
    ],
    [admin, usdcMint],
  );
  return w;
}

function giveUsdc(w: World, owner: any, amount: number) {
  const account = ata(w.usdc, owner);
  send(
    w,
    [
      spl.createAssociatedTokenAccountIdempotentInstruction(w.admin.publicKey, account, owner, w.usdc),
      spl.createMintToInstruction(w.usdc, account, w.admin.publicKey, amount),
    ],
    [w.admin],
  );
}

/** A funded wallet. */
function wallet(w: World, usdc = 0) {
  const key = Keypair.generate();
  w.svm.airdrop(addr(key.publicKey), 10_000_000_000n as any);
  if (usdc > 0) giveUsdc(w, key.publicKey, usdc);
  return key;
}

const usdcAt = (w: World, owner: any) => tokenAmount(dataOf(w, ata(w.usdc, owner)));
const tokensAt = (w: World, mint: any, owner: any) => tokenAmount(dataOf(w, ata(mint, owner)));
const vaultBalance = (w: World) => tokenAmount(dataOf(w, w.vault));
const config = (w: World) => decodeFlumeConfig(dataOf(w, w.config)!);
const telemetry = (w: World) => decodeTelemetry(dataOf(w, w.telemetry)!);

const createMarketIxs = (w: World, admin: any, overrides?: Record<string, any>) =>
  adminCreateMarketIxs(
    admin,
    w.usdc,
    {
      marketId: MARKET_ID,
      endTs: END_TS,
      name: "Will it rain?",
      initialPriceBps: 5000,
      verifier: w.verifier.publicKey,
      seedRentLamports: SEED_RENT,
    },
    overrides,
  );

// PREDICT state, read with PREDICT's own IDL.
const readMarket = (w: World) => predictAccounts.decode("Market", Buffer.from(dataOf(w, w.market)!));
const readLpPosition = (w: World, owner: any) =>
  predictAccounts.decode("LpPosition", Buffer.from(dataOf(w, lpPositionPda(PREDICT, w.market, owner))!));

/** Overwrite one integer field of a PREDICT account, at the offset PREDICT's IDL gives it. */
function poke(w: World, key: any, type: string, field: string, value: bigint) {
  const account = w.svm.getAccount(addr(key));
  assert.ok(account.exists);
  const { offsets, widths } = layout(predictIdl, type);
  const data = Buffer.from(account.data);
  for (let i = 0; i < widths[field]; i++) data[offsets[field] + i] = Number((value >> BigInt(8 * i)) & 0xffn);
  w.svm.setAccount({ ...account, data } as any);
}

const L_ZERO = BigInt(USDC) << 48n; // L_0 = 1 USDC, so a 100 USDC order visibly moves the price
/** Reserve gap, in PREDICT's 48-bit fixed point, that shifts the pool's z-score by `dz`. */
function reserveGap(w: World, dz: number): bigint {
  const m = readMarket(w);
  const seconds = Math.max(m.end_ts.toNumber() - m.last_accrual_ts.toNumber(), 1);
  return BigInt(Math.round(dz * Number(L_ZERO) * Math.sqrt(seconds)));
}
/** Put the pool at YES price Φ(z), as trades made directly on PREDICT would. */
function setPrice(w: World, z: number) {
  const base = L_ZERO * 10_000n;
  const gap = reserveGap(w, Math.abs(z));
  poke(w, w.market, "Market", "l_zero", L_ZERO);
  poke(w, w.market, "Market", "reserve_yes", z < 0 ? base + gap : base);
  poke(w, w.market, "Market", "reserve_no", z < 0 ? base : base + gap);
}
/** Move the pool's z-score up by `dz` without going through the router. */
function nudgePrice(w: World, dz: number) {
  poke(w, w.market, "Market", "reserve_no", BigInt(readMarket(w).reserve_no.toString()) + reserveGap(w, dz));
}

/** The pool as the web client sees it. */
function clientPool(w: World) {
  const m = readMarket(w);
  const fixed = (v: any) => Number(BigInt(v.toString())) / 2 ** 48;
  return poolState(
    {
      lZero: fixed(m.l_zero),
      reserveYes: fixed(m.reserve_yes),
      reserveNo: fixed(m.reserve_no),
      endTs: m.end_ts.toNumber(),
      lastAccrualTs: m.last_accrual_ts.toNumber(),
      resolved: m.resolved,
      winningSide: m.winning_side,
    },
    now(w),
  );
}
const clientPriceBps = (w: World) => priceToBps(clientPool(w).routerPrice);

function addLiquidity(w: World, lp: any, amount: number) {
  send(
    w,
    [
      predictIx(
        "deposit_liquidity",
        { amount: bn(amount) },
        {
          signer: lp.publicKey,
          market: w.market,
          collateral_mint: w.usdc,
          vault: w.marketVault,
          user_collateral: ata(w.usdc, lp.publicKey),
          lp_position: lpPositionPda(PREDICT, w.market, lp.publicKey),
        },
      ),
    ],
    [lp],
  );
}

/** A market wrapped by the router, with two LPs and a pool priced at 50%. */
function world() {
  const w = bareWorld();
  send(w, createMarketIxs(w, w.admin.publicKey), [w.admin]);
  const lpA = wallet(w, 700 * USDC);
  const lpB = wallet(w, 333 * USDC);
  addLiquidity(w, lpA, 700 * USDC);
  addLiquidity(w, lpB, 333 * USDC);
  setPrice(w, 0);
  return Object.assign(w, { lpA, lpB });
}
type Market = ReturnType<typeof world>;

// ---------------------------------------------------------------- client-shaped transactions

/** `request_rebind`'s message: the registration layout under its own prefix. */
const rebindMessage = (walletKey: any, nullifier: Uint8Array, expiryTs: number) =>
  Buffer.concat([Buffer.from("FLUME_REBIND"), registrationMessage(walletKey, nullifier, expiryTs).subarray(12)]);

function attestationIx(
  w: World,
  walletKey: any,
  nullifier: Uint8Array,
  expiryTs: number,
  signer = w.verifier,
  build = registrationMessage,
) {
  const message = build(walletKey, nullifier, expiryTs);
  return Ed25519Program.createInstructionWithPublicKey({
    publicKey: signer.publicKey.toBytes(),
    message,
    signature: nacl.sign.detached(message, signer.secretKey),
  });
}

/** The client's registration transaction: the attestation, then `register_flume_pass`. */
function registerIxs(
  w: World,
  trader: any,
  nullifier: Uint8Array,
  o: { payer?: any; expiryTs?: number; signer?: any; attestedWallet?: any; attestedNullifier?: Uint8Array } = {},
) {
  const expiryTs = o.expiryTs ?? now(w) + 60;
  return [
    attestationIx(w, o.attestedWallet ?? trader, o.attestedNullifier ?? nullifier, expiryTs, o.signer ?? w.verifier),
    registerFlumePassIx({
      program: ROUTER,
      payer: o.payer ?? w.relayer.publicKey,
      trader,
      flumeConfig: w.config,
      nullifier,
      expiryTs,
    }),
  ];
}

interface Human {
  key: any;
  nullifier: Uint8Array;
  pass: any;
}
/** A wallet with a FlumePass, registered through the relayer. */
function human(w: World, usdc: number, label = "human"): Human {
  const key = wallet(w, usdc);
  const nullifier = id(label);
  send(w, registerIxs(w, key.publicKey, nullifier), [w.relayer, key]);
  return { key, nullifier, pass: flumePassPda(ROUTER, nullifier) };
}
const passOf = (w: World, h: Human) => decodeFlumePass(dataOf(w, h.pass)!);

const swapParams = (w: World, trader: any, direction: any, amountIn: number) => ({
  program: ROUTER,
  predictProgram: PREDICT,
  predictDao: PREDICT_DAO,
  trader,
  market: w.market,
  collateralMint: w.usdc,
  yesMint: w.yesMint,
  noMint: w.noMint,
  marketVault: w.marketVault,
  direction,
  amountIn,
  minOutput: 0,
});
/** What the client puts around every swap: compute budget and the trader's three token accounts. */
const asClientSwap = (w: World, trader: any, ix: any) =>
  withSwapPreamble(trader, { usdc: w.usdc, yes: w.yesMint, no: w.noMint }, [ix]);
const verifiedIxs = (w: World, h: Human, direction: any, amountIn: number, signer = h.key.publicKey) =>
  asClientSwap(w, signer, swapVerifiedIx({ ...swapParams(w, signer, direction, amountIn), flumePass: h.pass }));
const publicIxs = (w: World, trader: any, direction: any, amountIn: number, currentYesBps = clientPriceBps(w)) =>
  asClientSwap(w, trader, swapPublicIx({ ...swapParams(w, trader, direction, amountIn), currentYesBps }));

/** A swap sent straight to PREDICT, skipping the router. */
function directSwapIxs(w: World, trader: any, direction: string, amountIn: number) {
  return asClientSwap(
    w,
    trader,
    predictIx(
      "swap",
      { direction: { [direction[0].toUpperCase() + direction.slice(1)]: {} }, amount_in: bn(amountIn), min_output: bn(0) },
      {
        signer: trader,
        market: w.market,
        collateral_mint: w.usdc,
        yes_mint: w.yesMint,
        no_mint: w.noMint,
        vault: w.marketVault,
        user_collateral: ata(w.usdc, trader),
        user_yes: ata(w.yesMint, trader),
        user_no: ata(w.noMint, trader),
        dao_usdc: ata(w.usdc, PREDICT_DAO),
        creator_usdc: w.vault,
      },
    ),
  );
}

const claimIx = (w: World, lpOwner: any) =>
  claimLpShieldIx({ program: ROUTER, predictProgram: PREDICT, lpOwner, market: w.market, collateralMint: w.usdc });

function fundSurplus(w: World, amount: number) {
  const funder = wallet(w, amount);
  send(w, [fundSurplusIx(funder.publicKey, w.usdc, MARKET_ID, amount)], [funder]);
}

const resolveIx = (w: World, admin: any, winningSide: number) => adminResolveIx(admin, w.usdc, MARKET_ID, winningSide);
function resolve(w: World, winningSide = 1) {
  advance(w, END_TS - now(w));
  send(w, [resolveIx(w, w.admin.publicKey, winningSide)], [w.admin]);
}

/** What the client would quote for this verified order right now. */
const verifiedQuote = (w: World, h: Human, direction: any, amount: number) =>
  quoteVerified(
    clientPool(w),
    config(w),
    passOf(w, h),
    direction,
    amount,
    now(w),
    vaultBalance(w) - config(w).trackedVaultBalance,
  );

/** A verified USDC buy, checked against the client's quote. Returns that quote. */
function verifiedBuy(w: World, h: Human, amount: number, direction: any = "usdcToYes") {
  const quote = verifiedQuote(w, h, direction, amount);
  assert.equal(quote.block, null);
  const before = { pass: passOf(w, h), telemetry: telemetry(w), usdc: usdcAt(w, h.key.publicKey) };
  send(w, verifiedIxs(w, h, direction, amount), [h.key]);
  const rebate = quote.baseRebate + quote.boost;
  const pass = passOf(w, h);
  const counters = telemetry(w);
  assert.equal(before.usdc - usdcAt(w, h.key.publicKey), amount - rebate, "the trader pays amount_in less the quoted rebate");
  assert.equal(pass.totalFeesSaved - before.pass.totalFeesSaved, rebate);
  assert.equal(pass.totalTrades, before.pass.totalTrades + 1);
  assert.equal(pass.lastTradeTs, now(w));
  assert.equal(counters.humanRebatesPaid - before.telemetry.humanRebatesPaid, rebate);
  assert.equal(counters.humanVolume - before.telemetry.humanVolume, amount);
  assert.equal(counters.humanTxCount, before.telemetry.humanTxCount + 1);
  assert.equal(counters.lastYesPriceBps, clientPriceBps(w), "telemetry holds the price the client computes");
  assert.equal(counters.lastUpdateSlot, slot(w));
  assert.equal(config(w).trackedVaultBalance, vaultBalance(w), "the tracked balance equals the vault");
  return quote;
}

/** A public USDC buy with nothing unbooked in the vault, checked against the client's quote. Returns that quote. */
function publicBuy(w: World, trader: any, direction: "usdcToYes" | "usdcToNo", amount: number, claimedYesBps?: number) {
  const quote = quotePublic(clientPool(w), telemetry(w), direction, amount, slot(w));
  const mint = direction === "usdcToYes" ? w.yesMint : w.noMint;
  const before = {
    config: config(w),
    telemetry: telemetry(w),
    vault: vaultBalance(w),
    usdc: usdcAt(w, trader.publicKey),
    tokens: tokensAt(w, mint, trader.publicKey),
  };
  send(w, publicIxs(w, trader.publicKey, direction, amount, claimedYesBps), [trader]);
  const after = config(w);
  const creatorFee = creatorShare(quote.predictFee);
  const surcharge = splitSurcharge(quote.surchargeAmount);
  const fee = splitCreatorFee(creatorFee);
  assert.equal(before.usdc - usdcAt(w, trader.publicKey), amount, "the trader pays exactly amount_in");
  assert.equal(
    tokensAt(w, mint, trader.publicKey) - before.tokens,
    quote.netAmountIn - quote.predictFee,
    "PREDICT received amount_in less the surcharge",
  );
  assert.equal(vaultBalance(w) - before.vault, quote.surchargeAmount + creatorFee);
  assert.equal(after.lpShieldPool - before.config.lpShieldPool, surcharge.shield + fee.shield);
  assert.equal(after.protocolTreasuryAccrued - before.config.protocolTreasuryAccrued, surcharge.treasury);
  assert.equal(after.humanRebateSurplus - before.config.humanRebateSurplus, fee.surplus);
  assert.equal(after.trackedVaultBalance, vaultBalance(w), "the tracked balance equals the vault");
  const counters = telemetry(w);
  assert.equal(counters.publicVolume - before.telemetry.publicVolume, amount);
  assert.equal(counters.publicTxCount, before.telemetry.publicTxCount + 1);
  assert.equal(counters.lastYesPriceBps, clientPriceBps(w), "telemetry holds the price the client computes");
  assert.equal(counters.lastUpdateSlot, slot(w));
  return quote;
}

/** Everything in the vault is booked to exactly one of the three pools. */
function assertVaultBooked(w: World) {
  const c = config(w);
  assert.equal(vaultBalance(w), c.trackedVaultBalance);
  assert.equal(vaultBalance(w), c.lpShieldPool + c.humanRebateSurplus + c.protocolTreasuryAccrued);
}

// ================================================================ interface

test("the IDL is the interface the web client encodes: discriminators, account order, flags, argument bytes", () => {
  for (const [name, hex] of Object.entries(DISCRIMINATORS)) {
    const def = routerIdl.instructions.find((i: any) => i.name === name);
    assert.ok(def, `the IDL has no ${name}`);
    assert.equal(Buffer.from(def.discriminator).toString("hex"), hex, name);
  }

  const key = () => Keypair.generate().publicKey;
  const [trader, payer, market, usdc, yesMint, noMint, marketVault] = [key(), key(), key(), key(), key(), key(), key()];
  const nullifier = id("layout");
  const flumeConfig = flumeConfigPda(ROUTER, market);
  const authority = authoritySignerPda(ROUTER, flumeConfig);
  const flumePass = flumePassPda(ROUTER, nullifier);

  /** Same program, same accounts in the same order with the same flags, same bytes. */
  const same = (name: string, client: any, fromIdl: any) => {
    const names = routerIdl.instructions.find((i: any) => i.name === name).accounts.map((a: any) => a.name);
    const flat = (ix: any) =>
      ix.keys.map(
        (k: any, i: number) => `${names[i]} ${k.pubkey.toBase58()} ${k.isWritable ? "w" : "-"}${k.isSigner ? "s" : "-"}`,
      );
    assert.equal(client.programId.toBase58(), fromIdl.programId.toBase58(), name);
    assert.deepEqual(flat(client), flat(fromIdl), `${name}: accounts`);
    assert.equal(Buffer.from(client.data).toString("hex"), Buffer.from(fromIdl.data).toString("hex"), `${name}: data`);
  };

  same(
    "register_flume_pass",
    registerFlumePassIx({ program: ROUTER, payer, trader, flumeConfig, nullifier, expiryTs: NOW + 60 }),
    routerIx(
      "register_flume_pass",
      { nullifier_hash: [...nullifier], expiry_ts: bn(NOW + 60) },
      {
        payer,
        trader,
        flume_config: flumeConfig,
        flume_pass: flumePass,
        ix_sysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
        system_program: SystemProgram.programId,
      },
    ),
  );

  const p = {
    program: ROUTER,
    predictProgram: PREDICT,
    predictDao: PREDICT_DAO,
    trader,
    market,
    collateralMint: usdc,
    yesMint,
    noMint,
    marketVault,
    direction: "noToUsdc" as const, // direction byte 3
    amountIn: 123_456_789,
    minOutput: 987_654,
  };
  const swapAccounts = {
    trader,
    flume_config: flumeConfig,
    authority_signer: authority,
    telemetry: telemetryPda(ROUTER, market),
    market,
    collateral_mint: usdc,
    yes_mint: yesMint,
    no_mint: noMint,
    market_vault: marketVault,
    trader_usdc: ata(usdc, trader),
    trader_yes: ata(yesMint, trader),
    trader_no: ata(noMint, trader),
    dao_usdc: ata(usdc, PREDICT_DAO),
    creator_usdc: ata(usdc, authority),
    predict_program: PREDICT,
    token_program: spl.TOKEN_PROGRAM_ID,
  };
  same(
    "swap_verified",
    swapVerifiedIx({ ...p, flumePass }),
    routerIx(
      "swap_verified",
      { direction: 3, amount_in: bn(p.amountIn), min_output: bn(p.minOutput) },
      { ...swapAccounts, flume_pass: flumePass },
    ),
  );
  same(
    "swap_public",
    swapPublicIx({ ...p, currentYesBps: 6123 }),
    routerIx(
      "swap_public",
      { direction: 3, amount_in: bn(p.amountIn), min_output: bn(p.minOutput), current_yes_bps: 6123 },
      swapAccounts,
    ),
  );
  same(
    "claim_lp_shield",
    claimLpShieldIx({ program: ROUTER, predictProgram: PREDICT, lpOwner: trader, market, collateralMint: usdc }),
    routerIx(
      "claim_lp_shield",
      {},
      {
        lp_owner: trader,
        flume_config: flumeConfig,
        authority_signer: authority,
        market,
        collateral_mint: usdc,
        lp_position: lpPositionPda(PREDICT, market, trader),
        snapshot: shieldSnapshotPda(ROUTER, flumeConfig),
        claimed: lpShieldClaimedPda(ROUTER, market, trader),
        creator_usdc: ata(usdc, authority),
        lp_owner_usdc: ata(usdc, trader),
        token_program: spl.TOKEN_PROGRAM_ID,
        system_program: SystemProgram.programId,
      },
    ),
  );
});

test("account sizes and the pass's wallet offset equal the client's", () => {
  assert.equal(layout(routerIdl, "FlumeConfig").size, FLUME_CONFIG_SIZE);
  assert.equal(layout(routerIdl, "FlumePass").size, FLUME_PASS_SIZE);
  assert.equal(layout(routerIdl, "FlumeTelemetry").size, FLUME_TELEMETRY_SIZE);
  assert.equal(layout(routerIdl, "LpShieldClaimed").size, 9);
  assert.equal(layout(routerIdl, "FlumePass").offsets.bound_wallet, PASS_WALLET_OFFSET);
});

test("the IDL's errors are the client's table: 14 codes, 6000 to 6013, same names", () => {
  const fromIdl = Object.fromEntries(routerIdl.errors.map((e: any) => [e.code, e.name]));
  const fromClient = Object.fromEntries(Object.entries(FLUME_ERRORS).map(([code, e]) => [code, e.name]));
  assert.deepEqual(fromIdl, fromClient);
  assert.deepEqual(Object.keys(fromIdl), Array.from({ length: 14 }, (_, i) => String(6000 + i)));
});

test("the hand-written PREDICT interface in predict.rs matches PREDICT's IDL", () => {
  const source = readFileSync(file("programs/flume_router/src/predict.rs"), "utf8");
  const constant = (name: string) => {
    const found = source.match(new RegExp(`const ${name}: [^=]+= ([^;]+);`));
    assert.ok(found, `predict.rs has no constant ${name}`);
    return JSON.parse(found[1]);
  };
  const ix = (name: string) => predictIdl.instructions.find((i: any) => i.name === name);
  const account = (name: string) => predictIdl.accounts.find((a: any) => a.name === name);

  assert.deepEqual(constant("IX_INITIALIZE_MARKET"), ix("initialize_market").discriminator);
  assert.deepEqual(constant("IX_SWAP"), ix("swap").discriminator);
  assert.deepEqual(constant("IX_RESOLVE_MARKET"), ix("resolve_market").discriminator);
  assert.deepEqual(constant("MARKET_DISCRIMINATOR"), account("Market").discriminator);
  assert.deepEqual(constant("LP_POSITION_DISCRIMINATOR"), account("LpPosition").discriminator);

  const market = layout(predictIdl, "Market").offsets;
  const fields = {
    MARKET_AUTHORITY: "authority",
    MARKET_END_TS: "end_ts",
    MARKET_L_ZERO: "l_zero",
    MARKET_RESERVE_YES: "reserve_yes",
    MARKET_RESERVE_NO: "reserve_no",
    MARKET_LAST_ACCRUAL_TS: "last_accrual_ts",
    MARKET_TOTAL_LP_SHARES: "total_lp_shares",
    MARKET_RESOLVED: "resolved",
  };
  for (const [name, field] of Object.entries(fields)) assert.equal(constant(name), market[field], name);
  assert.equal(constant("LP_SHARES"), layout(predictIdl, "LpPosition").offsets.shares);

  // Each hand-built CPI: PREDICT's writable flags, and only the first account signs.
  for (const name of ["initialize_market", "swap", "resolve_market"]) {
    const found = source.match(new RegExp(`pub fn ${name}\\([\\s\\S]*?const WRITABLE: [^=]+= ([^;]+);`));
    assert.ok(found, `predict.rs has no WRITABLE table for ${name}`);
    assert.deepEqual(JSON.parse(found[1]), ix(name).accounts.map((a: any) => Boolean(a.writable)), name);
    assert.deepEqual(
      ix(name).accounts.map((a: any) => Boolean(a.signer)),
      ix(name).accounts.map((_: any, i: number) => i === 0),
      name,
    );
  }
});

// ================================================================ create_flume_market

test("create_flume_market: only the upgrade authority; PREDICT's authority becomes the router's PDA", () => {
  const w = bareWorld();

  // 6012: someone else, with the real ProgramData account.
  const stranger = wallet(w);
  rejectsWith(w, createMarketIxs(w, stranger.publicKey), [stranger], 6012);
  // 6012: someone else, with a ProgramData account that names them but is not this program's.
  const forged = Keypair.generate().publicKey;
  setAccount(w, forged, UPGRADEABLE_LOADER, programDataHeader(stranger.publicKey));
  rejectsWith(w, createMarketIxs(w, stranger.publicKey, { program_data: forged }), [stranger], 6012);
  assert.equal(dataOf(w, w.config), null);

  const lamportsBefore = w.svm.getBalance(addr(w.admin.publicKey))!;
  send(w, createMarketIxs(w, w.admin.publicKey), [w.admin]);

  const cfg = config(w);
  assert.equal(dataOf(w, w.config)!.length, FLUME_CONFIG_SIZE);
  assert.ok(cfg.admin.equals(w.admin.publicKey));
  assert.ok(cfg.market.equals(w.market));
  assert.ok(cfg.collateralMint.equals(w.usdc));
  assert.deepEqual([...cfg.verifierPubkey], [...w.verifier.publicKey.toBytes()]);
  for (const [name, value] of Object.entries(DEFAULT_ROUTER_CONFIG)) assert.equal((cfg as any)[name], value, name);

  assert.equal(dataOf(w, w.telemetry)!.length, FLUME_TELEMETRY_SIZE);
  const counters = telemetry(w);
  assert.ok(counters.market.equals(w.market));
  assert.equal(counters.lastYesPriceBps, 5000);
  assert.equal(counters.lastUpdateSlot, slot(w));

  const market = readMarket(w);
  assert.ok(market.authority.equals(w.authority), "the creator fee of every swap goes to the router's PDA");
  assert.ok(market.collateral_mint.equals(w.usdc));
  assert.equal(market.end_ts.toNumber(), END_TS);
  assert.equal(market.initial_price_bps, 5000);
  assert.equal(Buffer.from(market.name).toString().replace(/\0+$/, ""), "Will it rain?");

  // The vault is the PDA's own USDC account, and the PDA itself is left empty.
  const vault = spl.AccountLayout.decode(Buffer.from(dataOf(w, w.vault)!));
  assert.ok(vault.owner.equals(w.authority));
  assert.ok(vault.mint.equals(w.usdc));
  assert.equal(vault.amount, 0n);
  assert.equal(w.svm.getBalance(addr(w.authority)) ?? 0n, 0n);
  const spent = lamportsBefore - w.svm.getBalance(addr(w.admin.publicKey))!;
  assert.ok(spent < BigInt(SEED_RENT) / 2n, `unspent rent comes back to the admin (spent ${spent} lamports)`);
});

// ================================================================ register_flume_pass

test("register_flume_pass: binds a nullifier to a wallet once, relayer-paid or self-paid", () => {
  const w = world();

  const viaRelayer = human(w, 0, "alice");
  const data = dataOf(w, viaRelayer.pass)!;
  assert.equal(data.length, FLUME_PASS_SIZE);
  assert.ok(Buffer.from(data.subarray(PASS_WALLET_OFFSET, PASS_WALLET_OFFSET + 32)).equals(viaRelayer.key.publicKey.toBuffer()));
  const pass = passOf(w, viaRelayer);
  assert.ok(pass.boundWallet.equals(viaRelayer.key.publicKey));
  assert.deepEqual([...pass.nullifierHash], [...viaRelayer.nullifier]);
  assert.ok(pass.pendingWallet.equals(PublicKey.default));
  assert.deepEqual(
    [pass.rebindUnlockTs, pass.lastTradeTs, pass.hourWindowVolume, pass.dayBonusClaimed, pass.totalTrades, pass.totalFeesSaved],
    [0, 0, 0, 0, 0, 0],
  );

  const selfPaid = wallet(w);
  send(w, registerIxs(w, selfPaid.publicKey, id("bob"), { payer: selfPaid.publicKey }), [selfPaid]);
  assert.ok(decodeFlumePass(dataOf(w, flumePassPda(ROUTER, id("bob")))!).boundWallet.equals(selfPaid.publicKey));

  // One human, one pass: the same nullifier cannot be registered for a second wallet.
  const second = wallet(w);
  const again = reject(w, registerIxs(w, second.publicKey, id("alice")), [w.relayer, second]);
  assert.match(again.logs, /already in use/, again.text);
  assert.ok(passOf(w, viaRelayer).boundWallet.equals(viaRelayer.key.publicKey));
});

test("register_flume_pass rejects a missing, misplaced, forged, misbound or expired attestation", () => {
  const w = world();
  const trader = wallet(w);
  const other = wallet(w);
  const nullifier = id("carol");
  const signers = [w.relayer, trader];
  const [attestation, register] = registerIxs(w, trader.publicKey, nullifier);

  // 6000: no Ed25519 instruction in front, or one that is not directly in front.
  rejectsWith(w, [register], signers, 6000);
  rejectsWith(w, [attestation, ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), register], signers, 6000);
  rejectsWith(w, [ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), register, attestation], signers, 6000);

  // 6001: a signature from a key this market does not trust.
  rejectsWith(w, registerIxs(w, trader.publicKey, nullifier, { signer: Keypair.generate() }), signers, 6001);
  // 6001: a genuine attestation sniffed from another wallet's registration.
  rejectsWith(w, registerIxs(w, trader.publicKey, nullifier, { attestedWallet: other.publicKey }), signers, 6001);
  // 6001: a genuine attestation for a different nullifier.
  rejectsWith(w, registerIxs(w, trader.publicKey, nullifier, { attestedNullifier: id("dave") }), signers, 6001);

  // 6002: a genuine attestation, one second too late.
  rejectsWith(w, registerIxs(w, trader.publicKey, nullifier, { expiryTs: now(w) - 1 }), signers, 6002);

  assert.equal(dataOf(w, flumePassPda(ROUTER, nullifier)), null);
  send(w, registerIxs(w, trader.publicKey, nullifier, { expiryTs: now(w) }), signers); // valid through its last second
});

// ================================================================ swap_verified

test("verified entry with surplus: 2% fee, 1% rebate, 1% boost, 0% effective", () => {
  const w = world();
  fundSurplus(w, 15 * USDC);
  const h = human(w, 500 * USDC);

  const quote = verifiedBuy(w, h, 100 * USDC);
  assert.deepEqual(
    [quote.predictFee, quote.baseRebate, quote.boost, quote.effectiveFeeBps],
    [2 * USDC, 1 * USDC, 1 * USDC, 0],
  );
  assert.equal(usdcAt(w, h.key.publicKey), 402 * USDC, "100 USDC order, 2 USDC back");
  assert.equal(tokensAt(w, w.yesMint, h.key.publicKey), 98 * USDC);

  const pass = passOf(w, h);
  assert.equal(pass.hourWindowVolume, 100 * USDC);
  assert.equal(pass.hourWindowStart, now(w));
  assert.equal(pass.dayBonusClaimed, 1 * USDC);
  assert.equal(pass.dayWindowStart, now(w));
  assert.equal(config(w).humanRebateSurplus, 14 * USDC);
  assert.equal(config(w).lpShieldPool, 0);
  assertVaultBooked(w);
});

test("verified entry with an empty surplus still fills, at a 1% effective fee", () => {
  const w = world();
  const h = human(w, 500 * USDC);
  assert.equal(config(w).humanRebateSurplus, 0);

  const quote = verifiedBuy(w, h, 100 * USDC);
  assert.deepEqual([quote.boost, quote.effectiveFee, quote.effectiveFeeBps, quote.boostCovered], [0, 1 * USDC, 100, false]);
  assert.equal(usdcAt(w, h.key.publicKey), 401 * USDC, "PREDICT took 2 USDC, 1 USDC came back");
  assert.equal(passOf(w, h).dayBonusClaimed, 0);
  assert.equal(passOf(w, h).totalFeesSaved, 1 * USDC);
  assert.equal(config(w).humanRebateSurplus, 0);
  assert.equal(vaultBalance(w), 0, "the creator fee went back to the trader in full");
  assertVaultBooked(w);
});

test("verified exit and YES-to-NO: the creator fee comes back, never a boost", () => {
  const w = world();
  fundSurplus(w, 15 * USDC);
  const h = human(w, 500 * USDC);
  verifiedBuy(w, h, 100 * USDC);
  advance(w, 20);

  // The stand-in pays 0.5 USDC per token: 50 YES -> 25 USDC gross, 2% fee, half of it the creator's.
  const gross = 25 * USDC;
  const fee = gross / 50;
  const rebate = creatorShare(fee);
  const before = { usdc: usdcAt(w, h.key.publicKey), surplus: config(w).humanRebateSurplus, pass: passOf(w, h) };
  send(w, verifiedIxs(w, h, "yesToUsdc", 50 * USDC), [h.key]);
  assert.equal(usdcAt(w, h.key.publicKey) - before.usdc, gross - fee + rebate, "1% effective on the way out");
  assert.equal(config(w).humanRebateSurplus, before.surplus, "no boost on an exit");
  let pass = passOf(w, h);
  assert.equal(pass.dayBonusClaimed, before.pass.dayBonusClaimed);
  assert.equal(pass.hourWindowVolume, before.pass.hourWindowVolume, "only USDC-in counts toward the hourly cap");
  assert.equal(pass.totalFeesSaved - before.pass.totalFeesSaved, rebate);
  assert.equal(pass.totalTrades, 2);
  assert.equal(telemetry(w).humanVolume, 100 * USDC + gross);
  assert.equal(telemetry(w).lastYesPriceBps, clientPriceBps(w));

  // YES -> NO moves no USDC: no fee, no rebate, still one trade under the cooldown.
  rejectsWith(w, verifiedIxs(w, h, "yesToNo", 10 * USDC), [h.key], 6003);
  advance(w, 20);
  const usdc = usdcAt(w, h.key.publicKey);
  send(w, verifiedIxs(w, h, "yesToNo", 10 * USDC), [h.key]);
  assert.equal(usdcAt(w, h.key.publicKey), usdc);
  assert.equal(tokensAt(w, w.noMint, h.key.publicKey), 10 * USDC);
  pass = passOf(w, h);
  assert.equal(pass.totalTrades, 3);
  assert.equal(telemetry(w).humanVolume, 100 * USDC + gross);
  assertVaultBooked(w);
});

test("verified limits: size cap 6005, cooldown 6003, hourly cap 6006, 5 USDC of boost per day", () => {
  const w = world();
  fundSurplus(w, 15 * USDC);
  const h = human(w, 3_000 * USDC);
  const size = config(w).humanSizeCap;
  const buy = (amount: number) => verifiedIxs(w, h, "usdcToYes", amount);

  assert.equal(verifiedQuote(w, h, "usdcToYes", size + 1).block, "sizeCap");
  rejectsWith(w, buy(size + 1), [h.key], 6005);

  // Four orders at the cap, 20 seconds apart: 1,000 USDC in the hour, the boost runs out after 5 USDC.
  const boosts: number[] = [];
  for (let i = 0; i < 4; i++) {
    if (i > 0) advance(w, 20);
    boosts.push(verifiedBuy(w, h, size).boost);
  }
  assert.deepEqual(boosts, [2_500_000, 2_500_000, 0, 0]);
  assert.equal(passOf(w, h).dayBonusClaimed, 5 * USDC);
  assert.equal(passOf(w, h).totalTrades, 4);
  assert.equal(config(w).humanRebateSurplus, 10 * USDC);

  assert.equal(verifiedQuote(w, h, "usdcToYes", USDC).block, "cooldown");
  rejectsWith(w, buy(USDC), [h.key], 6003);
  advance(w, 19);
  rejectsWith(w, buy(USDC), [h.key], 6003);
  advance(w, 1);

  // About 986 USDC still counts after 80 s of draining: 25 more is over the 1,000 cap.
  assert.equal(verifiedQuote(w, h, "usdcToYes", 25 * USDC).block, "hourlyCap");
  rejectsWith(w, buy(25 * USDC), [h.key], 6006);
  send(w, verifiedIxs(w, h, "yesToUsdc", 10 * USDC), [h.key]); // selling is not capped

  // An hour after the first order the volume window reopens; the boost window is still spent.
  advance(w, 3_600);
  assert.equal(verifiedBuy(w, h, size).boost, 0);
  assert.equal(passOf(w, h).hourWindowVolume, size);
  assert.equal(passOf(w, h).hourWindowStart, now(w));
  // A day later the boost is back.
  advance(w, 86_400);
  assert.equal(verifiedBuy(w, h, size).boost, 2_500_000);
  assert.equal(passOf(w, h).dayBonusClaimed, 2_500_000);
  assertVaultBooked(w);
});

test("a FlumePass only works for the wallet it is bound to: 6004", () => {
  const w = world();
  const h = human(w, 100 * USDC);
  const thief = wallet(w, 100 * USDC);
  rejectsWith(w, verifiedIxs(w, h, "usdcToYes", 10 * USDC, thief.publicKey), [thief], 6004);
  assert.equal(passOf(w, h).totalTrades, 0);
});

// ================================================================ swap_public

test("public channel near 50%: no surcharge, the creator fee is kept 80/20", () => {
  const w = world();
  const trader = wallet(w, 1_000 * USDC);

  const quote = publicBuy(w, trader, "usdcToYes", 100 * USDC);
  assert.equal(quote.surcharge.bps, 0);
  assert.deepEqual(
    [config(w).lpShieldPool, config(w).humanRebateSurplus, config(w).protocolTreasuryAccrued],
    [800_000, 200_000, 0],
  );

  // A sell: 40 YES -> 20 USDC gross at the stand-in's price, 0.2 USDC creator fee.
  const before = config(w);
  send(w, publicIxs(w, trader.publicKey, "yesToUsdc", 40 * USDC), [trader]);
  const fee = splitCreatorFee(creatorShare((20 * USDC) / 50));
  assert.equal(config(w).lpShieldPool - before.lpShieldPool, fee.shield);
  assert.equal(config(w).humanRebateSurplus - before.humanRebateSurplus, fee.surplus);
  assert.equal(telemetry(w).publicVolume, 120 * USDC);
  assert.equal(telemetry(w).publicTxCount, 2);
  assertVaultBooked(w);
});

test("public channel surcharge: 100 bps cap, 25 bps floor, slot velocity, split 85/15, priced on chain", () => {
  const w = world();
  const trader = wallet(w, 5_000 * USDC);
  setPrice(w, 0.2533); // about 60% YES; telemetry still holds the 50% the market opened at

  // Price ran 1,000 bps since the router last saw it: capped.
  advance(w, 60);
  assert.equal(publicBuy(w, trader, "usdcToYes", 100 * USDC).surcharge.bps, 100);
  assert.equal(config(w).protocolTreasuryAccrued, 150_000, "15% of a 1 USDC surcharge");

  // Same slot, price unchanged since the last router trade: the floor.
  assert.equal(publicBuy(w, trader, "usdcToYes", 100 * USDC).surcharge.bps, 25);

  // The price moves on PREDICT directly; within 25 slots each bp of movement costs 2.
  nudgePrice(w, 0.005);
  advance(w, 5, 10);
  let moved = Math.abs(clientPriceBps(w) - telemetry(w).lastYesPriceBps);
  assert.ok(moved > 0 && moved < 37, `moved ${moved} bps`);
  assert.equal(publicBuy(w, trader, "usdcToYes", 100 * USDC).surcharge.bps, 25 + 2 * moved);

  // After 25 slots the same movement costs half a bp each.
  nudgePrice(w, 0.005);
  advance(w, 15, 30);
  moved = Math.abs(clientPriceBps(w) - telemetry(w).lastYesPriceBps);
  assert.ok(moved > 1, `moved ${moved} bps`);
  assert.equal(publicBuy(w, trader, "usdcToYes", 100 * USDC).surcharge.bps, 25 + Math.floor(moved / 2));

  // Claiming a 50% price in the instruction changes nothing: the pool's reserves decide.
  assert.ok(clientPriceBps(w) > 5500);
  assert.ok(publicBuy(w, trader, "usdcToYes", 100 * USDC, 5000).surchargeAmount > 0);

  // Buying NO here rebalances the pool, and a sell is never surcharged.
  const treasury = config(w).protocolTreasuryAccrued;
  assert.equal(publicBuy(w, trader, "usdcToNo", 100 * USDC).surcharge.bps, 0);
  send(w, publicIxs(w, trader.publicKey, "yesToUsdc", 40 * USDC), [trader]);
  assert.equal(config(w).protocolTreasuryAccrued, treasury);

  // The mirror image: buying NO below 45%.
  setPrice(w, -0.2533);
  advance(w, 1, 3);
  assert.equal(publicBuy(w, trader, "usdcToNo", 100 * USDC).surcharge.bps, 100);
  assertVaultBooked(w);
});

// ================================================================ sync_external_fees

test("a swap sent straight to PREDICT still pays the vault; the next router instruction books it 80/20", () => {
  const w = world();
  const bot = wallet(w, 1_000 * USDC);
  const h = human(w, 500 * USDC);

  send(w, directSwapIxs(w, bot.publicKey, "usdcToYes", 200 * USDC), [bot]);
  assert.equal(vaultBalance(w), 2 * USDC, "the 1% creator fee arrived without the router");
  assert.equal(config(w).trackedVaultBalance, 0);

  // The 20% that sync books is available to the very order that triggers it.
  const quote = verifiedBuy(w, h, 100 * USDC);
  assert.equal(quote.boost, 400_000);
  assert.deepEqual([config(w).lpShieldPool, config(w).humanRebateSurplus], [1_600_000, 0]);
  assert.equal(telemetry(w).bypassFeesCaptured, 2 * USDC);
  assertVaultBooked(w);

  // And it is booked once: another bypass, another router instruction.
  send(w, directSwapIxs(w, bot.publicKey, "usdcToNo", 100 * USDC), [bot]);
  send(w, publicIxs(w, bot.publicKey, "usdcToNo", 50 * USDC), [bot]); // buying NO above 50% is never surcharged
  assert.equal(telemetry(w).bypassFeesCaptured, 3 * USDC);
  // 1.6 + 80% of the 1 USDC bypass fee + 80% of this swap's 0.5 USDC creator fee.
  assert.equal(config(w).lpShieldPool, 1_600_000 + 800_000 + 400_000);
  assertVaultBooked(w);
});

test("sweep_stray_fees: a creator fee paid to a second authority-owned account is swept and booked", () => {
  // PREDICT only checks that creator_usdc belongs to the market authority, so a
  // direct swap can pay the 1% creator fee to an account the router never reads.
  const w = world();
  const bot = wallet(w, 500 * USDC);
  const stray = Keypair.generate();
  send(
    w,
    [
      SystemProgram.createAccount({
        fromPubkey: bot.publicKey,
        newAccountPubkey: stray.publicKey,
        lamports: Number(w.svm.minimumBalanceForRentExemption(BigInt(spl.ACCOUNT_SIZE))),
        space: spl.ACCOUNT_SIZE,
        programId: spl.TOKEN_PROGRAM_ID,
      }),
      spl.createInitializeAccount3Instruction(stray.publicKey, w.usdc, w.authority),
    ],
    [bot, stray],
  );
  const swap = directSwapIxs(w, bot.publicKey, "usdcToYes", 100 * USDC);
  const ix = swap.at(-1);
  const slot = ix.keys.findIndex((k: any) => k.pubkey.equals(w.vault));
  ix.keys[slot] = { ...ix.keys[slot], pubkey: stray.publicKey };
  const before = { vault: vaultBalance(w), captured: telemetry(w).bypassFeesCaptured, shield: config(w).lpShieldPool };
  send(w, swap, [bot]);
  assert.equal(vaultBalance(w), before.vault, "the fee missed the vault");
  assert.equal(tokenAmount(dataOf(w, stray.publicKey)), USDC, "1% of 100 USDC sits in the stray account");

  const sweep = (account: any) =>
    routerIx("sweep_stray_fees", {}, {
      flume_config: w.config,
      authority_signer: w.authority,
      telemetry: w.telemetry,
      collateral_mint: w.usdc,
      stray_usdc: account,
      creator_usdc: w.vault,
      token_program: spl.TOKEN_PROGRAM_ID,
    });
  // Anyone may call it; it can only move the PDA's own tokens into the PDA's vault.
  const stranger = wallet(w);
  send(w, [sweep(stray.publicKey)], [stranger]);
  assert.equal(tokenAmount(dataOf(w, stray.publicKey)), 0);
  assert.equal(vaultBalance(w), before.vault + USDC);
  assert.equal(telemetry(w).bypassFeesCaptured, before.captured + USDC);
  assert.equal(config(w).lpShieldPool, before.shield + 800_000, "80% to the LP Shield, as for any bypass fee");
  assertVaultBooked(w);
  // The vault itself is not a stray account: Anchor refuses the same account twice (2040).
  assert.throws(() => send(w, [sweep(w.vault)], [stranger]), /ConstraintDuplicateMutableAccount/);
});

test("fund_rebate_surplus credits the whole amount to the human rebate surplus", () => {
  const w = world();
  fundSurplus(w, 15 * USDC);
  assert.deepEqual([config(w).humanRebateSurplus, config(w).lpShieldPool], [15 * USDC, 0]);
  assert.equal(telemetry(w).bypassFeesCaptured, 0);
  assertVaultBooked(w);
});

test("withdraw_treasury: admin only, the whole treasury and nothing else, never back into the vault", () => {
  const w = world();
  const trader = wallet(w, 2_000 * USDC);
  setPrice(w, 0.2533); // about 60% YES, so this YES buy pays the capped surcharge
  advance(w, 60);
  publicBuy(w, trader, "usdcToYes", 100 * USDC);
  const owed = config(w).protocolTreasuryAccrued;
  assert.equal(owed, 150_000, "15% of a 1 USDC surcharge");
  // A bypass fee is sitting in the vault unbooked: 1 USDC that is not the treasury's.
  send(w, directSwapIxs(w, trader.publicKey, "usdcToNo", 100 * USDC), [trader]);

  const cold = ata(w.usdc, wallet(w, 1).publicKey);
  const coldBalance = () => tokenAmount(dataOf(w, cold));
  const withdrawIx = (admin: any, destination = cold) => withdrawTreasuryIx(admin, w.usdc, MARKET_ID, destination);

  const stranger = wallet(w);
  rejectsWith(w, [withdrawIx(stranger.publicKey)], [stranger], 6012);
  // Paying the vault itself would zero the figure and move nothing.
  const intoVault = reject(w, [withdrawIx(w.admin.publicKey, w.vault)], [w.admin]);
  assert.match(intoVault.logs, /Error Code: ConstraintDuplicateMutableAccount\./, intoVault.text);
  assert.equal(config(w).protocolTreasuryAccrued, owed);

  const before = { config: config(w), vault: vaultBalance(w), cold: coldBalance(), bypass: telemetry(w).bypassFeesCaptured };
  send(w, [withdrawIx(w.admin.publicKey)], [w.admin]);
  const after = config(w);
  assert.equal(coldBalance() - before.cold, owed);
  assert.equal(before.vault - vaultBalance(w), owed);
  assert.equal(after.protocolTreasuryAccrued, 0);
  // The bypass fee was booked 80/20 to the other two pools, not paid out.
  assert.equal(after.lpShieldPool - before.config.lpShieldPool, 800_000);
  assert.equal(after.humanRebateSurplus - before.config.humanRebateSurplus, 200_000);
  assert.equal(telemetry(w).bypassFeesCaptured - before.bypass, 1 * USDC);
  assertVaultBooked(w);

  // Nothing is left to take.
  send(w, [withdrawIx(w.admin.publicKey)], [w.admin]);
  assert.equal(coldBalance() - before.cold, owed);
  assertVaultBooked(w);

  // And the LPs are still paid in full: only rounding dust and the surplus remain.
  resolve(w);
  for (const lp of [w.lpA, w.lpB]) send(w, [claimIx(w, lp.publicKey)], [lp]);
  const dust = vaultBalance(w) - config(w).humanRebateSurplus;
  assert.ok(dust >= 0 && dust < 2, `${dust} left besides the surplus`);
});

// ================================================================ resolution and the LP Shield

test("resolve_market_admin: admin only, through PREDICT, after expiry", () => {
  const w = world();
  const trader = wallet(w, 100 * USDC);

  const stranger = wallet(w);
  rejectsWith(w, [resolveIx(w, stranger.publicKey, 1)], [stranger], 6012);

  // Too early: PREDICT refuses, and its error comes through.
  const early = reject(w, [resolveIx(w, w.admin.publicKey, 1)], [w.admin]);
  assert.equal(early.code, 6003, early.text);
  assert.match(early.logs, /Error Code: MarketNotExpired\./, early.text);

  advance(w, END_TS - now(w));
  assert.equal(reject(w, [resolveIx(w, w.admin.publicKey, 3)], [w.admin]).code, null, "winning_side must be 1 or 2");
  send(w, [resolveIx(w, w.admin.publicKey, 2)], [w.admin]);
  const market = readMarket(w);
  assert.equal(market.resolved, true);
  assert.equal(market.winning_side, 2);

  // Trading is closed, by PREDICT.
  const closed = reject(w, publicIxs(w, trader.publicKey, "usdcToYes", 10 * USDC), [trader]);
  assert.equal(closed.code, 6000, closed.text);
  assert.match(closed.logs, /Error Code: MarketAlreadyResolved\./, closed.text);
});

test("claim_lp_shield: pro rata, once per LP, after resolution", () => {
  const w = world();
  const trader = wallet(w, 2_000 * USDC);
  publicBuy(w, trader, "usdcToYes", 1_000 * USDC); // 10 USDC creator fee: 8 to the shield
  const pool = config(w).lpShieldPool;
  assert.equal(pool, 8 * USDC);

  // Nothing to claim before resolution: the snapshot resolution creates does not exist yet.
  const early = reject(w, [claimIx(w, w.lpA.publicKey)], [w.lpA]);
  assert.equal(early.code, 3012, early.text);
  assert.match(early.logs, /caused by account: snapshot\. Error Code: AccountNotInitialized/, early.text);
  resolve(w);

  const shares = (lp: any) => BigInt(readLpPosition(w, lp.publicKey).shares.toString());
  const total = BigInt(readMarket(w).total_lp_shares.toString());
  assert.equal(total, shares(w.lpA) + shares(w.lpB));
  const owed = (lp: any) => Number((BigInt(pool) * (shares(lp) >> 32n)) / (total >> 32n));
  assert.deepEqual([owed(w.lpA), owed(w.lpB)], [5_421_103, 2_578_896], "700 and 333 of 1,033 shares, rounded down");

  const vault = vaultBalance(w);
  for (const lp of [w.lpA, w.lpB]) {
    const before = usdcAt(w, lp.publicKey);
    send(w, [claimIx(w, lp.publicKey)], [lp]);
    assert.equal(usdcAt(w, lp.publicKey) - before, owed(lp));
    const marker = dataOf(w, lpShieldClaimedPda(ROUTER, w.market, lp.publicKey))!;
    assert.equal(marker.length, 9);
    assert.equal(marker[8], 1);
  }
  assert.equal(vaultBalance(w), vault - owed(w.lpA) - owed(w.lpB));
  assert.equal(config(w).trackedVaultBalance, vaultBalance(w));
  assert.equal(config(w).lpShieldPool, pool, "the pool is the total every LP's share is taken from");
  assert.equal(snapshotOf(w).paid, owed(w.lpA) + owed(w.lpB));

  // A second claim is rejected and pays nothing.
  const before = usdcAt(w, w.lpA.publicKey);
  const again = reject(w, [claimIx(w, w.lpA.publicKey)], [w.lpA]);
  assert.match(again.logs, /already in use/, again.text);
  assert.equal(usdcAt(w, w.lpA.publicKey), before);
  assert.equal(config(w).trackedVaultBalance, vaultBalance(w));
});

test("claim_lp_shield rejects accounts that are not PREDICT's, empty positions and overflowing ones", () => {
  const w = world();
  const trader = wallet(w, 2_000 * USDC);
  const outsider = wallet(w, 1 * USDC);
  const emptied = wallet(w, 1 * USDC);
  const inflated = wallet(w, 1 * USDC);
  addLiquidity(w, emptied, 1 * USDC);
  addLiquidity(w, inflated, 1 * USDC);
  publicBuy(w, trader, "usdcToYes", 1_000 * USDC);
  resolve(w);

  // 6008: a wallet with no LP position, so the account at its position address is not PREDICT's.
  rejectsWith(w, [claimIx(w, outsider.publicKey)], [outsider], 6008);
  // 6008: somebody else's genuine position.
  const borrowed = claimIx(w, outsider.publicKey);
  borrowed.keys[5].pubkey = lpPositionPda(PREDICT, w.market, w.lpA.publicKey);
  rejectsWith(w, [borrowed], [outsider], 6008);

  // 6009: a position that holds no shares any more.
  poke(w, lpPositionPda(PREDICT, w.market, emptied.publicKey), "LpPosition", "shares", 0n);
  rejectsWith(w, [claimIx(w, emptied.publicKey)], [emptied], 6009);

  // 6010: a share count whose payout does not fit in a u64.
  poke(w, lpPositionPda(PREDICT, w.market, inflated.publicKey), "LpPosition", "shares", (1n << 128n) - 1n);
  rejectsWith(w, [claimIx(w, inflated.publicKey)], [inflated], 6010);

  assert.equal(vaultBalance(w), config(w).trackedVaultBalance, "nothing left the vault");
});

const snapshotOf = (w: World) => {
  const d = Buffer.from(dataOf(w, shieldSnapshotPda(ROUTER, w.config))!);
  return { totalLpShares: d.readBigUInt64LE(8) + (d.readBigUInt64LE(16) << 64n), paid: Number(d.readBigUInt64LE(24)), resolvedTs: Number(d.readBigInt64LE(32)) };
};

test("claim_lp_shield divides by the shares at resolution, so withdrawals cannot inflate a later claim", () => {
  const w = world();
  const trader = wallet(w, 2_000 * USDC);
  publicBuy(w, trader, "usdcToYes", 1_000 * USDC);
  fundSurplus(w, 50 * USDC);
  const pool = config(w).lpShieldPool;
  resolve(w);
  const shares = (lp: any) => BigInt(readLpPosition(w, lp.publicKey).shares.toString());
  const total = BigInt(readMarket(w).total_lp_shares.toString());
  assert.equal(snapshotOf(w).totalLpShares, total);
  assert.equal(snapshotOf(w).resolvedTs, now(w));
  const owed = (lp: any) => Number((BigInt(pool) * (shares(lp) >> 32n)) / (total >> 32n));
  const owedB = owed(w.lpB);
  const surplus = config(w).humanRebateSurplus;

  send(w, [claimIx(w, w.lpA.publicKey)], [w.lpA]);
  // LP A withdraws: PREDICT burns its shares, so the live total is LP B's alone.
  poke(w, w.market, "Market", "total_lp_shares", shares(w.lpB));
  poke(w, lpPositionPda(PREDICT, w.market, w.lpA.publicKey), "LpPosition", "shares", 0n);
  const before = usdcAt(w, w.lpB.publicKey);
  send(w, [claimIx(w, w.lpB.publicKey)], [w.lpB]);
  assert.equal(usdcAt(w, w.lpB.publicKey) - before, owedB, "LP B gets its share of the pool, not the whole pool");
  assert.equal(config(w).humanRebateSurplus, surplus, "the surplus is untouched");
  assert.ok(snapshotOf(w).paid <= pool);
});

test("claim_lp_shield never pays out more than the pool in total, whatever a position claims to hold", () => {
  const w = world();
  const trader = wallet(w, 2_000 * USDC);
  const late = wallet(w, 1 * USDC);
  addLiquidity(w, late, 1 * USDC);
  publicBuy(w, trader, "usdcToYes", 1_000 * USDC);
  fundSurplus(w, 50 * USDC);
  const pool = config(w).lpShieldPool;
  resolve(w);
  send(w, [claimIx(w, w.lpA.publicKey)], [w.lpA]);
  const surplus = config(w).humanRebateSurplus;
  const paidBefore = snapshotOf(w).paid;
  // A position grown after resolution (say a late deposit) to the size of the whole snapshot.
  poke(w, lpPositionPda(PREDICT, w.market, late.publicKey), "LpPosition", "shares", snapshotOf(w).totalLpShares);
  const before = usdcAt(w, late.publicKey);
  send(w, [claimIx(w, late.publicKey)], [late]);
  assert.equal(snapshotOf(w).paid, pool, "capped at what was left of the pool");
  assert.equal(usdcAt(w, late.publicKey) - before, pool - paidBefore);
  assert.equal(config(w).humanRebateSurplus, surplus, "the surplus is never touched");
});

test("close_out_market: admin only, 30 days after resolution, sweeps the vault and stops further payouts", () => {
  const w = world();
  const trader = wallet(w, 2_000 * USDC);
  publicBuy(w, trader, "usdcToYes", 1_000 * USDC);
  fundSurplus(w, 50 * USDC);
  resolve(w);
  send(w, [claimIx(w, w.lpA.publicKey)], [w.lpA]);
  const dest = wallet(w, 1 * USDC);
  const closeIx = (admin: any) => closeOutIx(admin, w.usdc, MARKET_ID, ata(w.usdc, dest.publicKey));
  rejectsWith(w, [closeIx(w.admin.publicKey)], [w.admin], 6013);
  advance(w, 30 * 86_400);
  rejectsWith(w, [closeIx(trader.publicKey)], [trader], 6012);
  const vault = vaultBalance(w);
  assert.ok(vault >= 50 * USDC);
  const before = usdcAt(w, dest.publicKey);
  send(w, [closeIx(w.admin.publicKey)], [w.admin]);
  assert.equal(usdcAt(w, dest.publicKey) - before, vault);
  assert.equal(vaultBalance(w), 0);
  assert.equal(config(w).humanRebateSurplus, 0);
  assert.equal(config(w).trackedVaultBalance, 0);
  assert.equal(snapshotOf(w).paid, config(w).lpShieldPool);
  // LP B claims late: nothing left, nothing moves.
  const b = usdcAt(w, w.lpB.publicKey);
  send(w, [claimIx(w, w.lpB.publicKey)], [w.lpB]);
  assert.equal(usdcAt(w, w.lpB.publicKey), b);
});

// ================================================================ wallet rebind

test("hourly cap drains over the hour: no second 1,000 USDC burst at a window boundary", () => {
  const w = world();
  const h = human(w, 3_000 * USDC);
  const size = config(w).humanSizeCap;
  // A small order opens the hour; three capped orders land in its last minute.
  verifiedBuy(w, h, USDC);
  advance(w, 3_540);
  for (let i = 0; i < 3; i++) {
    if (i > 0) advance(w, 20);
    verifiedBuy(w, h, size);
  }
  // One hour after the first order. A window that resets in one step would allow
  // four more capped orders here (1,750 USDC in about two minutes).
  advance(w, 20);
  verifiedBuy(w, h, size);
  advance(w, 20);
  assert.equal(verifiedQuote(w, h, "usdcToYes", size).block, "hourlyCap");
  rejectsWith(w, verifiedIxs(w, h, "usdcToYes", size), [h.key], 6006);
  // What the client says is left is exactly what the program lets through.
  const used = Math.floor((passOf(w, h).hourWindowVolume * (3_600 - 20)) / 3_600);
  const left = config(w).humanHourlyCap - used;
  assert.equal(verifiedQuote(w, h, "usdcToYes", left).block, null);
  assert.equal(verifiedQuote(w, h, "usdcToYes", left + 1).block, "hourlyCap");
  verifiedBuy(w, h, left);
});

test("rebind: a fresh attestation, a 24-hour timelock (6011), then the pass follows the new wallet", () => {
  const w = world();
  const h = human(w, 100 * USDC);
  const next = wallet(w, 100 * USDC);
  const stranger = wallet(w);
  const requestIxs = (walletKey: any, o: { attestedWallet?: any; signer?: any; build?: typeof registrationMessage } = {}) => {
    const expiryTs = now(w) + 60;
    return [
      attestationIx(w, o.attestedWallet ?? walletKey, h.nullifier, expiryTs, o.signer ?? w.verifier, o.build ?? rebindMessage),
      routerIx(
        "request_rebind",
        { expiry_ts: bn(expiryTs) },
        { new_wallet: walletKey, flume_config: w.config, flume_pass: h.pass, ix_sysvar: SYSVAR_INSTRUCTIONS_PUBKEY },
      ),
    ];
  };
  const finalizeIx = (walletKey: any) => routerIx("finalize_rebind", {}, { new_wallet: walletKey, flume_pass: h.pass });

  // Only the verifier can start a rebind, and only for the wallet it attested.
  rejectsWith(w, requestIxs(stranger.publicKey, { signer: Keypair.generate() }), [stranger], 6001);
  rejectsWith(w, requestIxs(stranger.publicKey, { attestedWallet: next.publicKey }), [stranger], 6001);
  // A registration attestation, valid as it is, cannot start a rebind.
  rejectsWith(w, requestIxs(next.publicKey, { build: registrationMessage }), [next], 6001);

  send(w, requestIxs(next.publicKey), [next]);
  let pass = passOf(w, h);
  assert.ok(pass.boundWallet.equals(h.key.publicKey), "the old wallet keeps the pass during the timelock");
  assert.ok(pass.pendingWallet.equals(next.publicKey));
  assert.equal(pass.rebindUnlockTs, now(w) + 86_400);

  rejectsWith(w, [finalizeIx(next.publicKey)], [next], 6011);
  advance(w, 86_399);
  rejectsWith(w, [finalizeIx(next.publicKey)], [next], 6011);
  advance(w, 1);
  rejectsWith(w, [finalizeIx(stranger.publicKey)], [stranger], 6004);
  send(w, [finalizeIx(next.publicKey)], [next]);

  pass = passOf(w, h);
  assert.ok(pass.boundWallet.equals(next.publicKey));
  assert.ok(pass.pendingWallet.equals(PublicKey.default));
  assert.equal(pass.rebindUnlockTs, 0);

  rejectsWith(w, verifiedIxs(w, h, "usdcToYes", 10 * USDC), [h.key], 6004);
  send(w, verifiedIxs(w, h, "usdcToYes", 10 * USDC, next.publicKey), [next]);
  assert.equal(passOf(w, h).totalTrades, 1);
});
