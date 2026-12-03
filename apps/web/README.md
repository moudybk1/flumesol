# Flume web

The Flume site and app: a landing page, the two-channel trade terminal, the HFT
attack arena, LP Shield deposits and claims, the on-chain stats page, and the
API routes behind them. Next.js 16 (App Router), React 19, Tailwind 4.

Spec: `../../flume-master-pack`. Brand: `../../Flume-Brand-Kit`.

## Run it

```bash
npm install
npm run dev
```

Open http://localhost:3000. With no configuration the app runs a **simulation**:
three markets on a local model of the router, and a test wallet with 1,000
USDC. Every screen says so, nothing is sent to a chain, and it resets on
reload. You can trade both channels, issue a test pass, hit the limits,
deposit liquidity, resolve a market and claim.

```bash
npm test          # pricing, fee rules, router model, attestation and layout checks
npm run typecheck
npm run lint
npm run build
```

## Go live

Copy `.env.example` to `.env.local`, fill it in and restart. `/stats#setup`
lists every variable and whether the running app can see it.

A cluster leaves simulation when its RPC endpoint **and** its router program id
are both set. In order:

1. **RPC.** `NEXT_PUBLIC_ORBITFLARE_*_RPC`. The browser calls it directly, so
   restrict the key to your origin in the provider's dashboard.
2. **Router program.** Deploy `flume_router` and set
   `NEXT_PUBLIC_FLUME_*_PROGRAM_ID`. The app finds markets by listing the
   program's `FlumeConfig` accounts; there is no market list to maintain.
3. **Verifier keys.** `VERIFIER_ED25519_SECRET_KEY` for mainnet and a
   *different* `DEVNET_SANDBOX_VERIFIER_SECRET_KEY` for devnet. Create each
   market with the matching public key as `verifier_pubkey`.
4. **World ID.** `NEXT_PUBLIC_WLD_APP_ID`, `WLD_RP_ID`, `WLD_RP_SIGNING_KEY`.
   The app uses IDKit 4, which needs a server-signed request
   (`/api/world/rp-context`) on top of the app id in the master pack.
5. **Optional.** A lookup table per cluster, relayer keys (fund the mainnet
   one with about 0.15 SOL), and the arena worker.

### What the deployed program must match

The master pack fixes the router's instruction arguments, account layouts,
seeds and error codes, and this client follows them. It does not fix the
**account order** of `swap_verified`, `swap_public` and `claim_lp_shield`. The
order this client sends is in `lib/flume/program.ts`. Declare the program's
`#[derive(Accounts)]` structs in that order, or edit those three lists to match
its IDL. Every transaction is simulated before the wallet opens, so a mismatch
shows up as a named error and not as a lost fee.

### Arena worker

`/api/bot-arena/start` and `/api/bot-arena/stream` proxy to
`ARENA_WORKER_URL`, adding the rate limit and the `x-arena-secret` header. The
worker serves the same two paths:

- `POST /api/bot-arena/start` returns `{ "runId": "<uuid>" }`.
- `GET /api/bot-arena/stream?runId=<uuid>` is a Server-Sent Events stream. Each
  event is one tick, sent as `event: tick` (or a plain message) with the
  `ArenaTick` JSON from `lib/sim/arena.ts` as its data. The run ends with a
  tick whose `action` is `RUN_COMPLETE`.

## Layout

- `app/page.tsx` is the landing page. `app/(app)/*` are the four app screens.
- `app/api/*` are the routes in master pack 06, plus `/api/world/rp-context`
  and `/api/setup`.
- `lib/pmamm.ts` prices PREDICT swaps; `lib/flume/fees.ts` holds the router's
  fee rules. The preview, the quote API and the simulation all price through
  these two files.
- `lib/flume/*` is the on-chain client: addresses, account decoders,
  instruction builders, transaction assembly and error names.
- `lib/sim/*` is the local router model, the simulation store and the arena
  model.
- `lib/server/*` runs only on the server: RPC reads, keys, rate limiting.

## Not in this folder

The `flume_router` Anchor program, the arena worker that sends the devnet
attack transactions, and the Postgres indexer. Until the program is deployed
the live paths (transactions, relayer, World ID registration) cannot be
exercised end to end; the simulation and the checks in `npm test` cover the
pricing and the rules.
