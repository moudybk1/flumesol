/**
 * `flume_router` account addresses and layouts (master pack 04 §1).
 *
 * The layouts are Anchor/Borsh: an 8-byte discriminator, then the fields in
 * declaration order with no padding. Offsets are spelled out because the app
 * depends on two of them directly: `FlumePass.bound_wallet` at byte 40 is what
 * the wallet auto-detection `memcmp`s against.
 */
import { PublicKey } from "@solana/web3.js";
import type { PassState, RouterConfig, TelemetryState } from "./fees.ts";

export const FLUME_CONFIG_SIZE = 202;
export const FLUME_PASS_SIZE = 165;
export const FLUME_TELEMETRY_SIZE = 99;
/** `memcmp` offset of `FlumePass.bound_wallet`. */
export const PASS_WALLET_OFFSET = 40;

const enc = new TextEncoder();
const seed = (s: string) => enc.encode(s);
const pda = (seeds: Uint8Array[], program: PublicKey) =>
  PublicKey.findProgramAddressSync(seeds, program)[0];

export const flumeConfigPda = (program: PublicKey, market: PublicKey) =>
  pda([seed("flume_config"), market.toBytes()], program);
/** The 0-byte signer that is `market.authority` on PREDICT and owns `creator_usdc`. */
export const authoritySignerPda = (program: PublicKey, config: PublicKey) =>
  pda([seed("authority"), config.toBytes()], program);
export const telemetryPda = (program: PublicKey, market: PublicKey) =>
  pda([seed("telemetry"), market.toBytes()], program);
/** Global per human: seeded by the World ID nullifier, not by a wallet. */
export const flumePassPda = (program: PublicKey, nullifier: Uint8Array) =>
  pda([seed("flume_pass"), nullifier], program);
/** Taken at resolution: PREDICT's total LP shares then, and the LP Shield paid out since. */
export const shieldSnapshotPda = (program: PublicKey, config: PublicKey) =>
  pda([seed("shield"), config.toBytes()], program);
export const lpShieldClaimedPda = (program: PublicKey, market: PublicKey, owner: PublicKey) =>
  pda([seed("claimed"), market.toBytes(), owner.toBytes()], program);
/** PREDICT's own LP position PDA. */
export const lpPositionPda = (predict: PublicKey, market: PublicKey, owner: PublicKey) =>
  pda([seed("lp"), market.toBytes(), owner.toBytes()], predict);

const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
// u64 amounts are micro-USDC; Number is exact for them up to ~$9 billion.
const u64 = (v: DataView, o: number) => Number(v.getBigUint64(o, true));
const i64 = (v: DataView, o: number) => Number(v.getBigInt64(o, true));
const key = (d: Uint8Array, o: number) => new PublicKey(d.subarray(o, o + 32));

function expectSize(d: Uint8Array, size: number, name: string) {
  if (d.length < size) throw new Error(`${name} account is ${d.length} bytes, expected ${size}`);
}

export interface FlumeConfigAccount extends RouterConfig {
  admin: PublicKey;
  market: PublicKey;
  collateralMint: PublicKey;
  verifierPubkey: Uint8Array;
}

export function decodeFlumeConfig(d: Uint8Array): FlumeConfigAccount {
  expectSize(d, FLUME_CONFIG_SIZE, "FlumeConfig");
  const v = view(d);
  return {
    admin: key(d, 8),
    market: key(d, 40),
    collateralMint: key(d, 72),
    verifierPubkey: d.slice(104, 136),
    humanSizeCap: u64(v, 136),
    humanHourlyCap: u64(v, 144),
    humanDailyBonusCap: u64(v, 152),
    humanCooldownSecs: i64(v, 160),
    trackedVaultBalance: u64(v, 168),
    lpShieldPool: u64(v, 176),
    humanRebateSurplus: u64(v, 184),
    protocolTreasuryAccrued: u64(v, 192),
  };
}

export interface FlumePassAccount extends PassState {
  nullifierHash: Uint8Array;
  boundWallet: PublicKey;
  pendingWallet: PublicKey;
  rebindUnlockTs: number;
}

export function decodeFlumePass(d: Uint8Array): FlumePassAccount {
  expectSize(d, FLUME_PASS_SIZE, "FlumePass");
  const v = view(d);
  return {
    nullifierHash: d.slice(8, 40),
    boundWallet: key(d, PASS_WALLET_OFFSET),
    pendingWallet: key(d, 72),
    rebindUnlockTs: i64(v, 104),
    lastTradeTs: i64(v, 112),
    hourWindowStart: i64(v, 120),
    hourWindowVolume: u64(v, 128),
    dayWindowStart: i64(v, 136),
    dayBonusClaimed: u64(v, 144),
    totalTrades: v.getUint32(152, true),
    totalFeesSaved: u64(v, 156),
  };
}

export function decodeTelemetry(d: Uint8Array): TelemetryState & { market: PublicKey } {
  expectSize(d, FLUME_TELEMETRY_SIZE, "FlumeTelemetry");
  const v = view(d);
  return {
    market: key(d, 8),
    humanVolume: u64(v, 40),
    publicVolume: u64(v, 48),
    humanTxCount: u64(v, 56),
    publicTxCount: u64(v, 64),
    bypassFeesCaptured: u64(v, 72),
    humanRebatesPaid: u64(v, 80),
    lastYesPriceBps: v.getUint16(88, true),
    lastUpdateSlot: u64(v, 90),
  };
}

/** `amount` of an SPL token account (offset 64), or 0 if the account is missing. */
export const tokenAmount = (d: Uint8Array | null | undefined) =>
  d && d.length >= 72 ? u64(view(d), 64) : 0;
