"use client";

import { useEffect, useState } from "react";
import { CLUSTERS, type Cluster, PREDICT_PROGRAM_ID, WORLD_ID, clusterConfig } from "@/lib/config";
import { prob, usdc } from "@/lib/format";
import { poolState } from "@/lib/pmamm";
import { api } from "@/lib/client/live";
import { useNow, useSim } from "@/lib/client/hooks";
import { type MarketView, type OnchainStats, type RouterTotals, type SetupStatus, routerTotals } from "@/lib/types";
import { useFlume } from "./flume-provider";
import { AccountLink, Icon, Notice, Row, Skel } from "./ui";

const count = (n: number) => n.toLocaleString("en-US");

function Totals({ t, humans }: { t: RouterTotals; humans: number }) {
  return (
    <dl>
      <Row label="Verified humans" hint="One Flume Pass per World ID.">
        {count(humans)}
      </Row>
      <Row label="Verified Channel volume" hint={`${count(t.humanTxCount)} orders`}>
        {usdc(t.humanVolume)} USDC
      </Row>
      <Row label="Public Channel volume" hint={`${count(t.publicTxCount)} orders`}>
        {usdc(t.publicVolume)} USDC
      </Row>
      <Row label="Fees returned to humans">{usdc(t.humanRebatesPaid)} USDC</Row>
      <Row label="Captured from orders that skipped the router">{usdc(t.bypassFeesCaptured)} USDC</Row>
      <Row strong label="LP Shield, held for LPs">
        {usdc(t.lpShieldPool)} USDC
      </Row>
      <Row label="Rebate surplus, funds the entry boost">{usdc(t.humanRebateSurplus)} USDC</Row>
    </dl>
  );
}

