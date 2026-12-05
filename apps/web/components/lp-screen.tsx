"use client";

import { useState } from "react";
import { parseUsdc, prob, shares, timeLeft, usdc } from "@/lib/format";
import { splitCreatorFee } from "@/lib/flume/fees";
import { expectedDailyLvr, poolState } from "@/lib/pmamm";
import { useNow } from "@/lib/client/hooks";
import type { Phase } from "@/lib/client/live";
import { simResolve } from "@/lib/sim/store";
import type { MarketView } from "@/lib/types";
import { useBalances, useFlume, useLp } from "./flume-provider";
import { MARKET_GRID, MarketList, useMarketsOrFallback } from "./trade-screen";
import { Icon, Notice, PHASE_LABEL, type Problem, Row, Skel, TxLink, problemOf } from "./ui";

function ClaimRow({
  n,
  title,
  detail,
  label,
  disabled,
  done,
  onClaim,
}: {
  n: number;
  title: string;
  detail: React.ReactNode;
  label: string;
  disabled?: boolean;
  done?: React.ReactNode;
  onClaim: (onPhase: (p: Phase) => void) => Promise<{ signature: string | null; amount: number | null }>;
}) {
  const { cluster } = useFlume();
  const [phase, setPhase] = useState<Phase | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  // The cluster the claim went to, so its link survives a cluster switch.
  const [result, setResult] = useState<{ signature: string | null; amount: number | null; cluster: typeof cluster } | null>(null);
  const run = async () => {
    setProblem(null);
    setPhase("checking");
    try {
      const sentTo = cluster;
      setResult({ ...(await onClaim(setPhase)), cluster: sentTo });
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setPhase(null);
    }
  };
  return (
    <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3.5 border-t border-line py-3.5 first:border-t-0 sm:grid-cols-[1.5rem_minmax(0,1fr)_auto] sm:items-center">
      <span className="num grid size-6 place-items-center rounded-md border-[1.5px] border-ink bg-amber text-xs font-bold" aria-hidden="true">
        {n}
      </span>
      <div>
        <p className="font-bold text-ink">{title}</p>
        <p className="mt-0.5 text-xs text-dim">{detail}</p>
      </div>
      <div className="col-start-2 mt-2 sm:col-start-3 sm:mt-0 sm:text-right">
        {done || result ? (
          <p className="inline-flex items-center gap-1.5 text-verified">
            <Icon name="check" />
            <span className="text-ink">
              {done ?? (result?.amount != null ? `${usdc(result.amount)} USDC paid` : "Claimed")}
            </span>
            {result?.signature && <TxLink signature={result.signature} cluster={result.cluster} />}
          </p>
        ) : (
          <button type="button" className="btn btn-quiet min-h-9" disabled={disabled || phase !== null} onClick={run}>
            {phase ? PHASE_LABEL[phase] : label}
          </button>
        )}
      </div>
      {problem && (
        <Notice tone="danger" role="alert" title={problem.title} className="col-span-full mt-2">
          {problem.message}
        </Notice>
      )}
    </li>
  );
}

