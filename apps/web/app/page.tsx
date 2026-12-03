import Image from "next/image";
import Link from "next/link";
import { ArenaChart } from "@/components/arena-chart";
import { LandingQuote } from "@/components/landing-quote";
import { Icon } from "@/components/ui";
import { PREDICT_PROGRAM_ID, solscanAccount } from "@/lib/config";
import { DEFAULT_ROUTER_CONFIG } from "@/lib/flume/fees";
import { signedDollars, usdc } from "@/lib/format";
import { ARENA_DURATION_SECS, runArenaModel } from "@/lib/sim/arena";

// The arena model is seeded, so these are the same figures /arena plays for seed 7.
const ARENA_SEED = 7;
const run = runArenaModel(ARENA_SEED);
const points = run.map((t) => ({
  t: t.ts / 1000,
  control: t.controlLpPnlUsdc,
  flume: t.protectedLpPnlUsdc,
  shield: t.lpShieldUsdc,
}));
const result = run.at(-1)!;

const CONTAINER = "mx-auto w-full max-w-[1180px] px-5 lg:px-8";
// The same edges as CONTAINER, as grid lines, so the hero figure can bleed off the left.
const BLEED =
  "grid grid-cols-[minmax(1.25rem,1fr)_minmax(0,1116px)_minmax(1.25rem,1fr)] lg:grid-cols-[minmax(2rem,1fr)_minmax(0,1116px)_minmax(2rem,1fr)]";

// The symbol's two paths, from the Brand Kit, in a 100 x 64 box.
const INLET_AND_RIM =
  "M0 28.5 L13 15.5 H34.5 C39.6 15.5 42.7 13.1 46.3 9.5 C52.2 3.6 59.5 0 68 0 C85.6731 0 100 14.3269 100 32 C100 49.6731 85.6731 64 68 64 C59.5 64 52.8 61.1 47.0 56.1 C43.2 52.9 39.6 51 34.5 51 H0 L13 38 H36.567 C36.193 36.1 36 34.05 36 32 C36 30.84 36.06 29.67 36.19 28.5 Z M88 32 C88 20.9543 79.0457 12 68 12 C56.9543 12 48 20.9543 48 32 C48 43.0457 56.9543 52 68 52 C79.0457 52 88 43.0457 88 32 Z";
const LOWER_HALF =
  "M100 32 C100 49.6731 85.6731 64 68 64 C59.5 64 52.8 61.1 47.0 56.1 C43.2 52.9 39.6 51 34.5 51 H0 L13 38 H36.567 C36.193 36.1 36 34.05 36 32 H48 C48 43.0457 56.9543 52 68 52 C79.0457 52 88 43.0457 88 32 Z";

// Orders waiting in each lane: [offset, width] inside one 260-unit period.
// They are cut at the same 45 degrees as the inlets they feed.
const PERIOD = 260;
const VERIFIED_ORDERS = [
  [0, 46],
  [96, 24],
  [170, 34],
];
const PUBLIC_ORDERS = [
  [0, 14],
  [36, 10],
  [74, 18],
  [122, 12],
  [160, 9],
  [204, 16],
];

function Lane({ top, orders, color, className }: { top: number; orders: number[][]; color: string; className: string }) {
  const bottom = top + 13;
  return (
    <g clipPath={`url(#${className})`}>
      {/* Orders slide under the inlet's own diagonal edge. */}
      <clipPath id={className}>
        <polygon points={`-1100,${top} 13,${top} 0,${bottom} -1100,${bottom}`} />
      </clipPath>
      <g className={className} fill={color}>
        {[0, 1, 2, 3, 4].flatMap((k) =>
          orders.map(([offset, w]) => {
            const x = offset - (k + 1) * PERIOD;
            return <polygon key={`${k}-${offset}`} points={`${x},${bottom} ${x + 13},${top} ${x + 13 + w},${top} ${x + w},${bottom}`} />;
          }),
        )}
      </g>
    </g>
  );
}

