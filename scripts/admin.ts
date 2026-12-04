/**
 * Admin commands for flume_router, built from the IDL that `anchor build` emits.
 *
 *   RPC_URL=<endpoint> ADMIN_KEYPAIR=<path to keypair json> node scripts/admin.ts <command> [flags]
 *
 *   create-market  --market-id <u64> --end-ts <unix seconds> --name <1-64 bytes> --verifier <pubkey>
 *                  --mint <collateral mint> [--initial-price-bps 5000] [--seed-rent-sol 0.1]
 *   fund-surplus   --market-id <u64> --amount <USDC, e.g. 15>
 *   resolve        --market-id <u64> --side yes|no
 *   withdraw-treasury --market-id <u64> [--to <USDC token account>]
 *   close-out      --market-id <u64> [--to <USDC token account>]   (30 days after resolution: sweeps what LPs left unclaimed, the unspent surplus and the treasury)
 *   sweep          --market-id <u64>   (anyone: books fees a bot paid to a stray authority-owned account)
 *   create-control --market-id <u64> --end-ts <unix seconds> --name <1-64 bytes> --mint <collateral mint>
 *                  [--initial-price-bps 5000]
 *   deposit        --market-id <u64> --amount <USDC, e.g. 250> [--mint <collateral mint>] [--keypair <LP keypair json>]
 *
 * create-control makes a plain PREDICT market (PREDICT `initialize_market`, no router),
 * with the admin as its authority: the unprotected control pool of the HFT arena. Its
 * creator fee goes to the admin's own USDC account, created in the same transaction.
 * deposit is PREDICT `deposit_liquidity` into any market id, plain or Flume-wrapped,
 * from the admin or from the LP named by --keypair; --mint defaults to the market's own.
 *
 * ADMIN_KEYPAIR defaults to ~/.config/solana/id.json. For create-market it must be
 * the program's upgrade authority; it becomes the market's admin, the only key
 * that can resolve it or withdraw its treasury. withdraw-treasury pays the admin's
 * own USDC account unless --to names another. Every command is simulated first and
 * sent only if that passes.
 *
 * Uses the web app's installed Solana packages (`npm install` in apps/web) and
 * its address derivations, so this file and the app cannot drift apart.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { PREDICT_PROGRAM_ID } from "../apps/web/lib/config.ts";
import { authoritySignerPda, decodeFlumeConfig, flumeConfigPda, shieldSnapshotPda, telemetryPda } from "../apps/web/lib/flume/accounts.ts";

const webRequire = createRequire(new URL("../apps/web/package.json", import.meta.url));
const {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} = webRequire("@solana/web3.js");
const spl = webRequire("@solana/spl-token");
const anchor = webRequire("@anchor-lang/core");

const idlPath = fileURLToPath(new URL("../target/idl/flume_router.json", import.meta.url));
if (!existsSync(idlPath)) throw new Error("target/idl/flume_router.json is missing: run `anchor build`");
export const idl = JSON.parse(readFileSync(idlPath, "utf8"));

/** The router's address: whatever the built program declares. */
export const PROGRAM = new PublicKey(idl.address);
export const PREDICT = new PublicKey(PREDICT_PROGRAM_ID);
export const METAPLEX = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
export const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const USDC = 1_000_000;

const coder = new anchor.BorshInstructionCoder(idl);

const predictIdlPath = fileURLToPath(new URL("../apps/web/node_modules/@pm-amm/sdk/src/idl/pm_amm.json", import.meta.url));
if (!existsSync(predictIdlPath)) throw new Error("PREDICT's IDL is missing: run `npm install` in apps/web");
export const predictIdl = JSON.parse(readFileSync(predictIdlPath, "utf8"));
const predictCoder = new anchor.BorshInstructionCoder(predictIdl);
/** PREDICT `Market` and `LpPosition` accounts, decoded with PREDICT's own IDL. */
export const predictAccounts = new anchor.BorshAccountsCoder(predictIdl);
const bn = (n: number | bigint) => new anchor.BN(n.toString());
const pda = (seeds: Uint8Array[], program: any) => PublicKey.findProgramAddressSync(seeds, program)[0];

