"use client";

import { useState } from "react";
import { cents, prob, shares, timeLeft, usdc } from "@/lib/format";
import { expectedDailyLvr, isUsdcIn, poolState, poolValue } from "@/lib/pmamm";
import { useNow } from "@/lib/client/hooks";
import type { ApiError, MarketView } from "@/lib/types";
import { type Receipt, useFlume } from "./flume-provider";
import { OrderTicket } from "./order-ticket";
import { AccountLink, ChannelTag, Notice, Row, Skel, TxLink } from "./ui";

/** YES against NO as one flat bar. Channel colours stay reserved for channels. */
export function PriceBar({ price }: { price: number }) {
  return (
    <div
      role="img"
      aria-label={`YES ${prob(price)}, NO ${prob(1 - price)}`}
      className="flex h-2 overflow-hidden rounded-xs bg-line-strong"
    >
      <div className="bg-ink transition-[width] duration-200 ease-out" style={{ width: `${price * 100}%` }} />
    </div>
  );
}

export function MarketList({
  markets,
  selected,
  onSelect,
  now,
}: {
  markets: MarketView[];
  selected: string;
  onSelect: (pda: string) => void;
  now: number;
}) {
  // Below xl the markets are a row of cards you can see and tap; at xl they become the left rail.
  return (
    <nav
      aria-label="Markets"
      className="min-w-0 lg:col-span-2 xl:col-span-1 xl:rounded-xs xl:border xl:border-line xl:bg-panel"
    >
      <h2 className="mb-2 text-xs text-dim xl:mb-0 xl:border-b xl:border-line xl:px-3 xl:py-2.5">Markets</h2>
      <ul className="-mx-4 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:px-0 xl:block xl:overflow-visible xl:pb-0">
        {markets.map((m) => {
          const s = now ? poolState(m.pool, now) : null;
          const active = m.pda === selected;
          return (
            <li key={m.pda} className="w-64 shrink-0 snap-start xl:w-auto xl:border-b xl:border-line xl:last:border-b-0">
              <button
                type="button"
                aria-current={active ? "true" : undefined}
                onClick={() => onSelect(m.pda)}
                className={`flex h-full w-full flex-col rounded-xs border px-3 py-3 text-left transition-colors duration-150 xl:rounded-none xl:border-0 ${
                  active ? "border-ink/50 bg-raised" : "border-line bg-panel hover:border-line-strong xl:hover:bg-raised/60"
                }`}
              >
                <span
                  className={`line-clamp-2 leading-snug xl:line-clamp-none ${active ? "font-semibold text-ink" : "text-dim"}`}
                >
                  {m.name}
                </span>
                <span className="mt-auto flex items-baseline justify-between gap-3 pt-1.5 text-xs">
                  <span className="num text-ink">{s ? `YES ${cents(s.price)}` : <Skel className="w-16" />}</span>
                  <span className="num text-faint">
                    {s ? (s.resolved ? `Resolved ${s.winner?.toUpperCase() ?? ""}` : timeLeft(s.secondsLeft)) : ""}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function ChannelFlow({ market }: { market: MarketView }) {
  const t = market.router!.telemetry;
  const total = t.humanVolume + t.publicVolume;
  const humanShare = total > 0 ? t.humanVolume / total : 0;
  return (
    <section aria-labelledby="flow-title" className="panel p-4">
      <h2 id="flow-title" className="font-semibold">
        Flow by channel
      </h2>
      {total > 0 && (
        <div
          role="img"
          aria-label={`Verified Channel ${prob(humanShare)} of routed volume, Public Channel ${prob(1 - humanShare)}`}
          className="mt-3 flex h-2 gap-px overflow-hidden rounded-xs"
        >
          <div className="bg-verified" style={{ width: `${humanShare * 100}%` }} />
          <div className="flex-1 bg-public" />
        </div>
      )}
      <table className="mt-3 w-full">
        <thead>
          <tr className="text-xs text-faint">
            <th scope="col" className="pb-1.5 text-left font-normal">
              Channel
            </th>
            <th scope="col" className="pb-1.5 text-right font-normal">
              Volume, USDC
            </th>
            <th scope="col" className="pb-1.5 text-right font-normal">
              Orders
            </th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-line">
            <th scope="row" className="py-2 text-left font-normal">
              <ChannelTag lane="verified" />
            </th>
            <td className="num py-2 text-right">{usdc(t.humanVolume)}</td>
            <td className="num py-2 text-right">{t.humanTxCount.toLocaleString("en-US")}</td>
          </tr>
          <tr className="border-t border-line">
            <th scope="row" className="py-2 text-left font-normal">
              <ChannelTag lane="public" />
            </th>
            <td className="num py-2 text-right">{usdc(t.publicVolume)}</td>
            <td className="num py-2 text-right">{t.publicTxCount.toLocaleString("en-US")}</td>
          </tr>
        </tbody>
      </table>
      <dl className="mt-1 border-t border-line">
        <Row label="Fees captured from bots that skipped the router">{usdc(t.bypassFeesCaptured)}</Row>
        <Row label="Rebates paid to verified humans">{usdc(t.humanRebatesPaid)}</Row>
      </dl>
    </section>
  );
}

function Fills({ receipts }: { receipts: Receipt[] }) {
  const { cluster } = useFlume();
  if (!receipts.length) return null;
  return (
    <section aria-labelledby="fills-title" className="panel p-4">
      <h2 id="fills-title" className="font-semibold">
        Your fills this session
      </h2>
      <ul className="mt-2">
        {receipts.map((r) => {
          const buying = isUsdcIn(r.dir);
          const token = r.dir === "usdcToYes" || r.dir === "yesToUsdc" ? "YES" : "NO";
          return (
            <li key={r.id} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 border-t border-line py-2 first:border-t-0">
              <span>
                {buying ? "Bought" : "Sold"}{" "}
                <span className="num">{shares(buying ? r.out : r.amountIn)}</span> {token} for{" "}
                <span className="num">{usdc(buying ? r.amountIn : r.out)}</span> USDC
              </span>
              <span className="num text-right text-dim">fee {usdc(r.fee)}</span>
              <span className="text-xs">
                <ChannelTag lane={r.lane} />
              </span>
              <span className="text-right text-xs text-faint">
                {r.signature ? <TxLink signature={r.signature} cluster={cluster} /> : "simulated"}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function MarketHero({ market, now }: { market: MarketView; now: number }) {
  const { cluster } = useFlume();
  const s = now ? poolState(market.pool, now) : null;
  return (
    <section aria-labelledby="market-title" className="panel p-4 lg:p-5">
      <h1 id="market-title" className="text-xl font-semibold leading-tight tracking-[-0.01em] lg:text-2xl">
        {market.name}
      </h1>
      <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-dim">
        {s ? (
          <span>
            {s.resolved
              ? `Resolved ${s.winner?.toUpperCase() ?? ""}`
              : s.expired
                ? "Ended, awaiting resolution"
                : `Ends in ${timeLeft(s.secondsLeft)}`}
          </span>
        ) : (
          <Skel className="w-24" />
        )}
        {market.simulated ? (
          <span className="text-iris">Simulated market</span>
        ) : (
          <AccountLink address={market.pda} cluster={cluster} label="Market account" />
        )}
      </p>
      <div className="mt-5 grid grid-cols-2 gap-4">
        <p>
          <span className="block text-xs text-dim">YES</span>
          <span className="num text-3xl font-medium tracking-[-0.02em] lg:text-4xl">
            {s ? cents(s.price) : <Skel className="w-24" />}
          </span>
        </p>
        <p className="text-right">
          <span className="block text-xs text-dim">NO</span>
          <span className="num text-3xl font-medium tracking-[-0.02em] text-dim lg:text-4xl">
            {s ? cents(1 - s.price) : <Skel className="w-24" />}
          </span>
        </p>
      </div>
      <div className="mt-3">{s ? <PriceBar price={s.price} /> : <Skel className="h-2 w-full" />}</div>
    </section>
  );
}

function MarketDetails({ market, now }: { market: MarketView; now: number }) {
  const { receipts } = useFlume();
  const s = now ? poolState(market.pool, now) : null;
  const r = market.router;
  const mine = receipts.filter((x) => x.marketName === market.name);
  return (
    // Pool and ledger sit side by side only when this column, not the viewport, has room for both.
    <div className="@container min-w-0 space-y-4 lg:space-y-5">
      <div className="grid gap-4 @2xl:grid-cols-2 lg:gap-5">
        <section aria-labelledby="pool-title" className="panel p-4">
          <h2 id="pool-title" className="font-semibold">
            Pool
          </h2>
          <dl className="mt-2">
            <Row label="Pool value">{s ? `${usdc(poolValue(s))} USDC` : <Skel />}</Row>
            <Row label="YES reserve">{s ? shares(s.x) : <Skel />}</Row>
            <Row label="NO reserve">{s ? shares(s.y) : <Skel />}</Row>
            <Row label="Expected LVR, next 24 h" hint="What arbitrage is expected to take from LPs.">
              {s ? `${usdc(expectedDailyLvr(s))} USDC` : <Skel />}
            </Row>
          </dl>
        </section>
        {r && (
          <section aria-labelledby="ledger-title" className="panel p-4">
            <h2 id="ledger-title" className="font-semibold">
              Router ledger
            </h2>
            <dl className="mt-2">
              <Row label="LP Shield" hint="Paid to LPs after resolution.">
                {usdc(r.config.lpShieldPool)} USDC
              </Row>
              <Row label="Human rebate surplus" hint="Funds the entry boost.">
                {usdc(r.config.humanRebateSurplus)} USDC
              </Row>
              <Row label="Bot fees not booked yet" hint="Booked by the next routed order.">
                {usdc(r.pendingBypass)} USDC
              </Row>
              <Row label="Protocol treasury">{usdc(r.config.protocolTreasuryAccrued)} USDC</Row>
            </dl>
          </section>
        )}
      </div>

      {r && <ChannelFlow market={market} />}
      <Fills receipts={mine} />
    </div>
  );
}

function Unavailable({ error }: { error: ApiError }) {
  return (
    <div className="mx-auto max-w-xl p-4 lg:p-6">
      <Notice tone="danger" role="alert" title="Markets could not be loaded">
        <p>{error.message}</p>
        {error.missing && (
          <p className="mt-2">
            Still to set: <span className="num text-ink">{error.missing.join(", ")}</span>
          </p>
        )}
      </Notice>
    </div>
  );
}

/** Markets row (rail at xl), main column, ticket column. Shared by Trade and LP Shield. */
export const MARKET_GRID =
  "mx-auto grid max-w-[1440px] gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start lg:gap-5 lg:p-6 xl:grid-cols-[16rem_minmax(0,1fr)_23rem]";

/** Loading, failed and empty states for any screen that lists markets. */
export function useMarketsOrFallback(): { markets: MarketView[]; fallback: null } | { markets: null; fallback: React.ReactNode } {
  const { markets, marketsError, cfg } = useFlume();
  if (markets?.length) return { markets, fallback: null };
  if (markets) {
    return {
      markets: null,
      fallback: (
        <div className="mx-auto max-w-xl p-4 lg:p-6">
          <Notice title={`No Flume markets on ${cfg.label} yet`}>
            A market appears here once it is created through the router&rsquo;s{" "}
            <code className="num">create_flume_market</code> instruction, which makes the router the PREDICT
            market&rsquo;s authority.
          </Notice>
        </div>
      ),
    };
  }
  if (marketsError) return { markets: null, fallback: <Unavailable error={marketsError} /> };
  return {
    markets: null,
    fallback: (
      <div className={MARKET_GRID} aria-busy="true">
        <Skel className="h-24 w-full lg:col-span-2 xl:col-span-1 xl:h-64" />
        <Skel className="h-80 w-full" />
        <Skel className="h-96 w-full" />
      </div>
    ),
  };
}

export function TradeScreen() {
  const { markets, fallback } = useMarketsOrFallback();
  const now = useNow();
  const [selected, setSelected] = useState<string | null>(null);
  if (!markets) return fallback;

  const market = markets.find((m) => m.pda === selected) ?? markets[0];
  // Phones read: markets, the market, the ticket, then the detail. From lg the
  // ticket takes its own column and the market column becomes one block.
  return (
    <div className={MARKET_GRID}>
      <MarketList markets={markets} selected={market.pda} onSelect={setSelected} now={now} />
      <div className="contents lg:col-start-1 lg:row-start-2 lg:block lg:min-w-0 lg:space-y-5 xl:col-start-2 xl:row-start-1">
        <MarketHero market={market} now={now} />
        <div className="order-last lg:order-none">
          <MarketDetails market={market} now={now} />
        </div>
      </div>
      <div className="min-w-0 lg:col-start-2 lg:row-start-2 xl:col-start-3 xl:row-start-1">
        <OrderTicket key={market.pda} market={market} />
      </div>
    </div>
  );
}