function Position({ market, now }: { market: MarketView; now: number }) {
  const { mode, publicKey, deposit, claimStep, setWalletMenu, cluster } = useFlume();
  const lp = useLp(market);
  const balances = useBalances(market);
  const [input, setInput] = useState("");
  const [phase, setPhase] = useState<Phase | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [deposited, setDeposited] = useState<{ amount: number; signature: string | null; cluster: typeof cluster } | null>(null);

  const router = market.router!;
  const s = now ? poolState(market.pool, now) : null;
  const needsWallet = mode === "live" && !publicKey;
  const closed = s ? s.resolved || s.expired : false;

  // What the shield holds for LPs, counting bot fees the next routed order will book.
  const pendingShield = splitCreatorFee(router.pendingBypass).shield;
  const shieldTotal = router.config.lpShieldPool + pendingShield;
  const share = lp?.poolShare ?? 0;
  const myShield = Math.floor(shieldTotal * share);
  const poolLvr = s && !s.resolved ? expectedDailyLvr(s) : 0;

  const parsed = parseUsdc(input);
  const amount = parsed && parsed > 0 ? parsed : 0;
  const invalid = input.trim() !== "" && parsed === null;
  // A deposit scales liquidity; the price holds. Shares are minted in proportion.
  // The first deposit into an empty pool has nothing to scale: it takes the whole pool.
  const poolSize = s ? Math.max(s.x, s.y) : 0;
  const empty = poolSize === 0;
  const growth = s && amount && !empty ? amount / poolSize : 0;
  const shareAfter = empty ? 1 : (share + growth) / (1 + growth);

  async function submit() {
    setProblem(null);
    setDeposited(null);
    setPhase("checking");
    const sentTo = cluster;
    try {
      const signature = await deposit(market, amount, setPhase);
      setDeposited({ amount, signature, cluster: sentTo });
      setInput("");
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setPhase(null);
    }
  }

  const winner = s?.winner ?? null;
  const winningTokens = winner && balances ? balances[winner] : 0;
  const claimed = lp?.shieldClaimed;

  return (
    <div className="grid min-w-0 gap-4 lg:col-span-2 lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start lg:gap-5">
      <div className="min-w-0 space-y-4">
        <section className="panel p-5 lg:p-6">
          <h1 className="text-2xl font-bold leading-[1.1] tracking-[-0.025em] lg:text-[2rem]">{market.name}</h1>
          <p className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-dim">
            {s ? (
              <>
                <span>
                  {s.resolved
                    ? `Resolved ${winner?.toUpperCase() ?? ""}`
                    : s.expired
                      ? "Ended, awaiting resolution"
                      : `Ends in ${timeLeft(s.secondsLeft)}`}
                </span>
                <span>
                  YES <span className="num">{prob(s.price)}</span>
                </span>
              </>
            ) : (
              <Skel className="w-32" />
            )}
            {market.simulated && <span className="chip bg-blush text-xs">Simulated market</span>}
          </p>
          <dl className="mt-4">
            <Row
              label="LP Shield, this market"
              hint={
                pendingShield > 0
                  ? `Includes ${usdc(pendingShield)} USDC from orders that skipped the router. The next routed order books it.`
                  : "80% of creator fees from public and bypass orders, 85% of skew surcharges."
              }
            >
              {usdc(shieldTotal)} USDC
            </Row>
            {!closed && (
              <Row label="Expected LVR, next 24 h" hint="What arbitrage is expected to take from all LPs as the outcome firms up.">
                {s ? `${usdc(-poolLvr)} USDC` : <Skel />}
              </Row>
            )}
          </dl>
        </section>

        <section aria-labelledby="position-title" className="panel p-4 lg:p-5">
          <h2 id="position-title" className="text-base font-bold">
            Your position
          </h2>
          {needsWallet ? (
            <div className="mt-3">
              <p className="text-dim">Connect a wallet to see its LP position in this market.</p>
              <button type="button" className="btn btn-primary mt-3" onClick={() => setWalletMenu(true)}>
                Connect wallet
              </button>
            </div>
          ) : lp === undefined ? (
            <Skel className="mt-3 h-32 w-full" />
          ) : lp === null ? (
            <p className="mt-2 text-dim">
              No liquidity from this wallet yet. A deposit earns PREDICT&rsquo;s residuals as the market decays, plus a
              pro-rata share of the LP Shield when it resolves.
            </p>
          ) : (
            <dl className="mt-2">
              <Row label="Pool share">{prob(lp.poolShare, 2)}</Row>
              <Row label="Deposited">{usdc(lp.deposited)} USDC</Row>
              <Row strong label="Your LP Shield share" hint={s?.resolved ? undefined : "Claimable once the market resolves."}>
                {typeof claimed === "number" ? `${usdc(claimed)} USDC claimed` : `${usdc(myShield)} USDC`}
              </Row>
              {lp.pendingYes !== null && lp.pendingNo !== null && (
                <Row label="PREDICT residuals accrued (est.)" hint="Tokens released to LPs as liquidity decays.">
                  {shares(lp.pendingYes)} YES · {shares(lp.pendingNo)} NO
                </Row>
              )}
              {!closed && (
                <Row label="Your share of expected LVR, next 24 h">{s ? `${usdc(-poolLvr * lp.poolShare)} USDC` : <Skel />}</Row>
              )}
            </dl>
          )}
        </section>

        {s?.resolved && !needsWallet && (
          <section aria-labelledby="claim-title" className="panel p-4 lg:p-5">
            <h2 id="claim-title" className="text-base font-bold">
              Claim, in this order
            </h2>
            <ol className="mt-2">
              <ClaimRow
                n={1}
                title="Residuals"
                detail={
                  mode === "sim"
                    ? "PREDICT releases YES and NO tokens to LPs as liquidity decays. Not part of the local model."
                    : "PREDICT releases the YES and NO tokens that accrued to your shares."
                }
                label="Claim residuals"
                disabled={mode === "sim" || !lp || lp.shares <= 0}
                onClaim={(onPhase) => claimStep(market, "residuals", 0, onPhase)}
              />
              <ClaimRow
                n={2}
                title="Winnings"
                detail={
                  winningTokens > 0
                    ? `Redeem ${shares(winningTokens)} ${winner?.toUpperCase()} at 1.00 USDC each. PREDICT charges no fee.`
                    : `This wallet holds no ${winner?.toUpperCase() ?? "winning"} tokens right now.`
                }
                label={winningTokens > 0 ? `Claim ${usdc(winningTokens)} USDC` : "Nothing to redeem"}
                disabled={winningTokens <= 0}
                onClaim={(onPhase) => claimStep(market, "winnings", winningTokens, onPhase)}
              />
              <ClaimRow
                n={3}
                title="LP Shield"
                detail="Flume pays your pro-rata share of the shield in USDC. Once per wallet per market."
                label={`Claim ${usdc(myShield)} USDC`}
                disabled={!lp || lp.shares <= 0}
                done={typeof claimed === "number" ? `${usdc(claimed)} USDC paid` : claimed === true ? "Claimed" : undefined}
                onClaim={(onPhase) => claimStep(market, "shield", 0, onPhase)}
              />
            </ol>
          </section>
        )}
      </div>

      <div className="space-y-4">
        <section aria-labelledby="deposit-title" className="panel p-4">
          <h2 id="deposit-title" className="text-base font-bold">
            Add liquidity
          </h2>
          {closed ? (
            <p className="mt-2 text-dim">This market has ended. Deposits are closed.</p>
          ) : (
            <div className="mt-3 space-y-4">
              <div>
                <div className="mb-1.5 flex items-baseline justify-between text-xs text-dim">
                  <label htmlFor="deposit-amount">Amount</label>
                  {!needsWallet && (
                    <span>
                      Balance <span className="num text-ink">{balances ? usdc(balances.usdc) : "…"}</span> USDC
                    </span>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="deposit-amount"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="0.00"
                    value={input}
                    aria-invalid={invalid}
                    onChange={(e) => {
                      setInput(e.target.value.replace(/[^\d.,]/g, ""));
                      setProblem(null);
                      setDeposited(null);
                    }}
                    className="field num pr-16 text-base"
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-faint">USDC</span>
                </div>
                {invalid && <p className="mt-1.5 text-xs text-danger">Use digits with up to six decimals.</p>}
              </div>
              {amount > 0 && s && (
                <dl>
                  <Row label="Pool share after (est.)">{prob(shareAfter, 2)}</Row>
                  <Row label="LVR expected on this deposit, next 24 h">{empty ? "—" : `${usdc(-poolLvr * growth)} USDC`}</Row>
                </dl>
              )}
              {deposited && (
                <Notice tone="verified" role="status" title={`Deposited ${usdc(deposited.amount)} USDC`}>
                  {deposited.signature ? <TxLink signature={deposited.signature} cluster={deposited.cluster} /> : "Simulated. No transaction was sent."}
                </Notice>
              )}
              {problem && (
                <Notice tone="danger" role="alert" title={problem.title}>
                  {problem.message}
                </Notice>
              )}
              {needsWallet ? (
                <button type="button" className="btn btn-primary w-full" onClick={() => setWalletMenu(true)}>
                  Connect wallet
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary w-full"
                  disabled={!amount || phase !== null || (balances !== null && amount > balances.usdc)}
                  onClick={submit}
                >
                  {phase
                    ? PHASE_LABEL[phase]
                    : !amount
                      ? "Enter an amount"
                      : balances && amount > balances.usdc
                        ? "Not enough USDC"
                        : "Deposit liquidity"}
                </button>
              )}
              <p className="text-xs text-dim">
                Deposits go straight to PREDICT. LPs in a prediction market lose to arbitrage as the outcome becomes
                known; the LP Shield returns part of that from bot fees. It does not remove the loss.
              </p>
            </div>
          )}
        </section>

        {mode === "sim" && s && !s.resolved && (
          <section aria-labelledby="sim-title" className="rounded-[0.875rem] border-[1.5px] border-ink bg-raised p-4">
            <h2 id="sim-title" className="text-base font-bold">
              Simulation controls
            </h2>
            <p className="mt-1 text-dim">
              Resolve this market now to try the claim steps. On chain only the market admin can do this, after the
              end time.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button type="button" className="btn btn-quiet bg-panel" onClick={() => simResolve(market.pda, "yes")}>
                Resolve YES
              </button>
              <button type="button" className="btn btn-quiet bg-panel" onClick={() => simResolve(market.pda, "no")}>
                Resolve NO
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

export function LpScreen() {
  const { markets, fallback } = useMarketsOrFallback();
  const now = useNow();
  const [selected, setSelected] = useState<string | null>(null);
  if (!markets) return fallback;
  const market = markets.find((m) => m.pda === selected) ?? markets[0];
  return (
    <div className={MARKET_GRID}>
      <MarketList markets={markets} selected={market.pda} onSelect={setSelected} now={now} />
      <Position key={market.pda} market={market} now={now} />
    </div>
  );
}
