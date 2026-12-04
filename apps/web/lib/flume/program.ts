/**
 * Client for the `flume_router` program: instruction builders and error names.
 *
 * Arguments and error codes follow master pack 04. The pack does not fix the
 * account ORDER of the swap and claim instructions, so the order below is this
 * client's contract with the program: a deployed router must declare its
 * `#[derive(Accounts)]` structs in the same order, or these tables must be
 * edited to match its IDL. `register_flume_pass` uses the order the pack gives.
 */
import { Buffer } from "buffer";
import {
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { DIRECTIONS, type Direction } from "../pmamm.ts";
import {
  authoritySignerPda,
  flumeConfigPda,
  flumePassPda,
  lpPositionPda,
  lpShieldClaimedPda,
  shieldSnapshotPda,
  telemetryPda,
} from "./accounts.ts";

/** Anchor instruction discriminators: sha256("global:<name>")[0..8]. */
export const DISCRIMINATORS = {
  register_flume_pass: "52328ea66a0579ce",
  swap_verified: "f2b02859a9cc1176",
  swap_public: "2f4af79b6d15f6ab",
  claim_lp_shield: "9157591d338f382c",
} as const;

export const REGISTRATION_PREFIX = "FLUME_REG_V1";

type Meta = [pubkey: PublicKey, writable: boolean, signer?: boolean];
const metas = (list: Meta[]) =>
  list.map(([pubkey, isWritable, isSigner = false]) => ({ pubkey, isWritable, isSigner }));

const u64 = (n: number | bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const i64 = (n: number | bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n));
  return b;
};
const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const data = (name: keyof typeof DISCRIMINATORS, ...args: Uint8Array[]) =>
  Buffer.concat([Buffer.from(DISCRIMINATORS[name], "hex"), ...args]);

/**
 * The 84 bytes the verifier signs and the program rebuilds:
 * "FLUME_REG_V1" || trader || nullifier_hash || expiry_ts (i64 LE).
 * Binding the trader's key is what stops a sniffed attestation being replayed
 * for another wallet.
 */
export function registrationMessage(trader: PublicKey, nullifier: Uint8Array, expiryTs: number): Buffer {
  if (nullifier.length !== 32) throw new Error("nullifier_hash must be 32 bytes");
  return Buffer.concat([Buffer.from(REGISTRATION_PREFIX), trader.toBuffer(), Buffer.from(nullifier), i64(expiryTs)]);
}

/**
 * `register_flume_pass(nullifier_hash, expiry_ts)`. Must be preceded in the
 * same transaction by the Ed25519 verify instruction carrying the attestation.
 * `payer` funds the PDA rent: the relayer, or the trader if the relayer is paused.
 */
export function registerFlumePassIx(p: {
  program: PublicKey;
  payer: PublicKey;
  trader: PublicKey;
  flumeConfig: PublicKey;
  nullifier: Uint8Array;
  expiryTs: number;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: p.program,
    keys: metas([
      [p.payer, true, true],
      [p.trader, false, true],
      [p.flumeConfig, false],
      [flumePassPda(p.program, p.nullifier), true],
      [SYSVAR_INSTRUCTIONS_PUBKEY, false],
      [SystemProgram.programId, false],
    ]),
    data: data("register_flume_pass", Buffer.from(p.nullifier), i64(p.expiryTs)),
  });
}

/** Everything a swap through the router needs to name. */
export interface SwapParams {
  program: PublicKey;
  predictProgram: PublicKey;
  predictDao: PublicKey;
  trader: PublicKey;
  market: PublicKey;
  collateralMint: PublicKey;
  yesMint: PublicKey;
  noMint: PublicKey;
  marketVault: PublicKey;
  direction: Direction;
  amountIn: number;
  minOutput: number;
}

/** Router accounts first, then PREDICT `swap`'s accounts in PREDICT's own order. */
function swapKeys(p: SwapParams, pass: PublicKey | null): Meta[] {
  const config = flumeConfigPda(p.program, p.market);
  const authority = authoritySignerPda(p.program, config);
  const ata = (mint: PublicKey, owner: PublicKey, offCurve = false) =>
    getAssociatedTokenAddressSync(mint, owner, offCurve);
  return [
    [p.trader, true, true],
    [config, true],
    [authority, false],
    [telemetryPda(p.program, p.market), true],
    ...(pass ? ([[pass, true]] as Meta[]) : []),
    [p.market, true],
    [p.collateralMint, false],
    [p.yesMint, true],
    [p.noMint, true],
    [p.marketVault, true],
    [ata(p.collateralMint, p.trader), true],
    [ata(p.yesMint, p.trader), true],
    [ata(p.noMint, p.trader), true],
    [ata(p.collateralMint, p.predictDao, true), true],
    [ata(p.collateralMint, authority, true), true],
    [p.predictProgram, false],
    [TOKEN_PROGRAM_ID, false],
  ];
}

const directionByte = (d: Direction) => Buffer.from([DIRECTIONS.indexOf(d)]);

