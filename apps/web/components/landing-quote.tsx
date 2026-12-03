"use client";

import { useState } from "react";
import { EMPTY_PASS, quotePublic, quoteVerified, splitCreatorFee, splitSurcharge, creatorShare } from "@/lib/flume/fees";
import { bps, prob, shares, usdc } from "@/lib/format";
import { poolState } from "@/lib/pmamm";
import { createMarket } from "@/lib/sim/engine";
import { ChannelTag, Row, Segmented } from "./ui";

const USDC = 1_000_000;
// A fixed clock, so the example prices the same for every visitor.
const T0 = 1_800_000_000;
const example = createMarket({
  id: "example",
  name: "Example market",
  priceBps: 6200,
  liquidity: 25_000 * USDC,
  endTs: T0 + 28 * 86_400,
  now: T0,
  protectedByFlume: true,
  surplus: 20 * USDC,
});
const pool = poolState(example.pool, T0);

const AMOUNTS = ["25", "100", "250"] as const;
// How far YES moved in the ten seconds before the order, in basis points of price.
const MOVES = [
  { value: "0", label: "None" },
  { value: "20", label: "0.2 pt" },
  { value: "50", label: "0.5 pt" },
] as const;

/** One order priced through both channels, with the fee code the app and the quote API use. */
export function LandingQuote() {
  const [amount, setAmount] = useState<(typeof AMOUNTS)[number]>("100");
  const [move, setMove] = useState<(typeof MOVES)[number]["value"]>("0");

  const amountIn = Number(amount) * USDC;
  const v = quoteVerified(pool, example.config!, EMPTY_PASS, "usdcToYes", amountIn, T0);
  // Five slots after the last price update: inside the fast-follow window.
  const p = quotePublic(
    pool,
    { lastYesPriceBps: example.telemetry.lastYesPriceBps - Number(move), lastUpdateSlot: 0 },
    "usdcToYes",
    amountIn,
    5,
  );
  const toShield = splitCreatorFee(creatorShare(p.predictFee)).shield + splitSurcharge(p.surchargeAmount).shield;

  return (
    <div className="rounded-xs border border-line-strong bg-canvas text-sm">
      <div className="grid gap-4 border-b border-line p-4 sm:grid-cols-2 lg:p-5">
        <div>
          <p className="mb-1.5 text-xs text-dim">Buy YES with</p>
          <Segmented
            name="landing-amount"
            legend="Order size in USDC"
            value={amount}
            onChange={setAmount}
            options={AMOUNTS.map((a) => ({ value: a, label: <span className="num">{a} USDC</span> }))}
          />
        </div>
        <div>
          <p className="mb-1.5 text-xs text-dim">YES price moved in the 10 seconds before</p>
          <Segmented
            name="landing-move"
            legend="Price move in the ten seconds before the order"
            value={move}
            onChange={setMove}
            options={MOVES.map((m) => ({ value: m.value, label: m.label }))}
          />
        </div>
      </div>

      <div className="grid md:grid-cols-2">
        <section aria-label="Verified Channel quote" className="p-4 lg:p-5">
          <ChannelTag lane="verified" />
          <dl className="mt-2">
            <Row label="You pay">{usdc(amountIn)} USDC</Row>
            <Row label="PREDICT fee, 2.00%">{usdc(v.predictFee)} USDC</Row>
            <Row label="Creator-fee rebate" hint="Returned in the same transaction.">
              {usdc(-v.baseRebate)} USDC
            </Row>
            <Row label="Entry boost" hint="Paid from fees bots have already left behind.">
              {usdc(-v.boost)} USDC
            </Row>
            <Row strong label="Effective fee">
              {usdc(v.effectiveFee)} USDC · {bps(v.effectiveFeeBps)}
            </Row>
            <Row label="You receive">
              {shares(v.swap.out)} YES + {usdc(v.baseRebate + v.boost)} USDC
            </Row>
          </dl>
        </section>
        <section aria-label="Public Channel quote" className="border-t border-line p-4 md:border-l md:border-t-0 lg:p-5">
          <ChannelTag lane="public" />
          <dl className="mt-2">
            <Row label="You pay">{usdc(amountIn)} USDC</Row>
            <Row label="PREDICT fee, 2.00%">{usdc(p.predictFee)} USDC</Row>
            <Row label={`Skew surcharge, ${bps(p.surcharge.bps)}`} hint="This order pushes the pool further from 50/50.">
              {usdc(p.surchargeAmount)} USDC
            </Row>
            <Row label="Rebates">0.00 USDC</Row>
            <Row strong label="Total fee">
              {usdc(p.totalFee)} USDC · {bps(p.totalFeeBps)}
            </Row>
            <Row label="You receive">{shares(p.swap.out)} YES</Row>
          </dl>
        </section>
      </div>

      <p className="border-t border-line p-4 text-dim lg:px-5" aria-live="polite">
        The verified order costs <span className="num text-ink">{usdc(p.totalFee - v.effectiveFee)} USDC</span> less. Of
        the public order&rsquo;s fee, <span className="num text-ink">{usdc(toShield)} USDC</span> goes to the LP Shield.
        <span className="mt-1 block text-xs text-faint">
          Example market: YES at {prob(pool.price)}, 25,000 USDC of liquidity, 28 days to resolution. Priced with the
          same fee code as the app.
        </span>
      </p>
    </div>
  );
}
