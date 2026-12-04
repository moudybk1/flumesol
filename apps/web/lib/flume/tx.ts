/**
 * Transaction assembly and error translation for the browser.
 *
 * Every PREDICT swap needs 1.4M compute units and all three of the trader's
 * token accounts to exist, whatever the direction (PREDICT reverts with
 * AccountNotInitialized 3012 otherwise), so both are packed in here.
 */
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  type Connection,
  PublicKey,
  type TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { FLUME_ERRORS, PREDICT_ERRORS, type ProgramErrorInfo } from "./program.ts";

/** PREDICT's Gaussian math needs the heavy budget on every swap. */
export const SWAP_COMPUTE_UNITS = 1_400_000;
export const DEFAULT_PRIORITY_MICRO_LAMPORTS = 50_000;

export interface BuiltTx {
  tx: VersionedTransaction;
  blockhash: string;
  lastValidBlockHeight: number;
}

/** Compile instructions into a v0 transaction, through the lookup table if one is configured. */
export async function buildV0(
  connection: Connection,
  payer: PublicKey,
  instructions: TransactionInstruction[],
  altAddress?: PublicKey | null,
): Promise<BuiltTx> {
  const [latest, alt] = await Promise.all([
    connection.getLatestBlockhash("confirmed"),
    altAddress ? connection.getAddressLookupTable(altAddress) : null,
  ]);
  if (altAddress && !alt?.value) {
    throw new TxError("Lookup table not found", `No Address Lookup Table exists at ${altAddress.toBase58()} on this cluster. Check the ALT address in the environment.`);
  }
  const tables: AddressLookupTableAccount[] = alt?.value ? [alt.value] : [];
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: latest.blockhash,
    instructions,
  }).compileToV0Message(tables);
  const tx = new VersionedTransaction(message);
  try {
    tx.serialize();
  } catch {
    throw new TxError(
      "Transaction too large",
      "This transaction does not fit in 1,232 bytes without an Address Lookup Table. Set the cluster's ALT address in the environment.",
    );
  }
  return { tx, blockhash: latest.blockhash, lastValidBlockHeight: latest.lastValidBlockHeight };
}

/** Compute budget, the three idempotent token-account creations, then the swap. */
export function withSwapPreamble(
  payer: PublicKey,
  mints: { usdc: PublicKey; yes: PublicKey; no: PublicKey },
  body: TransactionInstruction[],
  priorityMicroLamports = DEFAULT_PRIORITY_MICRO_LAMPORTS,
): TransactionInstruction[] {
  const ata = (mint: PublicKey) =>
    createAssociatedTokenAccountIdempotentInstruction(
      payer,
      getAssociatedTokenAddressSync(mint, payer),
      payer,
      mint,
    );
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units: SWAP_COMPUTE_UNITS }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityMicroLamports }),
    ata(mints.usdc),
    ata(mints.yes),
    ata(mints.no),
    ...body,
  ];
}

/** An error with a short title and a sentence that says what to do next. */
export class TxError extends Error {
  readonly title: string;
  readonly code?: number;
  readonly errorName?: string;
  /** Set when the transaction was sent: rejected on chain, or not confirmed in time. */
  signature?: string;
  /** The cluster `signature` was sent to, for its explorer link. */
  cluster?: string;
  constructor(title: string, detail: string, code?: number, errorName?: string) {
    super(detail);
    this.title = title;
    this.code = code;
    this.errorName = errorName;
  }
}

const ANCHOR_ERRORS: Record<number, ProgramErrorInfo> = {
  2006: { name: "ConstraintSeeds", message: "An account address did not match what the program derives. The client and the deployed program disagree on account layout." },
  3012: { name: "AccountNotInitialized", message: "A required token account does not exist yet." },
};

/**
 * Turn program logs into a named error. Flume and PREDICT both number their
 * errors from 6000, so the failing program id decides which table applies.
 */
export function explainLogs(
  logs: string[] | null | undefined,
  programs: { flume?: string | null; predict: string },
): TxError | null {
  if (!logs) return null;
  // The first failure is where the error started: a PREDICT failure inside a
  // router call is followed by the router's own failure line with the same code.
  let unknown: TxError | null = null;
  for (const line of logs) {
    const m = line.match(/Program (\w+) failed: custom program error: 0x([0-9a-fA-F]+)/);
    if (!m) continue;
    const code = parseInt(m[2], 16);
    const table = m[1] === programs.flume ? FLUME_ERRORS : m[1] === programs.predict ? PREDICT_ERRORS : {};
    const info = table[code] ?? ANCHOR_ERRORS[code];
    if (info) return new TxError(info.name, info.message, code, info.name);
    unknown = new TxError("Transaction rejected", `Program ${m[1]} returned error ${code}.`, code);
    break;
  }
  if (logs.some((l) => /exceeded CUs meter|Computational budget exceeded/i.test(l))) {
    return new TxError("Out of compute", "The transaction ran out of compute units before PREDICT finished pricing.");
  }
  if (logs.some((l) => /insufficient funds/i.test(l))) {
    return new TxError("Insufficient balance", "The wallet does not hold enough USDC or tokens for this order.");
  }
  return unknown;
}

/** Dry-run before asking for a signature, so a doomed order never opens the wallet. */
export async function simulateOrThrow(
  connection: Connection,
  tx: VersionedTransaction,
  programs: { flume?: string | null; predict: string },
): Promise<void> {
  const sim = await connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
  });
  if (!sim.value.err) return;
  const explained = explainLogs(sim.value.logs, programs);
  if (explained) throw explained;
  const err = JSON.stringify(sim.value.err);
  if (/AccountNotFound/.test(err)) {
    throw new TxError("Wallet not funded", "This wallet has no SOL on this cluster to pay the network fee.");
  }
  throw new TxError("Simulation failed", `The network rejected a dry run of this transaction (${err}).`);
}

/** Wallet and network failures, in plain words. */
export function explainError(e: unknown, programs: { flume?: string | null; predict: string }): TxError {
  if (e instanceof TxError) return e;
  const err = e as { name?: string; message?: string; logs?: string[] };
  const fromLogs = explainLogs(err?.logs, programs);
  if (fromLogs) return fromLogs;
  const msg = err?.message ?? String(e);
  if (/reject|denied|cancel/i.test(msg) || err?.name === "WalletSignTransactionError") {
    return new TxError("Signature declined", "The transaction was not signed. Nothing was sent.");
  }
  if (/block ?height exceeded|expired/i.test(msg)) {
    return new TxError("Transaction expired", "The network did not confirm it in time. Nothing moved; send it again.");
  }
  if (/failed to fetch|network|ECONN|429/i.test(msg)) {
    return new TxError("RPC unreachable", "The RPC endpoint did not respond. Check the connection and try again.");
  }
  return new TxError("Transaction failed", msg.slice(0, 240));
}
