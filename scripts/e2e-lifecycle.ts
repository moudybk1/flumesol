/**
 * One full market lifecycle against a live cluster, checked step by step:
 * create, seed, register a pass, verified and public trades, the cooldown
 * rejected on chain, three ways a bot can call PREDICT directly, resolve,
 * claim winnings, claim the LP Shield, and a rejected double claim.
 *
 *   RPC_URL=<endpoint> node scripts/e2e-lifecycle.ts
 *   KEYS=live MINT=3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ RPC_URL=https://api.devnet.solana.com node scripts/e2e-lifecycle.ts
 *
 * Keys come from .keys/ (admin = the router's upgrade authority, devnet-relayer,
 * devnet-verifier, bot, human, lp). KEYS=live uses the keys scripts/devnet-setup.sh
 * writes instead (devnet-relayer-live, devnet-verifier-live, arena-bot-live,
 * arena-human-live). MINT is the collateral mint, defaulting to
 * .keys/local-usdc-mint.json. Every wallet needs SOL and the bot, human and LP
 * need USDC of that mint. The market ends 12 minutes after it is created (PREDICT
 * refuses much shorter ones), so a run takes about 13 minutes. Prints one line
 * per check and exits 1 if any failed.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { PREDICT_DAO } from "../apps/web/lib/config.ts";
import { decodeFlumeConfig, flumePassPda } from "../apps/web/lib/flume/accounts.ts";
import {
  claimLpShieldIx,
  registerFlumePassIx,
  registrationMessage,
  swapPublicIx,
  swapVerifiedIx,
} from "../apps/web/lib/flume/program.ts";
import { withSwapPreamble } from "../apps/web/lib/flume/tx.ts";
import { PREDICT, PROGRAM, createMarketIxs, depositIx, fundSurplusIx, marketAddresses, predictIx, resolveIx, sweepIx } from "./admin.ts";

const webRequire = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { ComputeBudgetProgram, Connection, Ed25519Program, Keypair, PublicKey, SystemProgram, Transaction } =
  webRequire("@solana/web3.js");
const spl = webRequire("@solana/spl-token");
const anchor = webRequire("@anchor-lang/core");
const nacl = webRequire("tweetnacl");

const USDC = 1_000_000;
const RPC = process.env.RPC_URL;
if (!RPC) throw new Error("Set RPC_URL.");
const conn = new Connection(RPC, "confirmed");
const key = (name: string) =>
  Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(new URL(`../.keys/${name}.json`, import.meta.url), "utf8"))));
const live = process.env.KEYS === "live";
const [admin, relayer, verifier, bot, human, lp] = (
  live
    ? ["admin", "devnet-relayer-live", "devnet-verifier-live", "arena-bot-live", "arena-human-live", "lp"]
    : ["admin", "devnet-relayer", "devnet-verifier", "bot", "human", "lp"]
).map(key);
const mint = new PublicKey(process.env.MINT ?? key("local-usdc-mint").publicKey);
const bn = (n: number | bigint) => new anchor.BN(n.toString());
const ata = (m: any, owner: any) => spl.getAssociatedTokenAddressSync(m, owner, true);
const usd = (micro: number) => (micro / USDC).toFixed(4);

let failures = 0;
function check(ok: boolean, what: string, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}
async function balance(account: any): Promise<number> {
  const info = await conn.getTokenAccountBalance(account).catch(() => null);
  return info ? Number(info.value.amount) : 0;
}
/** Sends and confirms; returns the signature and, if the program rejected it, its logs. */
async function send(ixs: any[], signers: any[], skipPreflight = false) {
  const tx = new Transaction().add(...ixs);
  const latest = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = latest.blockhash;
  tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);
  try {
    const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight });
    const res = await conn.confirmTransaction({ signature: sig, ...latest }, "confirmed");
    if (!res.value.err) return { sig, err: null as string | null };
    const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    return { sig, err: (t?.meta?.logMessages ?? []).filter((l: string) => /failed|Error/.test(l)).join(" | ") };
  } catch (e: any) {
    return { sig: null, err: String(e?.transactionLogs?.filter((l: string) => /failed|Error/.test(l)).join(" | ") || e.message) };
  }
}

