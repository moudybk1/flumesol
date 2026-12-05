"use client";

import { useEffect, useRef, useState } from "react";
import { clusterConfig } from "@/lib/config";
import { prob, signedDollars } from "@/lib/format";
import { ApiFailure, api } from "@/lib/client/live";
import { ARENA_DURATION_SECS, type ArenaAction, type ArenaTick, runArenaModel } from "@/lib/sim/arena";
import Link from "next/link";
import { ArenaChart, type ArenaPoint } from "./arena-chart";
import { useFlume } from "./flume-provider";
import { ExternalLink, Icon, Notice, type Problem, problemOf } from "./ui";
import { VerifyPanel } from "./verify-panel";

const DURATION_MS = ARENA_DURATION_SECS * 1000;

const ACTION_LABEL: Record<ArenaAction, string> = {
  RUN_STARTED: "Start",
  PRICE_SHOCK: "Price move",
  CONTROL_SNIPED: "Sniped",
  BYPASS_BOT_CAPTURED: "Captured",
  PUBLIC_TAXED: "Taxed",
  PUBLIC_REBALANCE: "Rebalance",
  HUMAN_ZERO_FEE: "Human",
  SYBIL_BLOCKED: "Blocked",
  NO_ARBITRAGE: "No trade",
  RUN_COMPLETE: "Done",
};

interface Run {
  source: "model" | "live";
  /** Model runs are computed up front and played back in real time. */
  plan: ArenaTick[];
  /** Live ticks, as they arrive, with `ts` rebased to ms since the first one. */
  ticks: ArenaTick[];
  startedAt: number;
  seed: number | null;
  closed: boolean;
}