/** An instruction built from an IDL: its account order and flags, its argument encoding. */
export function idlIx(from: any, encoder: any, name: string, args: object, accounts: Record<string, any>) {
  const def = from.instructions.find((i: any) => i.name === name);
  if (!def) throw new Error(`the ${from.metadata.name} IDL has no instruction ${name}`);
  const keys = def.accounts.map((a: any) => {
    const pubkey = accounts[a.name] ?? (a.address ? new PublicKey(a.address) : null);
    if (!pubkey) throw new Error(`${name}: no address given for ${a.name}`);
    return { pubkey, isWritable: Boolean(a.writable), isSigner: Boolean(a.signer) };
  });
  return new TransactionInstruction({ programId: new PublicKey(from.address), keys, data: encoder.encode(name, args) });
}
export const routerIx = (name: string, args: object, accounts: Record<string, any>) =>
  idlIx(idl, coder, name, args, accounts);
/** An instruction for PREDICT itself, built from PREDICT's IDL. */
export const predictIx = (name: string, args: object, accounts: Record<string, any>) =>
  idlIx(predictIdl, predictCoder, name, args, accounts);

/** Every address that belongs to market `marketId` with collateral `mint`. */
export function marketAddresses(marketId: bigint, mint: any) {
  const id = Buffer.alloc(8);
  id.writeBigUInt64LE(marketId);
  const market = pda([Buffer.from("market"), id], PREDICT);
  const yesMint = pda([Buffer.from("yes_mint"), market.toBuffer()], PREDICT);
  const noMint = pda([Buffer.from("no_mint"), market.toBuffer()], PREDICT);
  const metadata = (m: any) => pda([Buffer.from("metadata"), METAPLEX.toBuffer(), m.toBuffer()], METAPLEX);
  const config = flumeConfigPda(PROGRAM, market);
  const authority = authoritySignerPda(PROGRAM, config);
  return {
    market,
    yesMint,
    noMint,
    marketVault: pda([Buffer.from("vault"), market.toBuffer()], PREDICT),
    yesMetadata: metadata(yesMint),
    noMetadata: metadata(noMint),
    config,
    /** The 0-byte PDA that is the market's authority on PREDICT. */
    authority,
    telemetry: telemetryPda(PROGRAM, market),
    /** Created at resolution: total LP shares then, and LP Shield paid since. */
    snapshot: shieldSnapshotPda(PROGRAM, config),
    /** The router's vault: the authority PDA's USDC account, where PREDICT pays the creator fee. */
    vault: spl.getAssociatedTokenAddressSync(mint, authority, true),
    programData: pda([PROGRAM.toBuffer()], UPGRADEABLE_LOADER),
  };
}

export interface NewMarket {
  marketId: bigint;
  endTs: number;
  name: string;
  initialPriceBps: number;
  /** Ed25519 key whose attestations register Flume Passes. */
  verifier: any;
  /** Lent to the authority PDA to pay PREDICT's account rent; what is not spent comes back. */
  seedRentLamports: number;
}

/** `create_flume_market`. `overrides` replaces accounts by IDL name. */
export function createMarketIxs(admin: any, mint: any, m: NewMarket, overrides: Record<string, any> = {}) {
  const a = marketAddresses(m.marketId, mint);
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }),
    routerIx(
      "create_flume_market",
      {
        market_id: bn(m.marketId),
        end_ts: bn(m.endTs),
        name: m.name,
        initial_price_bps: m.initialPriceBps,
        verifier_pubkey: [...m.verifier.toBytes()],
        seed_rent_lamports: bn(m.seedRentLamports),
      },
      {
        admin,
        flume_config: a.config,
        authority_signer: a.authority,
        telemetry: a.telemetry,
        market: a.market,
        collateral_mint: mint,
        yes_mint: a.yesMint,
        no_mint: a.noMint,
        market_vault: a.marketVault,
        yes_metadata: a.yesMetadata,
        no_metadata: a.noMetadata,
        creator_usdc: a.vault,
        predict_program: PREDICT,
        token_metadata_program: METAPLEX,
        token_program: spl.TOKEN_PROGRAM_ID,
        associated_token_program: spl.ASSOCIATED_TOKEN_PROGRAM_ID,
        system_program: SystemProgram.programId,
        rent: SYSVAR_RENT_PUBKEY,
        program: PROGRAM,
        program_data: a.programData,
        ...overrides,
      },
    ),
  ];
}