const now = () => Math.floor(Date.now() / 1000);
const marketId = BigInt(77_100_000 + (now() % 100_000));
const a = marketAddresses(marketId, mint);
const swapParams = (trader: any, direction: any, amountIn: number) => ({
  program: PROGRAM,
  predictProgram: PREDICT,
  predictDao: new PublicKey(PREDICT_DAO),
  trader: trader.publicKey,
  market: a.market,
  collateralMint: mint,
  yesMint: a.yesMint,
  noMint: a.noMint,
  marketVault: a.marketVault,
  direction,
  amountIn,
  minOutput: 0,
});
const preamble = (trader: any, ixs: any[]) => withSwapPreamble(trader.publicKey, { usdc: mint, yes: a.yesMint, no: a.noMint }, ixs, 1);
/** PREDICT `swap` called directly, skipping the router. `creator` replaces the creator_usdc slot. */
const directSwap = (trader: any, amountIn: number, creator: any) =>
  preamble(trader, [
    predictIx(
      "swap",
      { direction: { UsdcToYes: {} }, amount_in: bn(amountIn), min_output: bn(0) },
      {
        signer: trader.publicKey,
        market: a.market,
        collateral_mint: mint,
        yes_mint: a.yesMint,
        no_mint: a.noMint,
        vault: a.marketVault,
        user_collateral: ata(mint, trader.publicKey),
        user_yes: ata(a.yesMint, trader.publicKey),
        user_no: ata(a.noMint, trader.publicKey),
        dao_usdc: ata(mint, new PublicKey(PREDICT_DAO)),
        // Anchor reads the program's own id in an optional slot as "not passed".
        creator_usdc: creator ?? PREDICT,
      },
    ),
  ]);
const config = async () => decodeFlumeConfig((await conn.getAccountInfo(a.config))!.data);

