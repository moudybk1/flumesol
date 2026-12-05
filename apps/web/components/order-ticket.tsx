"use client";

import { useState } from "react";
import { bps, cents, clock, parseUsdc, prob, shares, usdc } from "@/lib/format";
import {
  EMPTY_PASS,
  type PublicQuote,
  type VerifiedQuote,
  cooldownLeft,
  creatorShare,
  dayBonusUsed,
  hourVolumeUsed,
  priceToBps,
  quotePublic,
  quoteVerified,
  splitCreatorFee,
  splitSurcharge,
} from "@/lib/flume/fees";
import { type Direction, type PoolState, isUsdcIn, poolState } from "@/lib/pmamm";
import { useNow } from "@/lib/client/hooks";
import type { Phase } from "@/lib/client/live";
import type { MarketView } from "@/lib/types";
import { type Lane, type Receipt, useBalances, useFlume } from "./flume-provider";
import { ChannelTag, Icon, Notice, PHASE_LABEL, type Problem, Row, Segmented, Skel, TxLink, problemOf } from "./ui";
import { VerifyPanel } from "./verify-panel";

const USDC = 1_000_000;
/** A nominal order, used to show each channel's rate before an amount is typed. */
const PROBE = 10 * USDC;

type Side = "buy" | "sell";
type Outcome = "yes" | "no";

const directionOf = (side: Side, outcome: Outcome): Direction =>
  side === "buy" ? (outcome === "yes" ? "usdcToYes" : "usdcToNo") : outcome === "yes" ? "yesToUsdc" : "noToUsdc";

/** Micro units as a plain decimal string for the amount field. */
const toInput = (micro: number) => (micro / USDC).toFixed(6).replace(/\.?0+$/, "");

/** Seconds left of the Verified Channel cooldown, as a ring that empties. */
function CooldownRing({ left, total }: { left: number; total: number }) {
  const r = 7;
  const c = 2 * Math.PI * r;
  const share = total > 0 ? Math.min(1, left / total) : 0;
  return (
    <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true" className="-rotate-90 shrink-0">
      <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <circle
        cx="9"
        cy="9"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - share)}
        className="transition-[stroke-dashoffset] duration-1000 ease-linear"
      />
    </svg>
  );
}

/** The fee, itemised, before anything is signed. */
function Preview({
  lane,
  dir,
  amount,
  v,
  p,
}: {
  lane: Lane;
  dir: Direction;
  amount: number;
  v: VerifiedQuote;
  p: PublicQuote;
}) {
  const buying = isUsdcIn(dir);
  const token = dir === "usdcToYes" || dir === "yesToUsdc" ? "YES" : "NO";
  const q = lane === "verified" ? v.swap : p.swap;
  const min = lane === "verified" ? v.minOutput : p.minOutput;
  const out = (micro: number) => (buying ? `${shares(micro)} ${token}` : `${usdc(micro)} USDC`);
  const shield = splitSurcharge(p.surchargeAmount).shield + splitCreatorFee(creatorShare(p.predictFee)).shield;
  return (
    <dl aria-label="Order preview">
      <Row label={buying ? "You pay" : "You sell"}>{buying ? `${usdc(amount)} USDC` : `${shares(amount)} ${token}`}</Row>
      {lane === "verified" ? (
        <>
          <Row label="PREDICT fee 2.00%">{usdc(v.predictFee)}</Row>
          <Row label="Creator-fee rebate">{usdc(-v.baseRebate)}</Row>
          {buying && (
            <Row label="Entry boost" hint={v.boostCovered ? undefined : "Capped by the boost pool or your 5.00 USDC a day."}>
              {usdc(-v.boost)}
            </Row>
          )}
          <Row strong label="Effective fee">
            {usdc(v.effectiveFee)} USDC · {bps(v.effectiveFeeBps)}
          </Row>
        </>
      ) : (
        <>
          <Row label="PREDICT fee 2.00%">{usdc(p.predictFee)}</Row>
          {buying && (
            <Row
              label={`Skew surcharge ${bps(p.surcharge.bps)}`}
              hint={p.surcharge.worsensSkew ? "This order pushes the pool further from 50/50." : "None: this order does not add to the pool's skew."}
            >
              {usdc(p.surchargeAmount)}
            </Row>
          )}
          <Row strong label="Total fee">
            {usdc(p.totalFee)} USDC · {bps(p.totalFeeBps)}
          </Row>
        </>
      )}
      <Row label="You receive (est.)">{out(q.out)}</Row>
      <Row label="Minimum, 1% slippage">{out(min)}</Row>
      {lane === "verified" && v.baseRebate + v.boost > 0 && (
        <Row label="Rebate back to your wallet" hint="Paid in the same transaction.">
          {usdc(v.baseRebate + v.boost)} USDC
        </Row>
      )}
      {lane === "public" && <Row label="Of the fee, to this market's LP Shield">{usdc(shield)} USDC</Row>}
      <Row label="YES price after">{prob(q.priceAfter)}</Row>
    </dl>
  );
}