/** `fund_rebate_surplus`: `amount` raw USDC units from `funder`'s token account. */
export function fundSurplusIx(funder: any, mint: any, marketId: bigint, amount: number) {
  const a = marketAddresses(marketId, mint);
  return routerIx(
    "fund_rebate_surplus",
    { amount: bn(amount) },
    {
      funder,
      flume_config: a.config,
      authority_signer: a.authority,
      telemetry: a.telemetry,
      collateral_mint: mint,
      funder_usdc: spl.getAssociatedTokenAddressSync(mint, funder, true),
      creator_usdc: a.vault,
      token_program: spl.TOKEN_PROGRAM_ID,
    },
  );
}

/** `sweep_stray_fees`: move a stray authority-owned account's balance into the vault. Anyone may sign. */
export function sweepIx(mint: any, marketId: bigint, stray: any) {
  const a = marketAddresses(marketId, mint);
  return routerIx(
    "sweep_stray_fees",
    {},
    {
      flume_config: a.config,
      authority_signer: a.authority,
      telemetry: a.telemetry,
      collateral_mint: mint,
      stray_usdc: stray,
      creator_usdc: a.vault,
      token_program: spl.TOKEN_PROGRAM_ID,
    },
  );
}

/** `resolve_market_admin`. `winningSide`: 1 = YES, 2 = NO. */
export function resolveIx(admin: any, mint: any, marketId: bigint, winningSide: number) {
  const a = marketAddresses(marketId, mint);
  return routerIx(
    "resolve_market_admin",
    { winning_side: winningSide },
    {
      admin,
      flume_config: a.config,
      authority_signer: a.authority,
      telemetry: a.telemetry,
      market: a.market,
      collateral_mint: mint,
      creator_usdc: a.vault,
      predict_program: PREDICT,
      snapshot: a.snapshot,
      token_program: spl.TOKEN_PROGRAM_ID,
    },
  );
}

/** `close_out_market`: 30 days after resolution, everything left in the vault to `destination`. */
export function closeOutIx(admin: any, mint: any, marketId: bigint, destination: any) {
  const a = marketAddresses(marketId, mint);
  return routerIx(
    "close_out_market",
    {},
    {
      admin,
      flume_config: a.config,
      authority_signer: a.authority,
      snapshot: a.snapshot,
      collateral_mint: mint,
      creator_usdc: a.vault,
      destination_usdc: destination,
      token_program: spl.TOKEN_PROGRAM_ID,
    },
  );
}

/** `withdraw_treasury`: the whole protocol treasury to `destination`, a token account of `mint`. */
export function withdrawTreasuryIx(admin: any, mint: any, marketId: bigint, destination: any) {
  const a = marketAddresses(marketId, mint);
  return routerIx(
    "withdraw_treasury",
    {},
    {
      admin,
      flume_config: a.config,
      authority_signer: a.authority,
      telemetry: a.telemetry,
      collateral_mint: mint,
      creator_usdc: a.vault,
      destination_usdc: destination,
      token_program: spl.TOKEN_PROGRAM_ID,
    },
  );
}

/**
 * A plain PREDICT market with `admin` as its authority, no router in front: PREDICT
 * `initialize_market`, after creating the admin's USDC account that its swaps pay the
 * creator fee into.
 */