async function main() {
  console.log(`market ${marketId} ${a.market.toBase58()} on ${RPC}`);
  // PREDICT rejects very short markets (InvalidDuration, 6012); 12 minutes is accepted.
  const endTs = now() + 720;

  // 1. Market, liquidity, surplus. The DAO's USDC account must exist for any swap.
  let r = await send(
    [
      ...createMarketIxs(admin.publicKey, mint, {
        marketId,
        endTs,
        name: "E2E lifecycle",
        initialPriceBps: 5000,
        verifier: verifier.publicKey,
        seedRentLamports: 100_000_000,
      }),
      spl.createAssociatedTokenAccountIdempotentInstruction(admin.publicKey, ata(mint, new PublicKey(PREDICT_DAO)), new PublicKey(PREDICT_DAO), mint),
    ],
    [admin],
  );
  check(!r.err, "create_flume_market CPI into PREDICT", r.err ?? r.sig!);
  r = await send([ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), depositIx(lp.publicKey, mint, marketId, 300 * USDC)], [lp]);
  check(!r.err, "LP deposits 300 USDC straight into PREDICT", r.err ?? "");
  r = await send([fundSurplusIx(admin.publicKey, mint, marketId, 5 * USDC)], [admin]);
  check(!r.err && (await config()).humanRebateSurplus === 5 * USDC, "fund_rebate_surplus books 5 USDC", r.err ?? "");

  // 2. A sandbox pass, paid for by the relayer.
  const nullifier = nacl.hash(Buffer.concat([Buffer.from("e2e"), human.publicKey.toBuffer(), Buffer.from(String(marketId))])).slice(0, 32);
  const expiryTs = now() + 60;
  const message = registrationMessage(human.publicKey, nullifier, expiryTs);
  const signature = nacl.sign.detached(message, verifier.secretKey);
  const pass = flumePassPda(PROGRAM, nullifier);
  r = await send(
    [
      Ed25519Program.createInstructionWithPublicKey({ publicKey: verifier.publicKey.toBytes(), message, signature }),
      registerFlumePassIx({ program: PROGRAM, payer: relayer.publicKey, trader: human.publicKey, flumeConfig: a.config, nullifier, expiryTs }),
    ],
    [relayer, human],
  );
  check(!r.err && Boolean(await conn.getAccountInfo(pass)), "register_flume_pass with an Ed25519 attestation, relayer pays", r.err ?? "");

  // 3. Verified buy: the rebate comes back in the same transaction.
  const humanUsdc = ata(mint, human.publicKey);
  let before = await balance(humanUsdc);
  r = await send(preamble(human, [swapVerifiedIx({ ...swapParams(human, "usdcToYes", 50 * USDC), flumePass: pass })]), [human]);
  const paid = before - (await balance(humanUsdc));
  check(!r.err && paid <= 50 * USDC, "swap_verified 50 USDC", r.err ?? `paid ${usd(paid)} USDC for a 50 USDC order: ${usd(50 * USDC - paid)} came back in the same transaction`);

  // 4. Again inside the 20 s cooldown, sent without a dry-run: the router rejects it on chain.
  r = await send(preamble(human, [swapVerifiedIx({ ...swapParams(human, "usdcToYes", 5 * USDC), flumePass: pass })]), [human], true);
  check(Boolean(r.sig) && /0x1773/.test(r.err ?? ""), "second verified swap within 20 s lands and fails with NullifierCooldownActive (6003)", r.sig ?? r.err ?? "");

  // 5. Public buy that pushes the price further from 50/50 pays the surcharge.
  const shieldBefore = (await config()).lpShieldPool;
  r = await send(preamble(bot, [swapPublicIx({ ...swapParams(bot, "usdcToYes", 30 * USDC), currentYesBps: 5000 })]), [bot]);
  check(!r.err && (await config()).lpShieldPool > shieldBefore, "swap_public 30 USDC adds to the LP Shield", r.err ?? `shield +${usd((await config()).lpShieldPool - shieldBefore)} USDC`);

  // 6. Three direct PREDICT swaps that skip the router.
  const dao = ata(mint, new PublicKey(PREDICT_DAO));
  const probe = async (label: string, creator: any) => {
    const [vault0, dao0, bot0] = await Promise.all([balance(a.vault), balance(dao), balance(ata(mint, bot.publicKey))]);
    const other0 = creator && !creator.equals(a.vault) ? await balance(creator) : 0;
    const res = await send(directSwap(bot, 20 * USDC, creator), [bot]);
    const [vault1, dao1, bot1] = await Promise.all([balance(a.vault), balance(dao), balance(ata(mint, bot.publicKey))]);
    const other1 = creator && !creator.equals(a.vault) ? await balance(creator) : 0;
    console.log(
      `      ${label}: ${res.err ? `REJECTED ${res.err.slice(0, 160)}` : "accepted"}; bot paid ${usd(bot0 - bot1)}, DAO +${usd(dao1 - dao0)}, Flume vault +${usd(vault1 - vault0)}${creator && !creator.equals(a.vault) ? `, other account +${usd(other1 - other0)}` : ""}`,
    );
    return { ok: !res.err, vault: vault1 - vault0, dao: dao1 - dao0 };
  };
  const withVault = await probe("creator_usdc = Flume vault", a.vault);
  check(withVault.ok && withVault.vault === 0.2 * USDC, "direct swap that names the vault pays it the 1% creator fee");
  const omitted = await probe("creator_usdc left out", null);
  check(!omitted.ok || omitted.vault > 0, "a direct swap cannot leave Flume's vault out", omitted.ok ? "PREDICT accepted it and the vault got nothing" : "PREDICT rejected it");
  // A second token account the authority PDA owns, not its associated one.
  const stray = Keypair.generate();
  const rent = await spl.getMinimumBalanceForRentExemptAccount(conn);
  await send(
    [
      SystemProgram.createAccount({ fromPubkey: bot.publicKey, newAccountPubkey: stray.publicKey, lamports: rent, space: spl.ACCOUNT_SIZE, programId: spl.TOKEN_PROGRAM_ID }),
      spl.createInitializeAccount3Instruction(stray.publicKey, mint, a.authority),
    ],
    [bot, stray],
  );
  await probe("creator_usdc = another account owned by the authority PDA", stray.publicKey);
  // PREDICT accepts that, so the router sweeps such accounts. Anyone may call it.
  const strayHeld = await balance(stray.publicKey);
  const shieldPre = (await config()).lpShieldPool;
  r = await send([sweepIx(mint, marketId, stray.publicKey)], [bot]);
  check(
    !r.err && (await balance(stray.publicKey)) === 0 && (await config()).lpShieldPool - shieldPre >= Math.floor(strayHeld * 0.8),
    "sweep_stray_fees moves a fee paid to a stray authority-owned account into the vault and books it",
    r.err ?? `${usd(strayHeld)} swept, LP Shield +${usd((await config()).lpShieldPool - shieldPre)}`,
  );

  // The next router call books whatever reached the vault.
  const tracked0 = (await config()).trackedVaultBalance;
  r = await send(preamble(bot, [swapPublicIx({ ...swapParams(bot, "usdcToNo", 1 * USDC), currentYesBps: 5000 })]), [bot]);
  const c = await config();
  check(!r.err && c.trackedVaultBalance === (await balance(a.vault)), "the next router call books bypass fees (sync_external_fees)", `tracked ${usd(tracked0)} -> ${usd(c.trackedVaultBalance)}, LP Shield ${usd(c.lpShieldPool)}`);

  // 7. Resolve after the end, then the claims.
  const wait = endTs - now() + 3;
  if (wait > 0) {
    console.log(`      waiting ${wait} s for the market to end`);
    await new Promise((res) => setTimeout(res, wait * 1000));
  }
  r = await send([resolveIx(admin.publicKey, mint, marketId, 1)], [admin]);
  check(!r.err, "resolve_market_admin YES through the authority PDA", r.err ?? "");

  const yes = await balance(ata(a.yesMint, human.publicKey));
  before = await balance(humanUsdc);
  r = await send(
    [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
      predictIx("claim_winnings", { amount: bn(yes) }, {
        signer: human.publicKey,
        market: a.market,
        collateral_mint: mint,
        yes_mint: a.yesMint,
        no_mint: a.noMint,
        vault: a.marketVault,
        user_yes: ata(a.yesMint, human.publicKey),
        user_no: ata(a.noMint, human.publicKey),
        user_collateral: humanUsdc,
      }),
    ],
    [human],
  );
  check(!r.err && (await balance(humanUsdc)) - before === yes, "claim_winnings pays 1 USDC per YES", r.err ?? `${usd(yes)} YES -> ${usd((await balance(humanUsdc)) - before)} USDC`);

  const shield = (await config()).lpShieldPool;
  const lpUsdc = ata(mint, lp.publicKey);
  before = await balance(lpUsdc);
  const claim = () => claimLpShieldIx({ program: PROGRAM, predictProgram: PREDICT, lpOwner: lp.publicKey, market: a.market, collateralMint: mint });
  r = await send([claim()], [lp]);
  const got = (await balance(lpUsdc)) - before;
  check(!r.err && got > 0 && got <= shield, "claim_lp_shield pays the LP its share", r.err ?? `${usd(got)} of ${usd(shield)} USDC`);
  r = await send([claim()], [lp]);
  check(Boolean(r.err), "a second claim_lp_shield is rejected", r.err?.slice(0, 120) ?? "accepted");

  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
