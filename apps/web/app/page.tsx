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
// The outline every drawn shape carries, in the symbol's own units.
const OUTLINE = { stroke: "var(--color-ink)", strokeWidth: 0.5, strokeLinejoin: "round" } as const;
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
        <polygon points={`-1100,${top - 1} 14,${top - 1} -1,${bottom + 1} -1100,${bottom + 1}`} />
      </clipPath>
      <g className={className} fill={color} {...OUTLINE}>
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
    <figure className={`${BLEED} mt-12 [--h:clamp(150px,26vw,320px)] lg:mt-14`}>
      <svg
        viewBox="-1100 -8 1200 80"
        preserveAspectRatio="xMaxYMid slice"
        aria-hidden="true"
        className="col-start-1 col-end-3 row-start-1 block h-(--h) w-full"
      >
        <Lane top={15.5} orders={VERIFIED_ORDERS} color="var(--color-oxblood)" className="flow-verified" />
        <Lane top={38} orders={PUBLIC_ORDERS} color="var(--color-vermilion)" className="flow-public" />
        <path d={INLET_AND_RIM} fill="var(--color-oxblood)" {...OUTLINE} />
        <path d={LOWER_HALF} fill="var(--color-vermilion)" {...OUTLINE} />
      </svg>
      <div className="relative col-start-2 row-start-1 h-(--h)">
        <figcaption className="sr-only">
          Orders arrive in two lanes, the Verified Channel above and the Public Channel below, and both end in one
          shared pool.
        </figcaption>
        <p className="absolute bottom-[calc(70.7%+8px)] left-0 text-xs leading-tight sm:text-sm">
          <span className="chip bg-oxblood text-porcelain">Verified Channel</span>
          <span className="ml-2 hidden text-dim sm:inline">
            <span className="num text-ink">0.00%</span> effective entry fee
          </span>
        </p>
        <p className="absolute left-0 top-[calc(73.8%+8px)] text-xs leading-tight sm:text-sm">
          <span className="chip bg-vermilion text-porcelain">Public Channel</span>
          <span className="ml-2 hidden text-dim sm:inline">
            <span className="num text-ink">2.00%</span> to <span className="num text-ink">3.00%</span> fee
          </span>
        </p>
        <p className="absolute right-[calc(var(--h)*0.45)] top-1/2 -translate-y-1/2 translate-x-1/2 text-center text-[length:calc(var(--h)*0.07)] font-bold uppercase leading-[1.1] tracking-[-0.02em]">
          Shared
          <br />
          pool
        </p>
      </div>
    </figure>
  );
}

// A section's flat colour and the text colour that reads on it.
const tone = (name: "vermilion" | "oxblood" | "amber") =>
  ({
    "--tone": `var(--color-${name})`,
    "--tone-ink": `var(--color-${name === "amber" ? "ink" : "porcelain"})`,
    // Ink is the hover fill, except on the block that is already ink.
    "--tone-hover": `var(--color-${name === "oxblood" ? "vermilion" : "ink"})`,
  }) as React.CSSProperties;

/** Round oxblood bullets under a feature: two short facts. */
function Facts({ items }: { items: string[] }) {
  return (
    <ul className="mt-6 flex flex-wrap gap-x-6 gap-y-3">
      {items.map((item) => (
        <li key={item} className="flex items-center gap-2.5 font-semibold">
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-ink text-porcelain">
            <Icon name="check" className="size-3.5" />
          </span>
          {item}
        </li>
      ))}
    </ul>
  );
}

/** A numbered row: the product at work on a flat colour block, and what it shows beside it. */
function Feature({
  id,
  n,
  color,
  flip = false,
  title,
  facts,
  cta,
  visual,
  children,
}: {
  id: string;
  n: string;
  color: Parameters<typeof tone>[0];
  flip?: boolean;
  title: string;
  facts: string[];
  cta: { href: string; label: string };
  visual: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} style={tone(color)} className="scroll-mt-8 py-12 lg:py-20">
      <div className={`${CONTAINER} grid items-start gap-x-16 gap-y-10 lg:grid-cols-2`}>
        <div className={`max-w-[34rem] lg:sticky lg:top-24 lg:py-6 ${flip ? "" : "lg:order-last"}`}>
          <span className="badge-n bg-(--tone) text-(--tone-ink)">{n}</span>
          <h2 id={`${id}-title`} className="mt-6 text-[1.75rem] font-bold leading-[1.12] tracking-[-0.025em] lg:text-[2.25rem]">
            {title}
          </h2>
          <div className="mt-4 space-y-4 text-dim">{children}</div>
          <Facts items={facts} />
          <Link
            href={cta.href}
            className="btn mt-8 border-ink bg-(--tone) text-(--tone-ink) hover:border-(--tone-hover) hover:bg-(--tone-hover) hover:text-porcelain"
          >
            {cta.label}
            <Icon name="arrow" />
          </Link>
        </div>
        <div className="min-w-0 bg-(--tone) p-4 sm:p-8 lg:p-10">{visual}</div>
      </div>
    </section>
  );
}