/** The symbol at hero size, with orders queued in its two inlets. */
function ChannelFigure() {
  return (
    <figure className={`${BLEED} mt-12 [--h:clamp(150px,26vw,320px)] lg:mt-16`}>
      <svg
        viewBox="-1100 -8 1200 80"
        preserveAspectRatio="xMaxYMid slice"
        aria-hidden="true"
        className="col-start-1 col-end-3 row-start-1 block h-(--h) w-full"
      >
        <defs>
          <linearGradient id="approach" gradientUnits="userSpaceOnUse" x1="-520" x2="-30" y1="0" y2="0">
            <stop offset="0" stopColor="#fff" stopOpacity="0.14" />
            <stop offset="1" stopColor="#fff" stopOpacity="1" />
          </linearGradient>
          <mask id="approach-mask" maskUnits="userSpaceOnUse" x="-1100" y="0" width="1120" height="64">
            <rect x="-1100" y="0" width="1120" height="64" fill="url(#approach)" />
          </mask>
        </defs>
        <g mask="url(#approach-mask)">
          <Lane top={15.5} orders={VERIFIED_ORDERS} color="var(--color-iris)" className="flow-verified" />
          <Lane top={38} orders={PUBLIC_ORDERS} color="var(--color-citron)" className="flow-public" />
        </g>
        <path d={INLET_AND_RIM} fill="var(--color-iris)" />
        <path d={LOWER_HALF} fill="var(--color-citron)" />
      </svg>
      <div className="relative col-start-2 row-start-1 h-(--h)">
        <figcaption className="sr-only">
          Orders arrive in two lanes, the Verified Channel above and the Public Channel below, and both end in one
          shared pool.
        </figcaption>
        <p className="absolute bottom-[calc(70.7%+6px)] left-0 text-xs leading-tight sm:text-sm">
          <span className="block font-semibold text-iris">Verified Channel</span>
          <span className="text-lilac">
            <span className="num">0.00%</span> effective entry fee
          </span>
        </p>
        <p className="absolute left-0 top-[calc(73.8%+6px)] text-xs leading-tight sm:text-sm">
          <span className="block font-semibold text-citron">Public Channel</span>
          <span className="text-lilac">
            <span className="num">2.00%</span> to <span className="num">3.00%</span> fee
          </span>
        </p>
        <p className="absolute right-[calc(var(--h)*0.45)] top-1/2 -translate-y-1/2 translate-x-1/2 text-center text-[length:calc(var(--h)*0.07)] font-semibold leading-[1.15] text-ink">
          Shared
          <br />
          pool
        </p>
      </div>
    </figure>
  );
}

const TONE = {
  shield: "bg-citron",
  trader: "bg-iris",
  other: "bg-lilac/50",
} as const;

interface Part {
  pct: number;
  name: string;
  tone: keyof typeof TONE;
}

/** One fee and where it lands, drawn to scale. */
function Flow({ title, detail, parts }: { title: React.ReactNode; detail: string; parts: Part[] }) {
  return (
    <li className="grid gap-x-10 gap-y-4 border-t border-plum-line py-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div>
        <h3 className="text-lg font-semibold leading-snug">{title}</h3>
        <p className="mt-1 text-lilac">{detail}</p>
      </div>
      <div>
        <div className="flex gap-0.5" aria-hidden="true">
          {parts.map((p) => (
            <span key={p.name} className={`h-3 rounded-[1px] ${TONE[p.tone]}`} style={{ flex: `${p.pct} 0 0` }} />
          ))}
        </div>
        <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5">
          {parts.map((p) => (
            <li key={p.name} className="flex items-baseline gap-2">
              <span aria-hidden="true" className={`size-2 shrink-0 translate-y-[-1px] rounded-[1px] ${TONE[p.tone]}`} />
              <span className="num font-medium text-ink">{p.pct}%</span>
              <span className="text-lilac">{p.name}</span>
            </li>
          ))}
        </ul>
      </div>
    </li>
  );
}

const cfg = DEFAULT_ROUTER_CONFIG;
const LIMITS: [string, string][] = [
  ["Per order", `${usdc(cfg.humanSizeCap, 0)} USDC`],
  ["Between orders", `${cfg.humanCooldownSecs} seconds`],
  ["Per hour", `${usdc(cfg.humanHourlyCap, 0)} USDC`],
  ["Entry boost per day", `${usdc(cfg.humanDailyBonusCap, 0)} USDC`],
  ["Passes per World ID", "1"],
];

const NAV = [
  ["#order", "One order, twice"],
  ["#fees", "Where fees go"],
  ["#limits", "Limits"],
  ["#attack", "Attack run"],
] as const;

