# Flume

**One pool, two channels.** Flume is a router in front of [PREDICT pm-AMM](https://predict-pm-amm.dev)
prediction markets on Solana. People who prove once with World ID that they are one person trade
through the **Verified Channel** at a 0.00% effective entry fee. Everyone else, bots included, uses the
**Public Channel** and pays PREDICT's full 2%, plus up to 1% when their order pushes the pool further
off balance. The fees bots pay are routed back to the pool's liquidity providers as the **LP Shield**.

Both channels trade against the same PREDICT pool, so liquidity is never split.

## Why PREDICT pm-AMM

PREDICT implements Paradigm's pm-AMM (Moallemi & Robinson, 2024), an AMM built for outcome tokens.
The YES price is $P = \Phi\big((y-x)/L_{\text{eff}}\big)$ and liquidity decays as
$L_{\text{eff}}(t) = L_0\sqrt{T-t}$. That schedule keeps the LPs' expected loss-versus-rebalancing
(LVR) spread evenly over the market's life instead of piling up at the end, which is the right shape
for a market that converges to 0 or 1.

What it does not do is pay LPs. PREDICT charges 2% on the USDC leg of every swap: 1% to the PREDICT DAO
and 1% to the market's `authority`. LPs get none of it, while arbitrage bots that watch outside prices
take the LVR. Flume makes itself the market authority (a program-derived address, so PREDICT is
used as deployed, not forked) and books that 1% creator fee:

- **80% to the LP Shield**, paid pro rata to the market's LPs after resolution, and 20% to the
  rebate surplus that funds the verified humans' entry boost.
- **Public Channel surcharge**: 25 to 100 bps, only on buys that push the price further from 50/50,
  higher when the price has just moved fast. 85% of it goes to the LP Shield.
- **Verified Channel**: the 1% creator fee comes straight back to the trader in the same
  transaction, plus up to 1% more from the surplus on entries (at most 5 USDC a day per person).
  Exits keep the 1% rebate and get no boost, so a buy-then-sell wash trade always loses money.

The LP Shield takes part of the bots' take back for LPs. It does not make arbitrage free.

## How it fits together

```mermaid
flowchart LR
  H[Verified human] -->|swap_verified| R
  B[Bot / anyone] -->|swap_public| R
  B -.->|direct PREDICT swap| P
  R[flume_router<br/>authority of the market] -->|CPI swap| P[PREDICT pm-AMM pool]
  P -->|1% creator fee| V[(router vault)]
  V -->|80%| S[LP Shield]
  V -->|20%| X[rebate surplus]
  X -->|entry boost| H
  W[World ID proof] --> A[/api/world-verify/] -->|Ed25519 attestation| R
```

- `programs/flume_router`: the Anchor program. `create_flume_market`, `register_flume_pass`,
  `swap_verified`, `swap_public`, `resolve_market_admin`, `claim_lp_shield`, plus
  `fund_rebate_surplus`, `sweep_stray_fees`, `withdraw_treasury`, `close_out_market` and a two-step
  wallet rebind. The
  hourly cap on verified volume drains continuously over the hour rather than resetting at a window
  boundary, so no two-window burst is possible.
- `apps/web`: the Next.js app (trade terminal, HFT attack arena, LP Shield, stats) and its API routes:
  World ID verification, the gasless relayer, the devnet judge sandbox, quotes, on-chain stats.
  Without configuration it runs a labelled simulation, so it works out of the box.
- `workers/hft-arena`: the devnet worker that fires real arbitrage transactions at a plain PREDICT
  pool and a Flume pool for the arena.
- `scripts/admin.ts`: create, seed, fund, resolve, sweep and withdraw from markets on any cluster,
  plus plain PREDICT control markets for the arena.
- `scripts/e2e-lifecycle.ts`: one full market lifecycle against a live cluster, checked step by step.
- `tests/`: the router running in LiteSVM against a PREDICT stand-in; `apps/web/lib/flume.test.ts`
  for pricing, fees and the simulation.
- `flume-master-pack/`: the original specification. `Flume-Brand-Kit/`: logo, colours, fonts.

## Run it

```bash
cd apps/web && npm install && npm run dev
```

Open http://localhost:3000. With no `.env.local` every screen runs the simulation. To go live, see
[apps/web/README.md](apps/web/README.md#go-live).

```bash
npm install && npm test     # router tests (builds the PREDICT stand-in first)
cd apps/web && npm test     # pricing, fee rules, simulation
```

Building the program needs Anchor 1.2.2 and the Solana CLI: `anchor build`.

## Deploying

Devnet, from the repo root, after `anchor build` and `npm install` in `apps/web` (the scripts use
its packages; Node 22.18 or newer runs them). Put about 5 devnet SOL in `.keys/admin.json` (it
becomes the program's upgrade authority; the 370 KB program alone needs about 3), then:

```bash
scripts/devnet-setup.sh
```

It deploys the router, funds the relayer and arena wallets, takes test USDC from PREDICT's faucet,
creates three trading markets plus the arena's control and Flume pools, and writes
`apps/web/.env.local` and `.keys/arena.env`. Set `RPC_URL` first to use your own devnet RPC
instead of the public one. When it finishes it prints the commands to start the arena worker, the
app, and an end-to-end check against the deployed program.

### Hosting on a VPS

The app and the arena worker run together on one Ubuntu server (2 GB RAM or more), behind Caddy
for HTTPS. Point a domain's A record at the server, check that `ssh root@<server ip>` works, then,
after `scripts/devnet-setup.sh`:

```bash
deploy/deploy.sh root@<server ip> <domain> [branch]
```

It installs Node 22, Caddy and a firewall (SSH, 80 and 443 only), clones the branch (default
`main`) to `/opt/flume`, copies `apps/web/.env.local`, `.keys/arena.env` and the arena's two
wallets (never the admin key), builds, and runs both as systemd services
([deploy/](deploy/)). Re-run it to update. One server keeps the in-memory rate limits correct;
behind several instances they would need a shared store. The RPC URL in `.env.local` reaches the
browser, so restrict its API key to your domain at the RPC provider.

Mainnet is the same program with real SOL and USDC; create its markets with `scripts/admin.ts`
(usage at the top of the file). The rent is refundable with `solana program close` once the
program is retired.

## Known limits

- **LP Shield timing.** The shield is shared by each LP's share of the pool at resolution. An LP who
  deposits just before resolution receives a share of fees earned before they joined. Fixing this
  needs deposits routed through the router so it can checkpoint them; PREDICT's `LpPosition` records
  no deposit time. Resolution snapshots PREDICT's total LP shares, so LPs withdrawing afterwards
  cannot inflate a later claim, and the claims together never exceed the pool. An LP who claims
  before a late bypass fee is synced does not get a share of that fee. Thirty days after resolution
  the admin can `close_out_market` (`node scripts/admin.ts close-out`), which sweeps what is left
  (unclaimed shield, unspent surplus, treasury); without it the surplus of a resolved market would
  be stuck.
- **Surcharge on the price before the trade.** The Public Channel surcharge is set by where the
  price is when an order arrives and how fast it just moved, not by where the order takes it. A
  bot can avoid it by calling PREDICT directly anyway; the LP Shield still books its 1%.
- **Wallet rebind** (`request_rebind`, `finalize_rebind`) exists on chain with a 24-hour timelock
  and its own attestation prefix (`FLUME_REBIND`), but no web route issues rebind attestations yet.
- **Bypass capture, measured against PREDICT's own program** (`scripts/e2e-lifecycle.ts` on a
  validator with PREDICT cloned from devnet). A direct PREDICT swap must name an account owned by
  the market authority to receive the 1% creator fee: leaving it out fails with PREDICT's
  `Unauthorized (6008)`. PREDICT checks only the owner, though, so a bot can name a second token
  account the authority PDA owns instead of the vault. It saves the bot nothing, but the fee would
  miss the LP Shield, so `sweep_stray_fees` (permissionless; `node scripts/admin.ts sweep`) moves
  any such balance into the vault, where it is booked 80/20 like every other bypass fee.
- **Rate limits** on the API routes are kept in memory per server instance. Pass registration on
  mainnet still needs one World ID proof per pass, which is what bounds the relayer's spend.
- **No indexer.** `/stats` reads every figure straight from chain accounts.

## Credits

RPC and WebSocket access by [OrbitFlare](https://orbitflare.com). Proof of personhood by
[World ID](https://world.org/world-id). Markets by [PREDICT pm-AMM](https://predict-pm-amm.dev).

## License

[MIT](LICENSE)