const FLOW_TONE = {
  shield: "bg-amber",
  trader: "bg-mint",
  other: "bg-raised",
} as const;

interface Part {
  pct: number;
  name: string;
  tone: keyof typeof FLOW_TONE;
}

/** One fee and where it lands, drawn to scale. */
function Flow({ title, detail, parts }: { title: React.ReactNode; detail: string; parts: Part[] }) {
  return (
    <li className="border-t border-line py-5 first:border-t-0 first:pt-0 last:pb-0">
      <h3 className="font-semibold leading-snug text-ink">{title}</h3>
      <p className="mt-1 text-sm text-dim">{detail}</p>
      <div className="mt-3 flex h-4 overflow-hidden rounded-full border-[1.5px] border-ink" aria-hidden="true">
        {parts.map((p) => (
          <span
            key={p.name}
            className={`border-l-[1.5px] border-ink first:border-l-0 ${FLOW_TONE[p.tone]}`}
            style={{ flex: `${p.pct} 0 0` }}
          />
        ))}
      </div>
      <ul className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {parts.map((p) => (
          <li key={p.name} className="flex items-baseline gap-2">
            <span
              aria-hidden="true"
              className={`size-2.5 shrink-0 rounded-full border border-ink ${FLOW_TONE[p.tone]}`}
            />
            <span className="num font-medium text-ink">{p.pct}%</span>
            <span className="text-dim">{p.name}</span>
          </li>
        ))}
      </ul>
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

const SCREENS = [
  ["/trade", "Trade", "bg-vermilion text-porcelain", "Pick a market and a size. Both channels are priced before you sign."],
  ["/arena", "Arena", "bg-blush", "Put a plain pool and the same pool behind Flume under one bot for thirty seconds."],
  ["/lp", "LP Shield", "bg-amber", "Add liquidity to a market, then claim your share of the shield once it resolves."],
  ["/stats", "Stats", "bg-mint", "What the router has recorded on each cluster, and the setup checklist."],
] as const;

const BOT_MOVES = [
  ["bg-blush", "Snipes stale prices as the reference moves."],
  ["bg-amber", "Calls PREDICT directly to skip the router."],
  ["bg-mint", "Reuses one World ID from a second wallet."],
] as const;

export default function Home() {
  return (
    <div className="text-base leading-relaxed">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:border-[1.5px] focus:border-ink focus:bg-panel focus:px-4 focus:py-2 focus:font-semibold focus:text-ink"
      >
        Skip to content
      </a>
      <header className={`${CONTAINER} grid h-20 grid-cols-[auto_1fr] items-center gap-6 lg:grid-cols-[auto_1fr_auto]`}>
        <Link href="/" aria-label="Flume, home" className="justify-self-start">
          <Image src="/brand/horizontal.svg" alt="" width={307} height={66} priority unoptimized className="h-7 w-auto" />
        </Link>
        <nav aria-label="On this page" className="hidden justify-center gap-8 text-sm font-semibold lg:flex">
          {NAV.map(([href, label]) => (
            <a key={href} href={href} className="link decoration-transparent">
              {label}
            </a>
          ))}
        </nav>
        <div className="flex justify-end gap-2">
          <Link href="/arena" className="btn btn-quiet hidden whitespace-nowrap sm:inline-flex">
            Watch an attack run
          </Link>
          <Link href="/trade" className="btn btn-primary whitespace-nowrap">
            Open the app
          </Link>
        </div>
      </header>

      <main id="content">
        <section className="overflow-hidden pb-14 pt-12 lg:pb-20 lg:pt-16">
          <div className={`${CONTAINER} text-center`}>
            <h1 className="display text-[clamp(2.5rem,9.4vw,6rem)]">
              Two{" "}
              <span className="hl">channels.</span>
              <br />
              One{" "}
              <span className="hl bg-oxblood">pool.</span>
            </h1>
            <p className="mx-auto mt-7 max-w-[40rem] text-lg leading-relaxed text-dim">
              Flume is a router in front of PREDICT prediction markets on Solana. People verified with World ID enter at
              a 0% effective fee. Everyone else pays the full 2%, plus up to 1% when their order pushes the pool off
              balance, and that money goes to the people providing the liquidity.
            </p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <Link href="/trade" className="btn btn-primary min-h-13 px-8 text-base">
                Open the app
              </Link>
              <Link href="/arena" className="btn btn-quiet min-h-13 px-8 text-base">
                Watch an attack run
              </Link>
            </div>
          </div>
          <ChannelFigure />
        </section>

        <Feature
          id="order"
          n="01"
          color="amber"
          title="The same order, priced twice."
          facts={["The fee shows before you sign", "Chasing a move costs more"]}
          cta={{ href: "/trade", label: "Open the trade ticket" }}
          visual={<LandingQuote />}
        >
          <p>
            Flume shows the fee before the signature. Pick a size, and say how fresh the last price move is. A bot that
            chases a move pays more for it. A person does not.
          </p>
        </Feature>

        <Feature
          id="fees"
          n="02"
          color="vermilion"
          flip
          title="What bots pay goes to the LPs they trade against."
          facts={["Paid out when the market resolves", "Bypass orders still pay"]}
          cta={{ href: "/lp", label: "See the LP Shield" }}
          visual={
            <ul className="panel p-5 lg:p-6">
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
          }
        >
          <p>
            Liquidity providers in a prediction market lose to faster traders as the outcome becomes known. The LP
            Shield is a pool of USDC, held by the router for each market, that pays some of that back when the market
            resolves.
          </p>
          <p>
            <strong className="font-semibold text-ink">Skipping the router does not skip the fee.</strong> The router is
            the market&rsquo;s creator on PREDICT, so PREDICT pays it half of every fee, whoever placed the order. The
            next order through the router books that money, 80% of it to the LP Shield.
          </p>
        </Feature>

        <Feature
          id="limits"
          n="03"
          color="oxblood"
          title="The Verified Channel is sized for people."
          facts={["One pass per World ID", "The boost is for entries only"]}
          cta={{ href: "/trade", label: "Get a Flume Pass" }}
          visual={
            <table className="panel w-full border-separate border-spacing-0 px-5 py-2 text-left lg:px-6">
              <caption className="sr-only">Verified Channel limits per person</caption>
              <tbody>
                {LIMITS.map(([label, value]) => (
                  <tr key={label} className="[&:not(:last-child)>*]:border-b [&>*]:border-line">
                    <th scope="row" className="py-4 pr-4 font-normal text-dim">
                      {label}
                    </th>
                    <td className="num py-4 text-right text-lg font-medium">{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        >
          <p>
            A Flume Pass is an on-chain account derived from a World ID nullifier and bound to one wallet. One person
            gets one pass. Flume learns that the pass belongs to a unique human and nothing else about them.
          </p>
          <p>
            The limits are what a person needs and a market maker cannot use. Above them, the order goes through the
            Public Channel at the public rate. The boost applies to entries only, so buying and selling back always
            costs something, and rebates cannot be farmed.
          </p>
        </Feature>

        <section aria-labelledby="screens-title" className="py-12 lg:py-20">
          <div className={`${CONTAINER} text-center`}>
            <h2 id="screens-title" className="display text-[clamp(2rem,5.4vw,3.5rem)]">
              Four screens.
              <br />
              One <span className="hl bg-amber text-ink">router.</span>
            </h2>
            <p className="mx-auto mt-5 max-w-[34rem] text-dim">
              With no cluster configured the app runs on a local model of the router with a test wallet, so you can try
              every screen before anything is sent to a chain.
            </p>
          </div>
          <ul className={`${CONTAINER} mt-12 grid max-w-[900px] gap-x-12 gap-y-2 text-left sm:grid-cols-2`}>
            {SCREENS.map(([href, name, bg, line]) => (
              <li key={href}>
                <Link
                  href={href}
                  className="group flex gap-4 rounded-2xl p-3 transition-colors duration-200 hover:bg-raised"
                >
                  <span
                    className={`grid size-11 shrink-0 place-items-center rounded-full border-[1.5px] border-ink ${bg} transition-transform duration-300 ease-(--ease-out-expo) group-hover:translate-x-1`}
                  >
                    <Icon name="arrow" />
                  </span>
                  <span>
                    <span className="block font-bold">{name}</span>
                    <span className="block text-sm text-dim">{line}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <section id="attack" aria-labelledby="attack-title" className="on-dark scroll-mt-0 py-16 lg:py-24">
          <div className={CONTAINER}>
            <h2 id="attack-title" className="display text-[clamp(1.5rem,3.7vw,2.75rem)] leading-[1.08]">
              One bot. Two pools. Thirty seconds. The plain pool&rsquo;s LPs end at{" "}
              <span className="whitespace-nowrap text-blush">{signedDollars(result.controlLpPnlUsdc)} USDC</span>. Behind
              Flume they lose {usdc((result.lpShieldUsdc - result.protectedLpPnlUsdc) * 1_000_000)}, the LP Shield pays
              back <span className="whitespace-nowrap text-amber">{signedDollars(result.lpShieldUsdc)} USDC</span> from the
              bot&rsquo;s own fees, and they end at{" "}
              <span className="whitespace-nowrap text-mint">{signedDollars(result.protectedLpPnlUsdc)} USDC</span>.
            </h2>

            <div className="mt-10 min-w-0 rounded-2xl bg-canvas p-4 text-sm text-ink sm:p-6 lg:mt-12 lg:p-8">
              <ArenaChart points={points} elapsed={ARENA_DURATION_SECS} duration={ARENA_DURATION_SECS} />
              <p className="mt-4 border-t border-ink/20 pt-3 text-xs text-ink/75">
                Model run, seed {ARENA_SEED}. The same run plays in the arena, event by event.
              </p>
            </div>

            <div className="mt-10 grid gap-x-16 gap-y-10 lg:mt-12 lg:grid-cols-2">
              <div>
                <h3 className="display text-2xl leading-[1.08] lg:text-[1.75rem]">
                  The Flume line ends above the control line, not above zero.
                </h3>
                <p className="mt-4 max-w-[30rem] text-rose">
                  The LP Shield takes a share back from the bots. It does not make arbitrage free for LPs.
                </p>
                <Link href="/arena" className="btn btn-primary mt-7">
                  Run it yourself
                  <Icon name="arrow" />
                </Link>
              </div>
              <div>
                <p className="font-semibold">In those thirty seconds the bot:</p>
                <ul className="mt-4 space-y-4 text-rose">
                  {BOT_MOVES.map(([bg, line]) => (
                    <li key={line} className="flex items-start gap-3.5">
                      <span aria-hidden="true" className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-md text-ink ${bg}`}>
                        <Icon name="arrow" className="size-3.5" />
                      </span>
                      {line}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        <section aria-labelledby="start-title" className="py-12 lg:py-20">
          <div className={CONTAINER}>
            <div className="on-dark rounded-2xl bg-vermilion px-5 py-12 text-center sm:px-10 lg:py-16">
              <h2 id="start-title" className="display mx-auto max-w-[18ch] text-[clamp(2rem,5.6vw,3.75rem)]">
                See the <span className="hl bg-oxblood">fee</span> before you sign.
              </h2>
              <p className="mx-auto mt-5 max-w-[36rem] font-medium">
                Open the trade ticket, pick a market and a size, and read what each channel would charge. Then decide.
              </p>
              <div className="mt-8 flex flex-wrap justify-center gap-3">
                <Link href="/trade" className="btn btn-primary min-h-13 px-8 text-base">
                  Open the app
                </Link>
                <Link href="/stats#setup" className="btn btn-quiet min-h-13 px-8 text-base">
                  Setup checklist
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="pb-8 pt-4 text-sm">
        <div className={`${CONTAINER} grid gap-x-12 gap-y-8 md:grid-cols-[minmax(0,1fr)_auto_auto]`}>
          <div>
            <Link href="/" aria-label="Flume, home" className="inline-block">
              <Image src="/brand/horizontal.svg" alt="" width={307} height={66} unoptimized className="h-7 w-auto" />
            </Link>
            <p className="mt-4 max-w-[30rem] text-dim">
              Flume is unaudited software. Prediction markets carry risk and are restricted in some places. Nothing on
              this site is financial advice.
            </p>
          </div>
          <nav aria-label="App" className="grid content-start gap-2">
            <p className="font-bold">App</p>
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
            <p className="font-bold">On chain</p>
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
        <p className={`${CONTAINER} mt-10`}>
          <span className="block border-t border-ink pt-4 text-xs text-dim">Two channels. One pool.</span>
        </p>
      </footer>
    </div>
  );
}