export default function Home() {
  return (
    <div className="bg-plum text-base leading-relaxed text-ink">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-xs focus:bg-citron focus:px-3 focus:py-2 focus:font-semibold focus:text-plum"
      >
        Skip to content
      </a>
      <header className={`${CONTAINER} flex h-18 items-center gap-8`}>
        <Link href="/" aria-label="Flume, home" className="shrink-0">
          <Image src="/brand/horizontal.svg" alt="" width={130} height={28} priority unoptimized />
        </Link>
        <nav aria-label="On this page" className="hidden gap-7 text-sm md:flex">
          {NAV.map(([href, label]) => (
            <a key={href} href={href} className="text-lilac transition-colors duration-150 hover:text-ink">
              {label}
            </a>
          ))}
        </nav>
        <Link href="/trade" className="btn btn-primary ml-auto">
          Open the app
        </Link>
      </header>

      <main id="content">
        <section className="overflow-hidden pb-20 pt-14 lg:pb-28 lg:pt-20">
          <div className={`${CONTAINER} grid items-end gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_25rem]`}>
            <h1 className="text-[clamp(2.75rem,8.2vw,6rem)] font-bold leading-[0.94] tracking-[-0.035em]">
              Two channels.
              <br />
              One pool.
            </h1>
            <div className="lg:pb-2">
              <p className="max-w-[34rem] text-lg leading-relaxed text-lilac">
                Flume is a router in front of PREDICT prediction markets on Solana. People verified with World ID enter
                at a 0% effective fee. Everyone else pays the full 2%, plus up to 1% when their order pushes the pool
                off balance, and that money goes to the people providing the liquidity.
              </p>
              <div className="mt-7 flex flex-wrap gap-3">
                <Link href="/trade" className="btn btn-primary min-h-12 px-6 text-base">
                  Open the app
                </Link>
                <Link href="/arena" className="btn btn-on-plum min-h-12 px-6 text-base">
                  Watch an attack run
                </Link>
              </div>
            </div>
          </div>
          <ChannelFigure />
        </section>

        <section id="order" className="scroll-mt-6 border-t border-plum-line py-20 lg:py-28">
          <div className={CONTAINER}>
            <div className="max-w-[44rem]">
              <h2 className="text-3xl font-semibold leading-tight tracking-[-0.02em] lg:text-[2.5rem]">
                The same order, priced twice.
              </h2>
              <p className="mt-4 text-lg text-lilac">
                Flume shows the fee before the signature. Pick a size, and say how fresh the last price move is. A bot
                that chases a move pays more for it. A person does not.
              </p>
            </div>
            <div className="mt-10">
              <LandingQuote />
            </div>
          </div>
        </section>

        <section id="fees" className="scroll-mt-6 border-t border-plum-line py-20 lg:py-28">
          <div className={CONTAINER}>
            <div className="max-w-[44rem]">
              <h2 className="text-3xl font-semibold leading-tight tracking-[-0.02em] lg:text-[2.5rem]">
                What bots pay goes to the LPs they trade against.
              </h2>
              <p className="mt-4 text-lg text-lilac">
                Liquidity providers in a prediction market lose to faster traders as the outcome becomes known. The LP
                Shield is a pool of USDC, held by the router for each market, that pays some of that back when the
                market resolves.
              </p>
            </div>
            <ul className="mt-10 border-b border-plum-line">
              <Flow
                title="PREDICT's fee: 2.00% of every order"
                detail="Half goes to PREDICT's DAO. Half goes to the market's creator, and behind Flume the creator is the router."
                parts={[
                  { pct: 50, name: "PREDICT DAO", tone: "other" },
                  { pct: 50, name: "The router", tone: "other" },
                ]}
              />
              <Flow
                title="The router's half, on a Verified Channel order"
                detail="Returned in the same transaction. On entries, a boost of the same size covers the other half."
                parts={[{ pct: 100, name: "Back to the trader", tone: "trader" }]}
              />
              <Flow
                title="The router's half, on any other order"
                detail="Public Channel orders, and orders sent straight to PREDICT without the router."
                parts={[
                  { pct: 80, name: "LP Shield", tone: "shield" },
                  { pct: 20, name: "Rebate surplus, which funds the entry boost", tone: "other" },
                ]}
              />
              <Flow
                title="Skew surcharge: 0.25% to 1.00%"
                detail="Only on Public Channel orders that push the pool further from 50/50. It grows with how recently the price moved."
                parts={[
                  { pct: 85, name: "LP Shield", tone: "shield" },
                  { pct: 15, name: "Protocol treasury", tone: "other" },
                ]}
              />
            </ul>
            <p className="mt-8 max-w-[44rem] text-lilac">
              <strong className="font-semibold text-ink">Skipping the router does not skip the fee.</strong> The router
              is the market&rsquo;s creator on PREDICT, so PREDICT pays it half of every fee, whoever placed the order.
              The next order through the router books that money, 80% of it to the LP Shield.
            </p>
          </div>
        </section>

        <section id="limits" className="scroll-mt-6 border-t border-plum-line py-20 lg:py-28">
          <div className={`${CONTAINER} grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]`}>
            <div>
              <h2 className="text-3xl font-semibold leading-tight tracking-[-0.02em] lg:text-[2.5rem]">
                The Verified Channel is sized for people.
              </h2>
              <div className="mt-5 max-w-[36rem] space-y-4 text-lilac">
                <p>
                  A Flume Pass is an on-chain account derived from a World ID nullifier and bound to one wallet. One
                  person gets one pass. Flume learns that the pass belongs to a unique human and nothing else about
                  them.
                </p>
                <p>
                  The limits are what a person needs and a market maker cannot use. Above them, the order goes through
                  the Public Channel at the public rate. The boost applies to entries only, so buying and selling back
                  always costs something, and rebates cannot be farmed.
                </p>
              </div>
            </div>
            <table className="w-full self-start border-collapse text-left">
              <caption className="sr-only">Verified Channel limits per person</caption>
              <tbody>
                {LIMITS.map(([label, value]) => (
                  <tr key={label} className="border-b border-plum-line first:border-t">
                    <th scope="row" className="py-3.5 pr-4 font-normal text-lilac">
                      {label}
                    </th>
                    <td className="num py-3.5 text-right text-lg text-ink">{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section id="attack" className="scroll-mt-6 border-t border-line bg-canvas py-20 lg:py-28">
          <div className={`${CONTAINER} grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start`}>
            <div>
              <h2 className="text-3xl font-semibold leading-tight tracking-[-0.02em] lg:text-[2.5rem]">
                One bot, two pools, thirty seconds.
              </h2>
              <div className="mt-5 max-w-[34rem] space-y-4 text-dim">
                <p>
                  The arena puts a plain PREDICT pool and the same pool behind Flume under one latency bot. In this
                  model run the plain pool&rsquo;s LPs end at{" "}
                  <span className="num text-ink">{signedDollars(result.controlLpPnlUsdc)} USDC</span>. Behind Flume
                  they end at <span className="num text-ink">{signedDollars(result.protectedLpPnlUsdc)} USDC</span>,
                  after the LP Shield collected{" "}
                  <span className="num text-ink">{signedDollars(result.lpShieldUsdc)} USDC</span> from the bot&rsquo;s
                  own fees.
                </p>
                <p>
                  The Flume line ends above the control line, not above zero. The LP Shield takes a share back. It
                  does not make arbitrage free for LPs.
                </p>
              </div>
              <Link href="/arena" className="btn btn-quiet mt-7 min-h-12 px-6 text-base">
                Run it yourself
                <Icon name="arrow" />
              </Link>
            </div>
            <div className="panel min-w-0 p-4 text-sm lg:p-5">
              <ArenaChart points={points} elapsed={ARENA_DURATION_SECS} duration={ARENA_DURATION_SECS} />
              <p className="mt-3 border-t border-line pt-3 text-xs text-faint">
                Model run, seed {ARENA_SEED}. The same run plays in the arena, event by event.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line bg-canvas py-12 text-sm">
        <div className={`${CONTAINER} grid gap-x-12 gap-y-8 md:grid-cols-[minmax(0,1fr)_auto_auto]`}>
          <div>
            <Image src="/brand/horizontal.svg" alt="Flume" width={112} height={24} unoptimized />
            <p className="mt-4 max-w-[30rem] text-dim">
              Flume is unaudited software. Prediction markets carry risk and are restricted in some places. Nothing on
              this site is financial advice.
            </p>
          </div>
          <nav aria-label="App" className="grid content-start gap-2">
            <p className="font-semibold">App</p>
            <Link className="link" href="/trade">
              Trade
            </Link>
            <Link className="link" href="/arena">
              Arena
            </Link>
            <Link className="link" href="/lp">
              LP Shield
            </Link>
            <Link className="link" href="/stats">
              Stats
            </Link>
          </nav>
          <nav aria-label="On chain" className="grid content-start gap-2">
            <p className="font-semibold">On chain</p>
            <a className="link" href={solscanAccount(PREDICT_PROGRAM_ID, "mainnet-beta")} target="_blank" rel="noreferrer">
              PREDICT pm-AMM program
            </a>
            <Link className="link" href="/stats">
              Router programs and markets
            </Link>
            <Link className="link" href="/stats#setup">
              Setup checklist
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