export function createControlIxs(admin: any, mint: any, m: Omit<NewMarket, "verifier" | "seedRentLamports">) {
  const a = marketAddresses(m.marketId, mint);
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }),
    spl.createAssociatedTokenAccountIdempotentInstruction(admin, spl.getAssociatedTokenAddressSync(mint, admin, true), admin, mint),
    predictIx(
      "initialize_market",
      { market_id: bn(m.marketId), end_ts: bn(m.endTs), name: m.name, initial_price_bps: m.initialPriceBps },
      {
        authority: admin,
        market: a.market,
        collateral_mint: mint,
        yes_mint: a.yesMint,
        no_mint: a.noMint,
        vault: a.marketVault,
        yes_metadata: a.yesMetadata,
        no_metadata: a.noMetadata,
      },
    ),
  ];
}

/** PREDICT `deposit_liquidity`: `amount` raw USDC units from `lp`'s token account. */
export function depositIx(lp: any, mint: any, marketId: bigint, amount: number) {
  const a = marketAddresses(marketId, mint);
  return predictIx(
    "deposit_liquidity",
    { amount: bn(amount) },
    {
      signer: lp,
      market: a.market,
      collateral_mint: mint,
      vault: a.marketVault,
      user_collateral: spl.getAssociatedTokenAddressSync(mint, lp, true),
      lp_position: pda([Buffer.from("lp"), a.market.toBuffer(), lp.toBuffer()], PREDICT),
    },
  );
}