/** One row per event, with both PnL figures: the chart's table view. */
function Log({ ticks }: { ticks: ArenaTick[] }) {
  const end = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [ticks.length]);
  return (
    <div className="max-h-[26rem] overflow-auto" tabIndex={0} role="region" aria-label="Run events">
      <table className="w-full text-left sm:min-w-[40rem]">
        <thead className="sticky top-0 bg-panel text-xs text-dim">
          <tr>
            <th scope="col" className="w-16 border-b border-line py-2 pl-4 pr-2 font-normal sm:w-20">Time</th>
            <th scope="col" className="w-20 border-b border-line px-2 py-2 font-normal sm:w-24">Event</th>
            <th scope="col" className="border-b border-line px-2 py-2 font-normal">What happened</th>
            <th scope="col" className="hidden w-24 border-b border-line px-2 py-2 text-right font-normal sm:table-cell">Control LPs</th>
            <th scope="col" className="hidden w-24 border-b border-line px-4 py-2 text-right font-normal sm:table-cell">Flume LPs</th>
          </tr>
        </thead>
        <tbody>
          {ticks.map((t, i) => (
            <tr key={t.step} ref={i === ticks.length - 1 ? end : undefined} className="border-b border-line align-top last:border-b-0">
              <td className="num whitespace-nowrap py-2 pl-4 pr-2 text-faint">{(t.ts / 1000).toFixed(1)} s</td>
              <td className="whitespace-nowrap px-2 py-2">
                <span className={t.action === "SYBIL_BLOCKED" ? "chip bg-vermilion text-xs text-porcelain" : "font-medium text-ink"}>
                  {ACTION_LABEL[t.action] ?? t.action}
                </span>
              </td>
              <td className="px-2 py-2 text-dim">
                {t.message.replace(/^\[[A-Z ]+\]\s*/, "")}
                {t.solscanUrl && (
                  <>
                    {" "}
                    <ExternalLink href={t.solscanUrl} className="text-xs">
                      Transaction
                    </ExternalLink>
                  </>
                )}
                {/* On a phone the two PnL columns fold into the row. */}
                <span className="num mt-1 block text-xs text-faint sm:hidden">
                  Control {signedDollars(t.controlLpPnlUsdc)} · Flume {signedDollars(t.protectedLpPnlUsdc)}
                </span>
              </td>
              <td className="num hidden whitespace-nowrap px-2 py-2 text-right sm:table-cell">{signedDollars(t.controlLpPnlUsdc)}</td>
              <td className="num hidden whitespace-nowrap px-4 py-2 text-right sm:table-cell">{signedDollars(t.protectedLpPnlUsdc)}</td>
            </tr>
          ))}
          {!ticks.length && (
            <tr>
              <td colSpan={5} className="px-4 py-8 text-center text-dim">
                Events appear here as the run plays: each attack, what it cost each pool, and what the router did.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The judge's path on devnet: a sandbox pass, a 0% trade, then a second trade
 * inside the cooldown that the router rejects on chain.
 */
function JudgeSandbox() {
  const { cluster, setCluster, mode, markets, pass, publicKey, setWalletMenu } = useFlume();
  if (!clusterConfig("devnet").ready) return null;
  const steps = (
    <ol className="mt-3 list-decimal space-y-1.5 pl-5">
      <li>Get a sandbox Flume Pass for your devnet wallet. The relayer pays the fee.</li>
      <li>
        Buy on the Verified Channel: <span className="num">0.00%</span> effective fee, rebate in the same transaction.
      </li>
      <li>
        Within <span className="num">20</span> s, send another. The ticket offers to send it anyway, and the router
        rejects it on chain with <span className="num">NullifierCooldownActive (6003)</span>.
      </li>
    </ol>
  );
  return (
    <section aria-labelledby="judge-title" className="grid gap-4 rounded-[0.875rem] border-[1.5px] border-ink bg-mint-soft p-4 md:grid-cols-[minmax(0,1fr)_22rem] lg:p-6">
      <div>
        <h2 id="judge-title" className="text-base font-bold">
          Judge sandbox
        </h2>
        <p className="mt-1 max-w-[60ch]">Try the Verified Channel yourself, without a World ID scan.</p>
        {steps}
      </div>
      <div className="self-start">
        {cluster !== "devnet" || mode !== "live" ? (
          <button type="button" className="btn btn-quiet w-full bg-panel" onClick={() => setCluster("devnet")}>
            Switch to Devnet
          </button>
        ) : pass ? (
          <Notice tone="verified" title="This wallet holds a Flume Pass">
            <Link href="/trade" className="link mt-1 inline-flex items-center gap-1">
              Open the Trade terminal <Icon name="arrow" className="size-3.5" />
            </Link>
          </Notice>
        ) : !publicKey ? (
          <button type="button" className="btn btn-primary w-full" onClick={() => setWalletMenu(true)}>
            Connect a devnet wallet
          </button>
        ) : markets?.length ? (
          <VerifyPanel market={markets[0]} saving={0} />
        ) : (
          <Notice title="No devnet markets yet">The sandbox needs one Flume market on devnet to register against.</Notice>
        )}
      </div>
    </section>
  );
}

export function ArenaScreen() {
  const devnet = clusterConfig("devnet");
  const [run, setRun] = useState<Run | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const stream = useRef<EventSource | null>(null);

  // One clock drives the playhead for both kinds of run.
  const startedAt = run?.startedAt;
  useEffect(() => {
    if (startedAt === undefined) return;
    const id = setInterval(() => {
      const ms = performance.now() - startedAt;
      setElapsed(Math.min(DURATION_MS, ms));
      if (ms >= DURATION_MS) clearInterval(id);
    }, 100);
    return () => clearInterval(id);
  }, [startedAt]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stream.current?.close();
    };
  }, []);

  function startModel(why: string | null) {
    const seed = Math.floor(Math.random() * 1_000_000);
    setNote(why);
    setElapsed(0);
    setRun({ source: "model", plan: runArenaModel(seed), ticks: [], startedAt: performance.now(), seed, closed: true });
  }

  async function startLive() {
    const { runId } = await api<{ runId: string }>("/api/bot-arena/start", {});
    if (!mounted.current) return; // left the page while the run was starting
    stream.current?.close();
    const es = new EventSource(`/api/bot-arena/stream?runId=${encodeURIComponent(runId)}`);
    stream.current = es;
    setNote(null);
    setElapsed(0);
    setRun({ source: "live", plan: [], ticks: [], startedAt: performance.now(), seed: null, closed: false });
    let first: number | null = null;
    const close = () => {
      es.close();
      setRun((r) => (r && r.source === "live" ? { ...r, closed: true } : r));
    };
    const onTick = (e: MessageEvent<string>) => {
      let tick: ArenaTick;
      try {
        tick = JSON.parse(e.data);
      } catch {
        return;
      }
      first ??= tick.ts;
      const rebased = { ...tick, ts: tick.ts - first };
      setRun((r) => (r && r.source === "live" ? { ...r, ticks: [...r.ticks, rebased] } : r));
      if (tick.action === "RUN_COMPLETE") close();
    };
    es.addEventListener("tick", onTick);
    es.onmessage = onTick;
    es.onerror = () => {
      close();
      setProblem((p) => p ?? { title: "The stream ended early", message: "The arena worker closed the connection before the run finished." });
    };
  }

  /** Jump a model run's playhead to the end. */
  function skip() {
    setElapsed(DURATION_MS);
    setRun((r) => r && { ...r, startedAt: performance.now() - DURATION_MS });
  }

  async function launch() {
    setProblem(null);
    setStarting(true);
    try {
      if (!devnet.ready) startModel(null);
      else await startLive();
    } catch (e) {
      if (e instanceof ApiFailure && e.code === "ARENA_WORKER_NOT_CONFIGURED") {
        startModel("No arena worker is connected to this deployment, so this is a model run rather than devnet transactions.");
      } else setProblem(problemOf(e));
    } finally {
      setStarting(false);
    }
  }

  const ticks = run ? (run.source === "model" ? run.plan.filter((t) => t.ts <= elapsed) : run.ticks) : [];
  const points: ArenaPoint[] = ticks.map((t) => ({
    t: t.ts / 1000,
    control: t.controlLpPnlUsdc,
    flume: t.protectedLpPnlUsdc,
    shield: t.lpShieldUsdc,
  }));
  const last = ticks.at(-1);
  const finished = ticks.some((t) => t.action === "RUN_COMPLETE");
  const playing = Boolean(run) && !finished && !(run?.source === "live" && run.closed);
  const reference = [...ticks].reverse().find((t) => t.referencePriceBps !== undefined)?.referencePriceBps;

  return (
    <div className="mx-auto max-w-[1100px] space-y-4 p-4 lg:space-y-5 lg:p-6">
      <header className="grid gap-5 pb-3 pt-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end lg:pt-8">
        <div>
          <h1 className="display text-[clamp(1.75rem,4.6vw,3rem)]">
            HFT <span className="hl">attack</span> arena
          </h1>
          <p className="mt-4 max-w-[65ch] text-base text-dim">
            Two identical pools, one arbitrage bot, thirty seconds. The control pool is plain PREDICT. The other has
            the Flume router in front of it. The bot snipes stale prices, calls PREDICT directly to skip the router,
            and reuses one World ID from a second wallet.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {run?.source === "model" && playing && (
            <button type="button" className="link text-xs" onClick={skip}>
              Skip to the result
            </button>
          )}
          <button type="button" className="btn btn-primary min-h-12 px-6 text-base" disabled={starting || playing} onClick={launch}>
            {starting ? "Starting…" : playing ? "Run in progress…" : run ? "Run it again" : "Launch attack run (30 s)"}
          </button>
        </div>
      </header>

      {problem && (
        <Notice tone="danger" role="alert" title={problem.title}>
          {problem.message}
        </Notice>
      )}

      <section aria-label="Run result" className="panel overflow-hidden">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-3 text-xs text-dim">
          {run ? (
            run.source === "model" ? (
              <>
                <strong className="chip bg-blush text-xs">Model run</strong>
                <span>
                  Computed with the same curve and fee code the router is specified to run. No transactions.
                  {run.seed !== null && (
                    <>
                      {" "}
                      Seed <span className="num text-ink">{run.seed}</span>.
                    </>
                  )}
                </span>
              </>
            ) : (
              <>
                <strong className="chip bg-mint text-xs">Live on devnet</strong>
                <span>Every event links to its transaction.</span>
              </>
            )
          ) : devnet.ready ? (
            <span>Runs on devnet with real transactions when an arena worker is connected.</span>
          ) : (
            <span>
              <strong className="chip mr-1.5 bg-blush text-xs">Model run</strong> Devnet is not configured, so the run is
              computed locally with the router&rsquo;s own fee code.
            </span>
          )}
        </p>
        {note && <p className="border-b border-line px-4 py-2.5 text-xs text-dim">{note}</p>}

        <dl className="grid grid-cols-2 border-b-[1.5px] border-ink md:grid-cols-4">
          {(
            [
              ["Control LPs", last ? signedDollars(last.controlLpPnlUsdc) : "0.00", "USDC", "bg-blush"],
              ["Flume LPs", last ? signedDollars(last.protectedLpPnlUsdc) : "0.00", "USDC", "bg-mint"],
              ["Paid into the LP Shield", last ? signedDollars(last.lpShieldUsdc) : "0.00", "USDC", "bg-amber"],
              ["Reference YES price", reference !== undefined ? prob(reference / 10_000, 2) : "50.00%", "", ""],
            ] as const
          ).map(([label, value, unit, bg], i) => (
            <div
              key={label}
              className={`px-4 py-3.5 ${bg} ${i % 2 ? "border-l-[1.5px] border-ink" : ""} ${i > 1 ? "border-t-[1.5px] border-ink md:border-t-0" : ""} ${i === 2 ? "md:border-l-[1.5px]" : ""}`}
            >
              <dt className="text-xs font-semibold">{label}</dt>
              <dd className="mt-1">
                <span className="num text-2xl font-semibold tracking-[-0.03em]">{value}</span>{" "}
                <span className="text-xs">{unit}</span>
              </dd>
            </div>
          ))}
        </dl>

        <div className="p-4">
          <ArenaChart points={points} elapsed={elapsed / 1000} duration={ARENA_DURATION_SECS} />
        </div>
      </section>

      <section aria-labelledby="log-title" className="panel overflow-hidden">
        <h2 id="log-title" className="border-b border-line px-4 py-3 text-base font-bold">
          Event log
        </h2>
        <Log ticks={ticks} />
      </section>

      <JudgeSandbox />

      <section aria-labelledby="reading-title" className="grid gap-x-10 gap-y-3 py-2 md:grid-cols-[14rem_minmax(0,1fr)]">
        <h2 id="reading-title" className="text-base font-bold">
          How to read the result
        </h2>
        <div className="max-w-[65ch] space-y-3 text-dim">
          <p>
            Both pools see the same price moves and the same orders, so the bot takes about the same from each. The
            difference is where the fees go. On the control pool none of the 2.00% reaches the LPs. Behind Flume the
            router keeps 80% of the creator fee and 85% of any skew surcharge for them, and the surcharge trims the
            bot&rsquo;s most damaging orders.
          </p>
          <p>
            So the Flume line ends above the control line, not above zero. The LP Shield takes a share back from the
            bots. It does not make arbitrage free for LPs.
          </p>
        </div>
      </section>
    </div>
  );
}