function ChannelOption({
  lane,
  checked,
  disabled,
  onSelect,
  rate,
  detail,
}: {
  lane: Lane;
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
  rate: React.ReactNode;
  detail: React.ReactNode;
}) {
  return (
    <label
      className={`mt-2 flex gap-3 rounded-xl border-[1.5px] border-ink bg-panel px-3.5 py-3 transition-colors duration-150 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink ${
        lane === "verified" ? "has-checked:bg-mint-soft" : "has-checked:bg-amber-soft"
      } ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-canvas"}`}
    >
      <input
        type="radio"
        name="channel"
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
        className="mt-1 size-4 accent-ink"
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <ChannelTag lane={lane} />
          <span className="num font-semibold text-ink">{rate}</span>
        </span>
        <span className="mt-1.5 block text-xs text-dim">{detail}</span>
      </span>
    </label>
  );
}

function ReceiptNote({ receipt, onDismiss }: { receipt: Receipt; onDismiss: () => void }) {
  const buying = isUsdcIn(receipt.dir);
  const token = receipt.dir === "usdcToYes" || receipt.dir === "yesToUsdc" ? "YES" : "NO";
  return (
    <Notice
      tone={receipt.lane}
      role="status"
      title={
        buying
          ? `Bought ${shares(receipt.out)} ${token} for ${usdc(receipt.amountIn)} USDC`
          : `Sold ${shares(receipt.amountIn)} ${token} for ${usdc(receipt.out)} USDC`
      }
    >
      <p>
        Fee <span className="num text-ink">{usdc(receipt.fee)}</span> USDC through the{" "}
        {receipt.lane === "verified" ? "Verified" : "Public"} Channel.
        {receipt.saved > 0 && (
          <>
            {" "}
            You saved <span className="num font-semibold text-verified">{usdc(receipt.saved)}</span> USDC against the Public Channel.
          </>
        )}
      </p>
      <p className="mt-1.5 flex items-center justify-between gap-3 text-xs">
        {receipt.signature ? (
          <span>
            Figures as quoted. <TxLink signature={receipt.signature} cluster={receipt.cluster} />
          </span>
        ) : (
          <span>Simulated fill. No transaction was sent.</span>
        )}
        <button type="button" className="link" onClick={onDismiss}>
          Dismiss
        </button>
      </p>
    </Notice>
  );
}