// ---------------------------------------------------------------- command line

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      "market-id": { type: "string" },
      "end-ts": { type: "string" },
      name: { type: "string" },
      verifier: { type: "string" },
      mint: { type: "string" },
      "initial-price-bps": { type: "string", default: "5000" },
      "seed-rent-sol": { type: "string", default: "0.1" },
      amount: { type: "string" },
      side: { type: "string" },
      to: { type: "string" },
      keypair: { type: "string" },
    },
  });
  const need = (flag: keyof typeof values) => {
    const value = values[flag];
    if (!value) throw new Error(`--${flag} is required. Usage is at the top of scripts/admin.ts.`);
    return value;
  };
  if (!process.env.RPC_URL) throw new Error("Set RPC_URL to the cluster's RPC endpoint.");
  const connection = new Connection(process.env.RPC_URL, "confirmed");
  const keypairPath = values.keypair ?? process.env.ADMIN_KEYPAIR ?? `${homedir()}/.config/solana/id.json`;
  const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keypairPath, "utf8"))));
  const marketId = BigInt(need("market-id"));

  /** The market's collateral mint, read from its FlumeConfig. */
  const mintOf = async () => {
    const market = marketAddresses(marketId, PublicKey.default).market;
    const account = await connection.getAccountInfo(flumeConfigPda(PROGRAM, market));
    if (!account) throw new Error(`Market ${marketId} has no FlumeConfig under program ${PROGRAM.toBase58()}.`);
    return decodeFlumeConfig(account.data).collateralMint;
  };

  let ixs: any[];
  switch (positionals[0]) {
    case "create-market": {
      const mint = new PublicKey(need("mint"));
      const m: NewMarket = {
        marketId,
        endTs: Number(need("end-ts")),
        name: need("name"),
        initialPriceBps: Number(values["initial-price-bps"]),
        verifier: new PublicKey(need("verifier")),
        seedRentLamports: Math.round(Number(values["seed-rent-sol"]) * 1e9),
      };
      const nameBytes = Buffer.byteLength(m.name);
      if (nameBytes < 1 || nameBytes > 64) throw new Error("--name must be 1 to 64 bytes.");
      if (!(m.initialPriceBps > 0 && m.initialPriceBps < 10_000)) throw new Error("--initial-price-bps must be 1 to 9999.");
      if (!(m.endTs > Date.now() / 1000)) throw new Error("--end-ts must be a unix time in the future, in seconds.");
      ixs = createMarketIxs(admin.publicKey, mint, m);
      const a = marketAddresses(marketId, mint);
      for (const [label, key] of Object.entries({ market: a.market, flumeConfig: a.config, vault: a.vault }))
        console.log(`${label}: ${key.toBase58()}`);
      break;
    }
    case "fund-surplus":
      ixs = [fundSurplusIx(admin.publicKey, await mintOf(), marketId, Math.round(Number(need("amount")) * USDC))];
      break;
    case "resolve": {
      const side = { yes: 1, no: 2 }[need("side")];
      if (!side) throw new Error("--side must be yes or no.");
      ixs = [resolveIx(admin.publicKey, await mintOf(), marketId, side)];
      break;
    }
    case "sweep": {
      // Every token account of the market's mint that the authority PDA owns, other than its vault.
      const mint = await mintOf();
      const a = marketAddresses(marketId, mint);
      const owned = await connection.getTokenAccountsByOwner(a.authority, { mint }, "confirmed");
      const strays = owned.value.filter((t: any) => !t.pubkey.equals(a.vault) && spl.AccountLayout.decode(t.account.data).amount > 0n);
      if (!strays.length) {
        console.log("No stray fee accounts with a balance.");
        return;
      }
      ixs = strays.map((t: any) => sweepIx(mint, marketId, t.pubkey));
      break;
    }
    case "withdraw-treasury":
    case "close-out": {
      const mint = await mintOf();
      const own = spl.getAssociatedTokenAddressSync(mint, admin.publicKey);
      const build = positionals[0] === "close-out" ? closeOutIx : withdrawTreasuryIx;
      ixs = [build(admin.publicKey, mint, marketId, values.to ? new PublicKey(values.to) : own)];
      // The admin's own account may not exist yet; one named with --to must.
      if (!values.to) ixs.unshift(spl.createAssociatedTokenAccountIdempotentInstruction(admin.publicKey, own, admin.publicKey, mint));
      break;
    }
    case "create-control": {
      const mint = new PublicKey(need("mint"));
      const m = {
        marketId,
        endTs: Number(need("end-ts")),
        name: need("name"),
        initialPriceBps: Number(values["initial-price-bps"]),
      };
      const nameBytes = Buffer.byteLength(m.name);
      if (nameBytes < 1 || nameBytes > 64) throw new Error("--name must be 1 to 64 bytes.");
      if (!(m.initialPriceBps > 0 && m.initialPriceBps < 10_000)) throw new Error("--initial-price-bps must be 1 to 9999.");
      if (!(m.endTs > Date.now() / 1000)) throw new Error("--end-ts must be a unix time in the future, in seconds.");
      ixs = createControlIxs(admin.publicKey, mint, m);
      console.log(`market: ${marketAddresses(marketId, mint).market.toBase58()}`);
      break;
    }
    case "deposit": {
      const amount = Math.round(Number(need("amount")) * USDC);
      if (!(amount > 0)) throw new Error("--amount must be a positive USDC amount.");
      let mint = values.mint ? new PublicKey(values.mint) : null;
      if (!mint) {
        const account = await connection.getAccountInfo(marketAddresses(marketId, PublicKey.default).market);
        if (!account) throw new Error(`PREDICT has no market ${marketId} on this cluster.`);
        mint = predictAccounts.decode("Market", account.data).collateral_mint;
      }
      // PREDICT re-solves the curve on deposit; the default 200k compute units run out.
      ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), depositIx(admin.publicKey, mint, marketId, amount)];
      break;
    }
    default:
      throw new Error("Commands: create-market, fund-surplus, resolve, withdraw-treasury, sweep, create-control, deposit. Usage is at the top of scripts/admin.ts.");
  }

  const tx = new Transaction().add(...ixs);
  tx.feePayer = admin.publicKey;
  const simulated = await connection.simulateTransaction(tx, [admin]);
  if (simulated.value.err) {
    console.error(simulated.value.logs?.join("\n"));
    throw new Error(`Simulation failed, nothing was sent: ${JSON.stringify(simulated.value.err)}`);
  }
  console.log(`sent: ${await sendAndConfirmTransaction(connection, tx, [admin])}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