/** `swap_verified(direction, amount_in, min_output)`. */
export function swapVerifiedIx(p: SwapParams & { flumePass: PublicKey }): TransactionInstruction {
  return new TransactionInstruction({
    programId: p.program,
    keys: metas(swapKeys(p, p.flumePass)),
    data: data("swap_verified", directionByte(p.direction), u64(p.amountIn), u64(p.minOutput)),
  });
}

/** `swap_public(direction, amount_in, min_output, current_yes_bps)`. */
export function swapPublicIx(p: SwapParams & { currentYesBps: number }): TransactionInstruction {
  return new TransactionInstruction({
    programId: p.program,
    keys: metas(swapKeys(p, null)),
    data: data(
      "swap_public",
      directionByte(p.direction),
      u64(p.amountIn),
      u64(p.minOutput),
      u16(p.currentYesBps),
    ),
  });
}

/** `claim_lp_shield()`: post-resolution, once per LP per market. */
export function claimLpShieldIx(p: {
  program: PublicKey;
  predictProgram: PublicKey;
  lpOwner: PublicKey;
  market: PublicKey;
  collateralMint: PublicKey;
}): TransactionInstruction {
  const config = flumeConfigPda(p.program, p.market);
  const authority = authoritySignerPda(p.program, config);
  return new TransactionInstruction({
    programId: p.program,
    keys: metas([
      [p.lpOwner, true, true],
      [config, true],
      [authority, false],
      [p.market, false],
      [p.collateralMint, false],
      [lpPositionPda(p.predictProgram, p.market, p.lpOwner), false],
      [shieldSnapshotPda(p.program, config), true],
      [lpShieldClaimedPda(p.program, p.market, p.lpOwner), true],
      [getAssociatedTokenAddressSync(p.collateralMint, authority, true), true],
      [getAssociatedTokenAddressSync(p.collateralMint, p.lpOwner), true],
      [TOKEN_PROGRAM_ID, false],
      [SystemProgram.programId, false],
    ]),
    data: data("claim_lp_shield"),
  });
}

export interface ProgramErrorInfo {
  name: string;
  /** What happened and what to do about it, in the trader's terms. */
  message: string;
}

/** `FlumeError` (04 §3), 6000-based. */
export const FLUME_ERRORS: Record<number, ProgramErrorInfo> = {
  6000: { name: "InvalidEd25519Ix", message: "The verification instruction was malformed. Start verification again." },
  6001: { name: "InvalidAttestation", message: "The World ID attestation does not match this wallet. Start verification again." },
  6002: { name: "AttestationExpired", message: "The attestation expired before the transaction landed. Verify again; it is valid for 60 seconds." },
  6003: { name: "NullifierCooldownActive", message: "Verified Channel orders are limited to one every 20 seconds. Wait, or send this one through the Public Channel." },
  6004: { name: "WalletMismatch", message: "This Flume Pass is bound to a different wallet. Connect that wallet to use the Verified Channel." },
  6005: { name: "HumanSizeCapExceeded", message: "Verified Channel orders are capped at 250 USDC. Lower the amount or use the Public Channel." },
  6006: { name: "HourlyCapExceeded", message: "This would pass the 1,000 USDC hourly limit on the Verified Channel. Use the Public Channel or try later." },
  6007: { name: "MarketNotResolved", message: "The market has not been resolved yet, so there is nothing to claim." },
  6008: { name: "InvalidPredictAccount", message: "An account passed to the router is not the PREDICT account it expected." },
  6009: { name: "ZeroLpShares", message: "This wallet holds no LP shares in the market." },
  6010: { name: "MathOverflow", message: "The router hit an arithmetic overflow. Nothing was moved." },
  6011: { name: "RebindTimelockActive", message: "A wallet rebind is still inside its 24-hour timelock." },
  6012: { name: "UnauthorizedAdmin", message: "Only the market admin can do this." },
  6013: { name: "ClaimWindowOpen", message: "LPs can still claim the LP Shield. The market can be closed out 30 days after resolution." },
};

/** The PREDICT errors a trader can actually run into. */
export const PREDICT_ERRORS: Record<number, ProgramErrorInfo> = {
  6000: { name: "MarketAlreadyResolved", message: "This market is already resolved." },
  6001: { name: "MarketNotResolved", message: "This market is not resolved yet." },
  6002: { name: "MarketExpired", message: "This market has ended. Trading is closed." },
  6004: { name: "InsufficientLiquidity", message: "The pool cannot fill an order this size." },
  6005: { name: "InsufficientOutput", message: "The price moved and the order would return less than the minimum. Review the new quote." },
  6006: { name: "InsufficientBalance", message: "The wallet does not hold enough of the token being sold." },
  6007: { name: "SlippageExceeded", message: "The price moved past the 1% slippage limit. Review the new quote and send again." },
  6011: { name: "NoResidualsToClaim", message: "There are no LP residuals to claim right now." },
};