export function OrderTicket({ market }: { market: MarketView }) {
  const { mode, cluster, publicKey, pass, passError, slotAt, order, claimStep, setWalletMenu, refresh } = useFlume();
  const now = useNow();
  const balances = useBalances(market);
  const [side, setSide] = useState<Side>("buy");
  const [outcome, setOutcome] = useState<Outcome>("yes");
  const [input, setInput] = useState("");
  const [lanePref, setLanePref] = useState<Lane | null>(null);
  /** "Can't wait?" sends orders on the Public Channel only until the cooldown ends. */
  const [publicUntil, setPublicUntil] = useState(0);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [claimed, setClaimed] = useState<{ amount: number; signature: string | null } | null>(null);

  const router = market.router;
  if (!now || !router) {
    return (
      <section aria-label="Order" className="panel space-y-4 p-4">
        <Skel className="h-10 w-full" />
        <Skel className="h-10 w-full" />
        <Skel className="h-11 w-full" />
        <Skel className="h-28 w-full" />
        <Skel className="h-10 w-full" />
      </section>
    );
  }

  const pool: PoolState = poolState(market.pool, now);
  const needsWallet = mode === "live" && !publicKey;
  const busy = phase !== null;

  // A resolved market only pays out; an ended one waits for its resolution.
  if (pool.resolved || pool.expired) {
    const winner = pool.winner;
    const holding = winner && balances ? balances[winner] : 0;
    const redeem = async () => {
      setProblem(null);
      setClaimed(null);
      setPhase("checking");
      try {
        const result = await claimStep(market, "winnings", holding, setPhase);
        setClaimed({ amount: result.amount ?? holding, signature: result.signature });
      } catch (e) {
        setProblem(problemOf(e));
      } finally {
        setPhase(null);
      }
    };
    return (
      <section aria-label="Order" className="panel space-y-3 p-4">
        <h2 className="text-base font-bold">
          {winner ? `Resolved: ${winner.toUpperCase()}` : "Trading has closed"}
        </h2>
        <p className="text-dim">
          {winner
            ? `Each ${winner.toUpperCase()} token redeems for 1.00 USDC. The other side is worth nothing.`
            : "This market has ended and is waiting for its outcome to be resolved."}
        </p>
        {winner &&
          (needsWallet ? (
            <button type="button" className="btn btn-primary w-full" onClick={() => setWalletMenu(true)}>
              Connect wallet
            </button>
          ) : claimed ? null : holding > 0 ? (
            <button type="button" className="btn btn-primary w-full" disabled={busy} onClick={redeem}>
              {phase ? PHASE_LABEL[phase] : `Claim ${usdc(holding)} USDC`}
            </button>
          ) : balances === null ? (
            <p className="text-dim">Checking this wallet&rsquo;s balance…</p>
          ) : (
            <p className="text-dim">This wallet holds no {winner.toUpperCase()} tokens to redeem.</p>
          ))}
        {claimed && (
          <Notice tone="verified" role="status" title={`Claimed ${usdc(claimed.amount)} USDC`}>
            {claimed.signature ? (
              <TxLink signature={claimed.signature} cluster={cluster} />
            ) : (
              "Simulated. No transaction was sent."
            )}
          </Notice>
        )}
        {problem && (
          <Notice tone="danger" role="alert" title={problem.title}>
            {problem.message}
          </Notice>
        )}
      </section>
    );
  }

  const dir = directionOf(side, outcome);
  const buying = side === "buy";
  const unit = buying ? "USDC" : outcome.toUpperCase();
  const parsed = parseUsdc(input);
  const amount = parsed && parsed > 0 ? parsed : 0;
  const invalid = input.trim() !== "" && parsed === null;
  const have = balances ? (buying ? balances.usdc : balances[outcome]) : null;

  const hasPass = Boolean(pass);
  const lane: Lane = hasPass && lanePref !== "public" && now >= publicUntil ? "verified" : "public";
  const passState = pass ?? EMPTY_PASS;
  const quoteAt = amount || PROBE;
  const v = quoteVerified(pool, router.config, passState, dir, quoteAt, now, router.pendingBypass);
  const p = quotePublic(pool, router.telemetry, dir, quoteAt, slotAt(now));
  const active = lane === "verified" ? v.swap : p.swap;
  const fillable = Number.isFinite(active.out) && active.out > 0;
  const saving = amount ? Math.max(0, p.totalFee - v.effectiveFee) : 0;
  const block = lane === "verified" && amount ? v.block : null;
  const wait = hasPass ? cooldownLeft(router.config, passState, now) : 0;
  const hourLeft = Math.max(0, router.config.humanHourlyCap - hourVolumeUsed(passState, now));
  const feeBps = lane === "verified" ? v.effectiveFeeBps : p.totalFeeBps;
  const dailyBoostLeft = Math.max(0, router.config.humanDailyBonusCap - dayBonusUsed(passState, now));

  const reset = () => {
    setProblem(null);
    setReceipt(null);
  };

  async function submit(landRejected = false) {
    reset();
    setPhase("checking");
    try {
      const r = await order(
        market,
        {
          lane,
          dir,
          amountIn: amount,
          minOutput: lane === "verified" ? v.minOutput : p.minOutput,
          currentYesBps: priceToBps(pool.price),
          quotedOut: active.out,
          quotedFee: lane === "verified" ? v.effectiveFee : p.totalFee,
          quotedRebate: lane === "verified" ? v.baseRebate + v.boost : 0,
          saved: lane === "verified" ? saving : 0,
          landRejected,
        },
        setPhase,
      );
      setReceipt(r);
      setInput("");
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setPhase(null);
    }
  }

  const verb = buying ? "Buy" : "Sell";
  const publicRate = `${bps(p.totalFeeBps)} fee`;

  let action: React.ReactNode;
  if (needsWallet) {
    action = (
      <button type="button" className="btn btn-primary w-full" onClick={() => setWalletMenu(true)}>
        Connect wallet
      </button>
    );
  } else if (!amount) {
    action = (
      <button type="button" className="btn btn-primary w-full" disabled>
        {invalid ? "Enter a valid amount" : "Enter an amount"}
      </button>
    );
  } else if (mode === "live" && pass === undefined && !passError && lanePref !== "public") {
    // Still looking for a pass: sending now would charge a pass holder the public fee.
    action = (
      <button type="button" className="btn btn-primary w-full" disabled>
        Checking for a Flume Pass…
      </button>
    );
  } else if (have !== null && amount > have) {
    action = (
      <button type="button" className="btn btn-primary w-full" disabled>
        Not enough {unit}
      </button>
    );
  } else if (!fillable) {
    action = (
      <button type="button" className="btn btn-primary w-full" disabled>
        The pool cannot fill this size
      </button>
    );
  } else if (block === "cooldown") {
    action = (
      <div className="space-y-2">
        <button type="button" className="btn btn-primary w-full" disabled>
          <CooldownRing left={wait} total={router.config.humanCooldownSecs} />
          Verified Channel ready in <span className="num">{clock(wait)}</span>
        </button>
        <button type="button" className="btn btn-quiet w-full" onClick={() => setPublicUntil(now + wait)}>
          Can&rsquo;t wait? Review it on the Public Channel · <span className="num">{publicRate}</span>
        </button>
        {mode === "live" && cluster === "devnet" && (
          <button
            type="button"
            className="link block w-full text-center text-xs disabled:text-faint"
            disabled={busy}
            onClick={() => submit(true)}
          >
            {phase ? PHASE_LABEL[phase] : "Devnet: send it anyway and watch the router reject it on chain"}
          </button>
        )}
      </div>
    );
  } else if (block === "sizeCap" || block === "hourlyCap") {
    const cap = Math.min(router.config.humanSizeCap, block === "sizeCap" ? router.config.humanSizeCap : hourLeft);
    const capped = quoteVerified(pool, router.config, passState, dir, cap || PROBE, now, router.pendingBypass);
    action = (
      <div className="space-y-2">
        <p className="text-dim">
          {block === "sizeCap" ? (
            <>
              Verified Channel orders are capped at <span className="num">{usdc(router.config.humanSizeCap, 0)}</span> USDC.
            </>
          ) : (
            <>
              You have <span className="num">{usdc(hourLeft)}</span> USDC left this hour on the Verified Channel, of{" "}
              <span className="num">{usdc(router.config.humanHourlyCap, 0)}</span>.
            </>
          )}
        </p>
        {cap > 0 && (
          <button type="button" className="btn btn-primary w-full" onClick={() => setInput(toInput(cap))}>
            Lower to <span className="num">{usdc(cap)}</span> USDC · <span className="num">{bps(capped.effectiveFeeBps)} fee</span>
          </button>
        )}
        <button type="button" className="btn btn-quiet w-full" onClick={() => setLanePref("public")}>
          Send all <span className="num">{usdc(amount)}</span> on the Public Channel · <span className="num">{publicRate}</span>
        </button>
      </div>
    );
  } else {
    action = (
      <button type="button" className="btn btn-primary w-full" disabled={busy} onClick={() => submit()}>
        {phase ? (
          PHASE_LABEL[phase]
        ) : (
          <>
            {verb} {outcome.toUpperCase()} · <span className="num">{bps(feeBps)} fee</span>
            {lane === "verified" && saving > 0 && (
              <>
                {" "}
                · save <span className="num">{usdc(saving)}</span> USDC
              </>
            )}
          </>
        )}
      </button>
    );
  }

  const presets = buying ? [25, 100, 250] : [];

  return (
    <section aria-label="Order" className="panel">
      <div className="space-y-4 p-4">
        <Segmented
          name="side"
          legend="Buy or sell"
          value={side}
          onChange={(s) => {
            setSide(s);
            setInput("");
            reset();
          }}
          options={[
            { value: "buy", label: "Buy" },
            { value: "sell", label: "Sell" },
          ]}
        />
        <Segmented
          name="outcome"
          legend="Outcome"
          value={outcome}
          onChange={(o) => {
            setOutcome(o);
            reset();
          }}
          options={[
            { value: "yes", label: <>YES <span className="num">{cents(pool.price)}</span></> },
            { value: "no", label: <>NO <span className="num">{cents(1 - pool.price)}</span></> },
          ]}
        />

        <div>
          <div className="mb-1.5 flex items-baseline justify-between text-xs text-dim">
            <label htmlFor="amount">{buying ? "Amount" : `${unit} to sell`}</label>
            {!needsWallet && (
              <span>
                Balance <span className="num text-ink">{have === null ? "…" : buying ? usdc(have) : shares(have)}</span> {unit}
              </span>
            )}
          </div>
          <div className="relative">
            <input
              id="amount"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={input}
              aria-invalid={invalid}
              aria-describedby={invalid ? "amount-error" : undefined}
              onChange={(e) => {
                setInput(e.target.value.replace(/[^\d.,]/g, ""));
                reset();
              }}
              className="field num pr-16 text-base"
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-faint">{unit}</span>
          </div>
          {invalid && (
            <p id="amount-error" className="mt-1.5 text-xs text-danger">
              Use digits with up to six decimals, for example 25 or 12.50.
            </p>
          )}
          <div className="mt-2 flex gap-1.5">
            {presets.map((n) => (
              <button
                key={n}
                type="button"
                className="btn btn-quiet num min-h-9 flex-1 px-2 text-xs"
                onClick={() => {
                  setInput(String(n));
                  reset();
                }}
              >
                {n}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-quiet min-h-9 flex-1 px-2 text-xs"
              disabled={!have}
              onClick={() => {
                if (have) setInput(toInput(have));
                reset();
              }}
            >
              Max
            </button>
          </div>
        </div>

        {pass === undefined && !needsWallet ? (
          passError ? (
            <Notice tone="danger" role="alert" title="Could not check for a Flume Pass">
              The RPC did not answer. Your orders would use the Public Channel until this succeeds.{" "}
              <button type="button" className="link" onClick={refresh}>
                Try again
              </button>
            </Notice>
          ) : (
            <Skel className="h-28 w-full" />
          )
        ) : (
          <fieldset>
            <legend className="text-xs text-dim">Channel</legend>
            <ChannelOption
              lane="verified"
              checked={lane === "verified"}
              disabled={!hasPass}
              onSelect={() => {
                setLanePref("verified");
                setPublicUntil(0);
              }}
              rate={`${bps(v.effectiveFeeBps)} fee`}
              detail={
                !hasPass
                  ? "Needs a Flume Pass."
                  : !buying
                    ? "Exits keep the 1.00% creator-fee rebate. The boost is for entries."
                    : v.boostCovered
                      ? "Creator-fee rebate plus entry boost. Up to 250 USDC an order."
                      : dailyBoostLeft < v.baseRebate
                        ? "Today's 5.00 USDC of entry boost is nearly used. The 1.00% rebate still applies."
                        : "The entry boost pool is refilling. The 1.00% rebate still applies."
              }
            />
            <ChannelOption
              lane="public"
              checked={lane === "public"}
              onSelect={() => setLanePref("public")}
              rate={publicRate}
              detail={
                !buying
                  ? "PREDICT 2.00%. Exits are never surcharged."
                  : p.surcharge.bps > 0
                    ? `PREDICT 2.00% plus a ${bps(p.surcharge.bps)} skew surcharge.`
                    : "PREDICT 2.00%. No skew surcharge on this order."
              }
            />
          </fieldset>
        )}

        {amount > 0 && fillable && <Preview lane={lane} dir={dir} amount={amount} v={v} p={p} />}

        {receipt && <ReceiptNote receipt={receipt} onDismiss={() => setReceipt(null)} />}
        {problem && (
          <Notice tone="danger" role="alert" title={problem.title}>
            {problem.message}
            {problem.signature && (
              <p className="mt-1.5 text-xs">
                {problem.title === "Not confirmed" ? "Transaction:" : "Rejected on chain:"}{" "}
                <TxLink signature={problem.signature} cluster={problem.cluster ?? cluster} />
              </p>
            )}
          </Notice>
        )}

        {action}

        {pass === null && !needsWallet && <VerifyPanel key={publicKey?.toBase58()} market={market} saving={saving} />}
        {pass === null && needsWallet && (
          <p className="flex items-start gap-2 text-xs text-dim">
            <Icon name="verified" className="mt-px text-verified" />
            Verified humans pay 0.00% on entries up to 250 USDC. Connect a wallet to check for a Flume Pass.
          </p>
        )}
      </div>

      {!needsWallet && (
        <dl className="grid grid-cols-3 border-t-[1.5px] border-ink text-xs">
          {(
            [
              ["USDC", balances ? usdc(balances.usdc) : null],
              ["YES", balances ? shares(balances.yes) : null],
              ["NO", balances ? shares(balances.no) : null],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="border-l border-line px-4 py-2.5 first:border-l-0">
              <dt className="font-semibold text-dim">{label}</dt>
              <dd className="num mt-0.5 text-ink">{value ?? "…"}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
