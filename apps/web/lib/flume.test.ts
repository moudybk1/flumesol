/**
 * Checks for the pricing, fee and router-model code. Run with `npm test`.
 * These are the numbers the UI shows before a signature, so they get a check.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { estimateSwapOutput } from "@pm-amm/sdk/math";
import { Keypair } from "@solana/web3.js";
import nacl from "tweetnacl";
import { FLUME_PASS_SIZE, PASS_WALLET_OFFSET, decodeFlumePass } from "./flume/accounts.ts";
import { DISCRIMINATORS, registrationMessage } from "./flume/program.ts";
import { TxError, explainLogs } from "./flume/tx.ts";
import { parseUsdc } from "./format.ts";
import { attest, sandboxVerifier, verifierFor } from "./server/keys.ts";
import { simClaimShield, simDeposit, simIssuePass, simReset, simResolve, simStore, simSwap } from "./sim/store.ts";
import { capitalPhi, expectedDailyLvr, lEffAt, poolState, poolValue, quoteSwap, reservesAtPrice, swapOnCurve } from "./pmamm.ts";
import { EMPTY_PASS, priceToBps, quotePublic, quoteVerified, surchargeBps } from "./flume/fees.ts";
import { RouterError, createMarket, predictSwap, swapPublic, swapVerified, syncExternalFees } from "./sim/engine.ts";
import { runArenaModel } from "./sim/arena.ts";

const USDC = 1_000_000;
const market = (priceBps = 5000, surplus = 15 * USDC) =>
  createMarket({
    id: "t",
    name: "t",
    priceBps,
    liquidity: 500 * USDC,
    endTs: 86_400,
    now: 0,
    protectedByFlume: true,
    surplus,
  });

test("curve output matches the PREDICT SDK's estimator on buys", () => {
  const s = poolState(market(6200).pool, 100);
  for (const [dir, side] of [["usdcToYes", "yes"], ["usdcToNo", "no"]] as const) {
    const ours = swapOnCurve(s, dir, 25 * USDC).out;
    const theirs = estimateSwapOutput(s.x, s.y, s.lEff, 25 * USDC, side).output;
    assert.ok(Math.abs(ours - theirs) / theirs < 1e-6, `${dir}: ${ours} vs ${theirs}`);
  }
});

test("a market opens at its seed price and reserves decay with time", () => {
  const m = market(6200);
  assert.ok(Math.abs(poolState(m.pool, 0).price - 0.62) < 1e-4);
  const later = poolState(m.pool, 43_200);
  assert.ok(Math.abs(later.price - 0.62) < 1e-4, "price holds while liquidity decays");
  assert.ok(later.lEff < poolState(m.pool, 0).lEff);
});

test("expected 24 h LVR follows the paper far from expiry and never exceeds the pool near it", () => {
  const long = createMarket({ id: "l", name: "l", priceBps: 5000, liquidity: 500 * USDC, endTs: 30 * 86_400, now: 0, protectedByFlume: true, surplus: 0 });
  const far = poolState(long.pool, 0);
  const paperRate = poolValue(far) / (2 * 30); // V / (2T) per day
  assert.ok(Math.abs(expectedDailyLvr(far) - paperRate) / paperRate < 0.02, `${expectedDailyLvr(far)} vs ${paperRate}`);
  // Ten minutes left: the old per-day rate read 72x the pool. Now it is bounded by it.
  const near = poolState(market().pool, 86_400 - 600);
  assert.ok(expectedDailyLvr(near) <= poolValue(near) + 1, `${expectedDailyLvr(near)} vs pool ${poolValue(near)}`);
  assert.equal(expectedDailyLvr(poolState(market().pool, 86_400)), 0, "nothing left to lose once it has ended");
});

test("a pool seeded after its market was created quotes what PREDICT paid, not a rescale from the stale timestamp", () => {
  // Measured on a local chain running PREDICT's own program. The pool was seeded with 300 USDC about
  // 21 s after its market was created, so lastAccrualTs predates the reserves. Rescaling them from
  // lastAccrualTs quoted 34.36 (market 6) and 4.88 (market 4); PREDICT paid 38.416 and 19.400.
  const seeded = (lZero: number, endTs: number, openSecs: number) => ({
    lZero, reserveYes: 300 * USDC, reserveNo: 300 * USDC, endTs, lastAccrualTs: endTs - openSecs,
  });
  const market6 = seeded(19_560_230.63, 1_796_306_024, 1499);
  const out6 = quoteSwap(poolState(market6, market6.endTs - 1474), "usdcToYes", 20 * USDC).out;
  assert.ok(Math.abs(out6 - 38_416_000) < 5_000, `quoted ${out6}`);
  const market4 = seeded(28_732_002.958, 1_796_304_934, 720);
  const out4 = quoteSwap(poolState(market4, market4.endTs - 680), "usdcToYes", 10 * USDC).out;
  assert.ok(Math.abs(out4 - 19_400_000) < 5_000, `quoted ${out4}`);
});

test("a late-seeded skewed pool shows the price its quotes start from; the surcharge keeps the router's reading", () => {
  // Seeded at 80% YES 40 s after a 12-minute market opened: lastAccrualTs predates the reserves.
  const endTs = 10_000;
  const created = endTs - 720;
  const lZero = (25_000 * USDC) / Math.sqrt(720);
  const r = reservesAtPrice(0.8, lEffAt(lZero, endTs, created + 40));
  const s = poolState({ lZero, reserveYes: r.x, reserveNo: r.y, endTs, lastAccrualTs: created }, created + 45);
  assert.ok(Math.abs(s.price - 0.8) < 1e-6, `shown ${s.price}`);
  assert.ok(Math.abs(s.price - capitalPhi((s.y - s.x) / s.lEff)) < 1e-9, "price is the rebuilt pool's own");
  assert.ok(Math.abs(quoteSwap(s, "usdcToYes", 1).priceAfter - s.price) < 1e-6, "a dust buy starts at the shown price");
  // flume_router still reads the stale scaling, about two thirds of a point lower here.
  assert.ok(s.price - s.routerPrice > 0.005, `router ${s.routerPrice}`);
  const tel = { lastYesPriceBps: priceToBps(s.routerPrice), lastUpdateSlot: 0 };
  assert.equal(quotePublic(s, tel, "usdcToYes", 20 * USDC, 0).surcharge.bps, surchargeBps(priceToBps(s.routerPrice), tel.lastYesPriceBps, 0, "usdcToYes").bps);
});

test("buying then selling on the curve returns the input, fees aside", () => {
  const s = poolState(market().pool, 0);
  const buy = swapOnCurve(s, "usdcToYes", 10 * USDC);
  const sell = swapOnCurve({ ...s, x: buy.x, y: buy.y }, "yesToUsdc", buy.out);
  assert.ok(Math.abs(sell.out - 10 * USDC) < 2, `got ${sell.out}`);
});

test("PREDICT takes 2% of the USDC leg on buys and on sells", () => {
  const s = poolState(market().pool, 0);
  const buy = quoteSwap(s, "usdcToYes", 100 * USDC);
  assert.equal(buy.fee, 2 * USDC);
  const sell = quoteSwap(s, "yesToUsdc", 100 * USDC);
  assert.equal(sell.fee, Math.floor(((sell.out + sell.fee) * 200) / 10_000));
  assert.equal(quoteSwap(s, "yesToNo", 100 * USDC).fee, 0);
});

test("surcharge: zero when rebalancing, 25 bps floor, slot velocity, 100 bps cap", () => {
  assert.deepEqual(surchargeBps(6000, 6000, 100, "usdcToNo"), { bps: 0, worsensSkew: false });
  assert.deepEqual(surchargeBps(5200, 5000, 1, "usdcToYes"), { bps: 0, worsensSkew: false });
  assert.equal(surchargeBps(6000, 6000, 100, "usdcToYes").bps, 25);
  assert.equal(surchargeBps(6000, 5980, 10, "usdcToYes").bps, 25 + 2 * 20);
  assert.equal(surchargeBps(6000, 5980, 25, "usdcToYes").bps, 25 + 10);
  assert.equal(surchargeBps(4000, 4100, 3, "usdcToNo").bps, 100);
  assert.equal(surchargeBps(6000, 6000, 100, "yesToUsdc").bps, 0);
});

test("verified entry: 2% fee, 1% rebate, 1% boost, 0% effective", () => {
  const m = market();
  const q = quoteVerified(poolState(m.pool, 100), m.config!, EMPTY_PASS, "usdcToYes", 100 * USDC, 100);
  assert.equal(q.predictFee, 2 * USDC);
  assert.equal(q.baseRebate, 1 * USDC);
  assert.equal(q.boost, 1 * USDC);
  assert.equal(q.effectiveFeeBps, 0);
  assert.equal(q.block, null);
});

test("verified entry degrades to 1% when the surplus is empty, and never blocks", () => {
  const m = market(5000, 0);
  const q = quoteVerified(poolState(m.pool, 100), m.config!, EMPTY_PASS, "usdcToYes", 100 * USDC, 100);
  assert.equal(q.boost, 0);
  assert.equal(q.effectiveFeeBps, 100);
  assert.equal(q.boostCovered, false);
  const r = swapVerified(m, { ...EMPTY_PASS }, "usdcToYes", 100 * USDC, 100, 250);
  assert.equal(r.effectiveFee, 1 * USDC);
});

test("verified exit gets the 1% rebate but no boost", () => {
  const m = market();
  const q = quoteVerified(poolState(m.pool, 100), m.config!, EMPTY_PASS, "yesToUsdc", 50 * USDC, 100);
  assert.equal(q.boost, 0);
  assert.equal(q.effectiveFeeBps, 100);
});

test("the quote is what the router model executes", () => {
  const m = market();
  const pass = { ...EMPTY_PASS };
  const q = quoteVerified(poolState(m.pool, 500), m.config!, pass, "usdcToNo", 80 * USDC, 500);
  const r = swapVerified(m, pass, "usdcToNo", 80 * USDC, 500, 1250);
  assert.equal(r.swap.out, q.swap.out);
  assert.equal(r.baseRebate + r.boost, q.baseRebate + q.boost);

  const m2 = market(6400);
  const pq = quotePublic(poolState(m2.pool, 500), m2.telemetry, "usdcToYes", 300 * USDC, 1250);
  const pr = swapPublic(m2, "usdcToYes", 300 * USDC, 500, 1250);
  assert.equal(pr.swap.out, pq.swap.out);
  assert.equal(pr.totalFee, pq.totalFee);
});

test("rate limits: cooldown 6003, size cap 6005, hourly cap 6006, daily boost cap", () => {
  const m = market(5000, 50 * USDC);
  const pass = { ...EMPTY_PASS };
  swapVerified(m, pass, "usdcToYes", 250 * USDC, 100, 1);
  assert.throws(() => swapVerified(m, pass, "usdcToYes", USDC, 110, 2), (e: RouterError) => e.code === 6003);
  assert.throws(() => swapVerified(m, pass, "usdcToYes", 251 * USDC, 130, 3), (e: RouterError) => e.code === 6005);
  swapVerified(m, pass, "usdcToYes", 250 * USDC, 130, 4);
  swapVerified(m, pass, "usdcToYes", 250 * USDC, 160, 5);
  swapVerified(m, pass, "usdcToYes", 250 * USDC, 190, 6);
  // About 980 USDC still counts after 90 s of draining: 25 more is over the 1,000 cap.
  assert.throws(() => swapVerified(m, pass, "usdcToYes", 25 * USDC, 220, 7), (e: RouterError) => e.code === 6006);
  assert.equal(pass.dayBonusClaimed, 5 * USDC, "boost stops at $5 per human per 24h");
  // A rejected order leaves the pass untouched.
  assert.equal(pass.totalTrades, 4);
});

test("a buy-then-sell round trip loses money for a verified wash trader", () => {
  const m = market();
  const pass = { ...EMPTY_PASS };
  const buy = swapVerified(m, pass, "usdcToYes", 100 * USDC, 100, 1);
  const sell = swapVerified(m, pass, "yesToUsdc", buy.swap.out, 130, 80);
  const spent = 100 * USDC - (buy.baseRebate + buy.boost);
  const back = sell.swap.out + sell.baseRebate;
  assert.ok(back < spent - 0.9 * USDC, `round trip returned ${back} for ${spent}`);
});

test("a direct call to PREDICT still pays the vault: 80% shield, 20% surplus", () => {
  const m = market(5000, 0);
  predictSwap(m, "usdcToYes", 200 * USDC, 100);
  assert.equal(m.vault, 2 * USDC, "1% creator fee arrived without the router");
  assert.equal(syncExternalFees(m), 2 * USDC);
  assert.equal(m.config!.lpShieldPool, 1.6 * USDC);
  assert.equal(m.config!.humanRebateSurplus, 0.4 * USDC);
  assert.equal(m.telemetry.bypassFeesCaptured, 2 * USDC);
});

test("the vault always equals what the router has booked", () => {
  const m = market(6100, 10 * USDC);
  const pass = { ...EMPTY_PASS };
  predictSwap(m, "usdcToNo", 90 * USDC, 50);
  swapVerified(m, pass, "usdcToYes", 120 * USDC, 100, 250);
  swapPublic(m, "usdcToYes", 400 * USDC, 140, 300);
  swapPublic(m, "noToUsdc", 30 * USDC, 180, 420);
  const c = m.config!;
  assert.equal(m.vault, c.trackedVaultBalance);
  assert.equal(m.vault, c.lpShieldPool + c.humanRebateSurplus + c.protocolTreasuryAccrued);
});

test("arena model: reproducible, control bleeds, Flume pool ends ahead, Sybils rejected", () => {
  const a = runArenaModel(7);
  assert.deepEqual(a, runArenaModel(7));
  const last = a[a.length - 1];
  assert.equal(last.action, "RUN_COMPLETE");
  assert.ok(last.controlLpPnlUsdc < 0);
  assert.ok(last.protectedLpPnlUsdc > last.controlLpPnlUsdc);
  assert.ok(last.lpShieldUsdc > 0);
  assert.deepEqual(a.filter((t) => t.action === "SYBIL_BLOCKED").map((t) => t.errorCode), [6003, 6004]);
  assert.ok(a.some((t) => t.action === "BYPASS_BOT_CAPTURED"));
});

test("instruction discriminators are Anchor's sha256('global:<name>')[0..8]", () => {
  for (const [name, hex] of Object.entries(DISCRIMINATORS)) {
    assert.equal(createHash("sha256").update(`global:${name}`).digest("hex").slice(0, 16), hex, name);
  }
});

test("FlumePass decodes with the bound wallet at byte 40", () => {
  const wallet = Keypair.generate().publicKey;
  const d = Buffer.alloc(FLUME_PASS_SIZE);
  wallet.toBuffer().copy(d, PASS_WALLET_OFFSET);
  d.writeBigInt64LE(1234n, 112);
  d.writeBigUInt64LE(250_000_000n, 128);
  d.writeUInt32LE(9, 152);
  d.writeBigUInt64LE(4_200_000n, 156);
  const pass = decodeFlumePass(d);
  assert.ok(pass.boundWallet.equals(wallet));
  assert.equal(pass.lastTradeTs, 1234);
  assert.equal(pass.hourWindowVolume, 250 * USDC);
  assert.equal(pass.totalTrades, 9);
  assert.equal(pass.totalFeesSaved, 4.2 * USDC);
  assert.throws(() => decodeFlumePass(d.subarray(0, 100)), /165/);
});

test("an attestation is 84 bytes binding wallet, nullifier and expiry, signed by the verifier", () => {
  const verifier = Keypair.generate();
  const wallet = Keypair.generate().publicKey;
  const nullifier = new Uint8Array(32).fill(3);
  const att = attest(verifier, wallet, nullifier);
  const msg = Buffer.from(att.messageBase64, "base64");
  assert.equal(msg.length, 84);
  assert.deepEqual(msg, registrationMessage(wallet, nullifier, att.expiryTs));
  assert.ok(nacl.sign.detached.verify(msg, Buffer.from(att.signatureBase64, "base64"), verifier.publicKey.toBytes()));
  assert.notDeepEqual(msg, registrationMessage(Keypair.generate().publicKey, nullifier, att.expiryTs));
});

test("the devnet sandbox never signs with a key that mainnet markets trust", () => {
  const names = ["VERIFIER_ED25519_SECRET_KEY", "DEVNET_SANDBOX_VERIFIER_SECRET_KEY"] as const;
  const saved = names.map((n) => process.env[n]);
  const set = (name: (typeof names)[number], key?: Keypair) => {
    if (key) process.env[name] = JSON.stringify([...key.secretKey]);
    else delete process.env[name];
  };
  try {
    const main = Keypair.generate();
    const sandbox = Keypair.generate();
    set("VERIFIER_ED25519_SECRET_KEY", main);
    set("DEVNET_SANDBOX_VERIFIER_SECRET_KEY");
    assert.equal(sandboxVerifier(), null, "no dedicated sandbox key");
    set("DEVNET_SANDBOX_VERIFIER_SECRET_KEY", main);
    assert.equal(sandboxVerifier(), null, "the mainnet key is refused");
    set("DEVNET_SANDBOX_VERIFIER_SECRET_KEY", sandbox);
    assert.ok(sandboxVerifier()!.publicKey.equals(sandbox.publicKey));
    assert.ok(verifierFor("mainnet-beta")!.publicKey.equals(main.publicKey));
    process.env.DEVNET_SANDBOX_VERIFIER_SECRET_KEY = "not a key";
    assert.equal(sandboxVerifier(), null, "a malformed key counts as missing");
  } finally {
    names.forEach((n, i) => (saved[i] === undefined ? delete process.env[n] : (process.env[n] = saved[i])));
  }
});

test("simulation: rebates reach the wallet, rejections are named, the LP Shield pays pro rata once", () => {
  simReset();
  const coded = (code: number) => (e: unknown) => e instanceof TxError && e.code === code;
  assert.throws(() => simSwap("sim-btc", "verified", "usdcToYes", 100 * USDC), coded(6004), "no pass yet");
  simIssuePass();
  const fill = simSwap("sim-btc", "verified", "usdcToYes", 100 * USDC);
  assert.equal(fill.fee, 0);
  assert.equal(fill.rebate, 2 * USDC);
  assert.equal(simStore.getSnapshot()!.usdc, 902 * USDC);
  assert.throws(() => simSwap("sim-btc", "verified", "usdcToYes", USDC), coded(6003), "cooldown");
  assert.throws(() => simSwap("sim-btc", "public", "yesToNo", USDC), TxError);
  assert.throws(() => simSwap("sim-btc", "public", "usdcToYes", 5_000 * USDC), /does not hold enough/);

  simDeposit("sim-btc", 500 * USDC);
  assert.throws(() => simClaimShield("sim-btc"), coded(6007), "not resolved yet");
  simResolve("sim-btc", "yes");
  const snap = simStore.getSnapshot()!;
  const m = snap.markets.find((x) => x.pda === "sim-btc")!;
  const share = snap.lp["sim-btc"].shares / m.totalLpShares;
  const paid = simClaimShield("sim-btc");
  assert.ok(paid > 0 && Math.abs(paid - m.router!.config.lpShieldPool * share) <= 1, `paid ${paid}`);
  assert.equal(simStore.getSnapshot()!.usdc, 402 * USDC + paid);
  assert.throws(() => simClaimShield("sim-btc"), /already claimed/);
});

test("a PREDICT failure inside a router call is explained as PREDICT's error, not the router's same-numbered one", () => {
  const programs = { flume: "Flume111", predict: "Predict111" };
  const logs = [
    "Program Flume111 invoke [1]",
    "Program Predict111 invoke [2]",
    "Program log: AnchorError occurred. Error Code: SlippageExceeded. Error Number: 6007.",
    "Program Predict111 failed: custom program error: 0x1777",
    "Program Flume111 failed: custom program error: 0x1777",
  ];
  const err = explainLogs(logs, programs);
  assert.equal(err?.errorName, "SlippageExceeded");
  // A router error on its own is still the router's.
  assert.equal(explainLogs(["Program Flume111 failed: custom program error: 0x1773"], programs)?.errorName, "NullifierCooldownActive");
  // An unknown code does not hide a compute-budget failure.
  assert.equal(
    explainLogs(["Program X failed: custom program error: 0x63", "Program Y consumed 1400000: exceeded CUs meter at BPF"], programs)?.title,
    "Out of compute",
  );
});

test("amounts accept a decimal comma and thousands separators", () => {
  assert.equal(parseUsdc("12,5"), 12_500_000);
  assert.equal(parseUsdc("12,50"), 12_500_000);
  assert.equal(parseUsdc("12.5"), 12_500_000);
  assert.equal(parseUsdc("1,250.75"), 1_250_750_000);
  assert.equal(parseUsdc("1,000,000"), 1_000_000_000_000);
  assert.equal(parseUsdc("1,000"), 1_000_000_000, "three digits after a lone comma group thousands");
  assert.equal(parseUsdc("0,1234"), 123_400);
  assert.equal(parseUsdc("12,5,0"), 1_250_000_000);
  assert.equal(parseUsdc("abc"), null);
  assert.equal(parseUsdc(","), null);
});