function MarketsTable({ markets, cluster, now }: { markets: MarketView[]; cluster: Cluster; now: number }) {
  if (!markets.length) return <p className="mt-4 text-dim">No Flume markets on this cluster yet.</p>;
  return (
    <div className="mt-4 overflow-x-auto">
      <table className="w-full border-collapse text-left max-sm:block sm:min-w-[30rem]">
        <caption className="sr-only">Router counters for each market</caption>
        <thead className="max-sm:sr-only">
          <tr className="border-b-[1.5px] border-ink text-xs text-dim">
            <th scope="col" className="py-2 pr-3 font-medium">
              Market
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              YES
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Verified
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Public
            </th>
            <th scope="col" className="whitespace-nowrap py-2 pl-3 text-right font-medium">
              LP Shield
            </th>
          </tr>
        </thead>
        <tbody className="max-sm:block max-sm:border-t-[1.5px] max-sm:border-ink">
          {markets.map((m) => (
            <tr key={m.pda} className="border-b border-line last:border-b-0 max-sm:grid max-sm:grid-cols-4 max-sm:gap-x-3 max-sm:gap-y-2 max-sm:py-3">
              <th scope="row" className="py-2 pr-3 font-normal text-ink max-sm:col-span-4 max-sm:p-0 max-sm:font-medium">
                {m.name}
                {!m.simulated && (
                  <span className="mt-0.5 flex gap-3 text-xs">
                    <AccountLink address={m.pda} cluster={cluster} label="Market" />
                    {m.router && <AccountLink address={m.router.flumeConfig} cluster={cluster} label="Router config" />}
                  </span>
                )}
              </th>
              <td data-label="YES" className="num px-3 py-2 text-right max-sm:px-0 max-sm:py-0 max-sm:text-left max-sm:before:block max-sm:before:font-sans max-sm:before:text-xs max-sm:before:text-dim max-sm:before:content-[attr(data-label)]">{now ? prob(poolState(m.pool, now).price) : <Skel className="w-10" />}</td>
              <td data-label="Verified" className="num px-3 py-2 text-right max-sm:px-0 max-sm:py-0 max-sm:text-left max-sm:before:block max-sm:before:font-sans max-sm:before:text-xs max-sm:before:text-dim max-sm:before:content-[attr(data-label)]">{usdc(m.router?.telemetry.humanVolume ?? 0)}</td>
              <td data-label="Public" className="num px-3 py-2 text-right max-sm:px-0 max-sm:py-0 max-sm:text-left max-sm:before:block max-sm:before:font-sans max-sm:before:text-xs max-sm:before:text-dim max-sm:before:content-[attr(data-label)]">{usdc(m.router?.telemetry.publicVolume ?? 0)}</td>
              <td data-label="LP Shield" className="num py-2 pl-3 text-right max-sm:px-0 max-sm:py-0 max-sm:text-left max-sm:before:block max-sm:before:font-sans max-sm:before:text-xs max-sm:before:text-dim max-sm:before:content-[attr(data-label)]">{usdc(m.router?.config.lpShieldPool ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ClusterPanel({ cluster, stats, failed, now }: { cluster: Cluster; stats: OnchainStats | null; failed: boolean; now: number }) {
  const cfg = clusterConfig(cluster);
  const c = stats?.clusters.find((x) => x.cluster === cluster);
  const id = `cluster-${cluster}`;
  return (
    <section aria-labelledby={id} className="panel min-w-0 p-4 lg:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={id} className="text-base font-bold">
          {cfg.label}
        </h2>
        {cfg.ready && c?.slot != null && (
          <p className="text-xs text-dim">
            Slot <span className="num text-ink">{count(c.slot)}</span>
          </p>
        )}
      </div>
      {!cfg.ready ? (
        <Notice title="Not live yet" className="mt-3">
          Set {cfg.missing.map((name, i) => (
            <span key={name}>
              {i > 0 && " and "}
              <code className="num text-ink [overflow-wrap:anywhere]">{name}</code>
            </span>
          ))}{" "}
          to read this cluster. Until then it runs the simulation.
        </Notice>
      ) : failed || c?.error ? (
        <Notice tone="danger" role="alert" title="Could not read this cluster" className="mt-3">
          The RPC endpoint did not answer. Check the endpoint and read again.
        </Notice>
      ) : !c ? (
        <Skel className="mt-3 h-64 w-full" />
      ) : (
        <>
          <div className="mt-2">
            <Totals t={c} humans={c.verifiedHumans} />
          </div>
          <MarketsTable markets={c.markets} cluster={cluster} now={now} />
        </>
      )}
      <p className="mt-4 flex flex-wrap gap-x-4 gap-y-1 border-t border-line pt-3 text-xs text-dim">
        {cfg.flumeProgramId && <AccountLink address={cfg.flumeProgramId} cluster={cluster} label="Flume router program" />}
        <AccountLink address={PREDICT_PROGRAM_ID} cluster={cluster} label="PREDICT pm-AMM program" />
      </p>
    </section>
  );
}

interface SetupRow {
  name: string;
  unlocks: string;
  optional?: boolean;
}

const SETUP: { group: string; rows: SetupRow[] }[] = [
  {
    group: "Devnet",
    rows: [
      { name: "NEXT_PUBLIC_ORBITFLARE_DEVNET_RPC", unlocks: "Reads and transactions on devnet." },
      { name: "NEXT_PUBLIC_FLUME_DEVNET_PROGRAM_ID", unlocks: "The deployed router. With the RPC endpoint, this takes devnet out of simulation." },
      { name: "NEXT_PUBLIC_DEVNET_ALT_ADDRESS", unlocks: "Lookup table that keeps swap transactions inside the size limit.", optional: true },
      { name: "DEVNET_SANDBOX_VERIFIER_SECRET_KEY", unlocks: "Test passes without World ID. Must be a different key from the mainnet verifier.", optional: true },
      { name: "DEVNET_RELAYER_SECRET_KEY", unlocks: "Pays the Flume Pass rent. Without it the trader pays about 0.0016 SOL.", optional: true },
      { name: "ARENA_WORKER_URL", unlocks: "Live attack runs. Without it the arena plays its model.", optional: true },
    ],
  },
  {
    group: "Mainnet",
    rows: [
      { name: "NEXT_PUBLIC_ORBITFLARE_MAINNET_RPC", unlocks: "Reads and transactions on mainnet." },
      { name: "NEXT_PUBLIC_FLUME_MAINNET_PROGRAM_ID", unlocks: "The deployed router. With the RPC endpoint, this takes mainnet out of simulation." },
      { name: "NEXT_PUBLIC_MAINNET_ALT_ADDRESS", unlocks: "Lookup table that keeps swap transactions inside the size limit.", optional: true },
      { name: "VERIFIER_ED25519_SECRET_KEY", unlocks: "Signs the attestation once a World ID proof checks out." },
      { name: "MAINNET_RELAYER_SECRET_KEY", unlocks: "Pays the Flume Pass rent. Without it the trader pays about 0.0016 SOL.", optional: true },
    ],
  },
  {
    group: "World ID",
    rows: [
      { name: "NEXT_PUBLIC_WLD_APP_ID", unlocks: "The World ID app that issues proofs." },
      { name: "WLD_RP_ID", unlocks: "Identifies this site to World when it checks a proof." },
      { name: "WLD_RP_SIGNING_KEY", unlocks: "Signs each verification request. IDKit 4 will not open without it." },
    ],
  },
];

// What the browser can tell on its own. The rest comes from /api/setup.
const PUBLIC_SET: Record<string, boolean> = {
  NEXT_PUBLIC_ORBITFLARE_DEVNET_RPC: clusterConfig("devnet").rpc !== null,
  NEXT_PUBLIC_FLUME_DEVNET_PROGRAM_ID: clusterConfig("devnet").flumeProgramId !== null,
  NEXT_PUBLIC_DEVNET_ALT_ADDRESS: clusterConfig("devnet").altAddress !== null,
  NEXT_PUBLIC_ORBITFLARE_MAINNET_RPC: clusterConfig("mainnet-beta").rpc !== null,
  NEXT_PUBLIC_FLUME_MAINNET_PROGRAM_ID: clusterConfig("mainnet-beta").flumeProgramId !== null,
  NEXT_PUBLIC_MAINNET_ALT_ADDRESS: clusterConfig("mainnet-beta").altAddress !== null,
  NEXT_PUBLIC_WLD_APP_ID: WORLD_ID.ready,
};

function Setup({ server, failed }: { server: Record<string, boolean> | null; failed: boolean }) {
  return (
    <section id="setup" aria-labelledby="setup-title" className="panel scroll-mt-4 p-4 lg:p-5">
      <h2 id="setup-title" className="text-base font-bold">
        Setup
      </h2>
      <p className="mt-1 max-w-[70ch] text-dim">
        Variables go in <code className="num text-ink">apps/web/.env.local</code>; restart the server after changing
        one. A cluster runs the simulation until its RPC endpoint and router program id are both set. This list shows
        whether a variable is present, never its value.
      </p>
      {failed && (
        <Notice tone="danger" role="alert" title="Could not check the server-side variables" className="mt-3">
          The setup endpoint did not answer, so those rows show as unknown.
        </Notice>
      )}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full border-collapse text-left max-sm:block sm:min-w-[36rem]">
          <caption className="sr-only">Environment variables and whether each is set</caption>
          <thead className="max-sm:sr-only">
            <tr className="border-b-[1.5px] border-ink text-xs text-dim">
              <th scope="col" className="py-2 pr-4 font-medium">
                Variable
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                What it turns on
              </th>
              <th scope="col" className="py-2 pl-4 font-medium">
                State
              </th>
            </tr>
          </thead>
          {SETUP.map((g) => (
            <tbody key={g.group} className="max-sm:block">
              <tr className="max-sm:block max-sm:border-b-[1.5px] max-sm:border-ink">
                <th scope="colgroup" colSpan={3} className="pb-1 pt-4 font-semibold text-ink max-sm:block">
                  {g.group}
                </th>
              </tr>
              {g.rows.map((r) => {
                const set = PUBLIC_SET[r.name] ?? server?.[r.name] ?? null;
                return (
                  <tr key={r.name} className="border-b border-line align-baseline max-sm:block max-sm:py-3">
                    <th scope="row" className="num py-2 pr-4 text-xs font-normal text-ink max-sm:block max-sm:p-0 max-sm:[overflow-wrap:anywhere]">
                      {r.name}
                    </th>
                    <td className="px-4 py-2 text-dim max-sm:block max-sm:px-0 max-sm:py-1">{r.unlocks}</td>
                    <td className="whitespace-nowrap py-2 pl-4 max-sm:block max-sm:p-0">
                      {set === null ? (
                        failed ? (
                          <span className="text-dim">Unknown</span>
                        ) : (
                          <Skel className="w-12" />
                        )
                      ) : set ? (
                        <span className="inline-flex items-center gap-1.5 text-ink">
                          <Icon name="check" />
                          Set
                        </span>
                      ) : r.optional ? (
                        <span className="text-dim">Optional, not set</span>
                      ) : (
                        <span className="chip bg-amber text-xs">Missing</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    </section>
  );
}

export function StatsScreen() {
  const { mode, markets } = useFlume();
  const sim = useSim();
  const now = useNow();
  const [stats, setStats] = useState<OnchainStats | null>(null);
  const [statsFailed, setStatsFailed] = useState(false);
  const [setup, setSetup] = useState<Record<string, boolean> | null>(null);
  const [setupFailed, setSetupFailed] = useState(false);
  const [reads, setReads] = useState(0);
  const [reading, setReading] = useState(true);

  useEffect(() => {
    let stale = false;
    api<OnchainStats>("/api/stats/onchain")
      .then((d) => {
        if (stale) return;
        setStats(d);
        setStatsFailed(false);
      })
      .catch(() => !stale && setStatsFailed(true))
      .finally(() => !stale && setReading(false));
    return () => {
      stale = true;
    };
  }, [reads]);

  useEffect(() => {
    let stale = false;
    api<SetupStatus>("/api/setup")
      .then((d) => !stale && setSetup(d.set))
      .catch(() => !stale && setSetupFailed(true));
    return () => {
      stale = true;
    };
  }, []);

  const live = CLUSTERS.filter((c) => clusterConfig(c).ready);
  const anyLive = live.length > 0;
  const oneLive = live.length === 1;
  return (
    <div className="mx-auto max-w-[1180px] space-y-5 p-4 lg:p-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 pb-3 pt-4 lg:pt-8">
        <div>
          <h1 className="display text-[clamp(1.75rem,4.6vw,3rem)]">
            What the router has <span className="hl">recorded</span>
          </h1>
          <p className="mt-4 max-w-[68ch] text-base text-dim">
            Each figure is read from the router&rsquo;s own accounts through the RPC: FlumeConfig, FlumeTelemetry and
            one FlumePass per verified human. No database sits in between, so the page cannot show a number the
            program did not write.
          </p>
        </div>
        {anyLive && (
          <p className="flex items-center gap-3 text-xs text-dim">
            {stats && (
              <span>
                Read at <span className="num text-ink">{new Date(stats.readAt).toLocaleTimeString("en-GB")}</span>
              </span>
            )}
            <button
              type="button"
              className="btn btn-quiet min-h-9"
              disabled={reading}
              onClick={() => {
                setReading(true);
                setReads((n) => n + 1);
              }}
            >
              {reading ? "Reading…" : "Read again"}
            </button>
          </p>
        )}
      </header>

      {mode === "sim" && markets && (
        <section aria-labelledby="sim-totals" className="rounded-[0.875rem] border-[1.5px] border-ink bg-raised p-4 lg:p-5">
          <h2 id="sim-totals" className="text-base font-bold">
            Simulation totals
          </h2>
          <p className="mt-1 max-w-[70ch] text-dim">
            From the local model in this tab, including its seeded history. None of this is on-chain data, and it
            resets when the page reloads.
          </p>
          <div className="mt-2 grid gap-x-8 lg:grid-cols-2">
            <Totals t={routerTotals(markets)} humans={sim?.pass ? 1 : 0} />
            <MarketsTable markets={markets} cluster="devnet" now={now} />
          </div>
        </section>
      )}

      <div className={`grid gap-5 lg:items-start ${oneLive ? "lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]" : "lg:grid-cols-2"}`}>
        {[...live, ...CLUSTERS.filter((c) => !live.includes(c))].map((c) => (
          <ClusterPanel key={c} cluster={c} stats={stats} failed={statsFailed} now={now} />
        ))}
      </div>

      <Setup server={setup} failed={setupFailed} />
    </div>
  );
}
