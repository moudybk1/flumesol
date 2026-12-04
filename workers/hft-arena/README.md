# HFT arena worker

Runs the arena's 30-second attack run on devnet with real transactions, on the
same beats as the model in `apps/web/lib/sim/arena.ts`. One bot wallet trades
against a plain PREDICT market (the control) and a market behind the Flume
router. A second wallet plays the verified human. A throwaway wallet plays the
Sybil. Each tick has the model's shape, plus `txSignature` and `solscanUrl`
when a transaction landed.

It uses the web app's installed packages and code, so run `npm install` in
`apps/web` and `anchor build` (for `target/idl/flume_router.json`) first.

## Env

| Variable | Required | What it is |
| --- | --- | --- |
| `RPC_URL` | yes | Devnet RPC endpoint. |
| `ARENA_INTERNAL_API_SECRET` | yes | Shared with the web app. Every request must carry it as `x-arena-secret`. |
| `ARENA_BOT_KEYPAIR` | yes | Path to the bot's keypair JSON. Needs devnet SOL and USDC (~400 USDC a run at most; no single order is over 60). |
| `ARENA_HUMAN_KEYPAIR` | yes | Path to the human's keypair JSON. Needs SOL and 80 USDC a run. |
| `DEVNET_SANDBOX_VERIFIER_SECRET_KEY` | yes | Same key as the web app's. It signs the human's pass registration on the first run. The Flume market must be created with its public half as `--verifier`. |
| `DEVNET_CONTROL_MARKET_ID` | yes | u64 id of the plain PREDICT market. |
| `DEVNET_PROTECTED_MARKET_ID` | yes | u64 id of the Flume market. |
| `ARENA_SYBIL_KEYPAIR` | no | Path to a keypair for the Sybil wallet. Without it, the worker generates one per run. It never needs funds. |
| `FLUME_PROGRAM_ID` | no | Router program id. Defaults to the address in `target/idl/flume_router.json`. |
| `PORT` | no | Defaults to 8787. |
| `HOST` | no | Defaults to `127.0.0.1`. Set `0.0.0.0` only if the web app runs on another machine. |

If anything is missing or malformed, the worker exits at start and lists what to fix.

## Set up the two markets

`scripts/admin.ts` reads `RPC_URL` and `ADMIN_KEYPAIR`. The admin of the Flume
market must be the router's upgrade authority. USDC is PREDICT's devnet mint
`3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`. Set the end time months out,
because a pm-AMM pool's liquidity decays as the market nears its end.

```sh
export RPC_URL=https://api.devnet.solana.com ADMIN_KEYPAIR=~/.config/solana/id.json
MINT=3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ
END=$(( $(date +%s) + 180*86400 ))

# Control: plain PREDICT, the admin is its authority.
node scripts/admin.ts create-control --market-id 9001 --end-ts $END --name "Arena control" --mint $MINT
# Protected: the same market behind the router.
node scripts/admin.ts create-market --market-id 9002 --end-ts $END --name "Arena Flume" --mint $MINT \
  --verifier <public key of DEVNET_SANDBOX_VERIFIER_SECRET_KEY>

# Same liquidity in both. Use --keypair <path> to deposit from another LP wallet.
node scripts/admin.ts deposit --market-id 9001 --amount 250
node scripts/admin.ts deposit --market-id 9002 --amount 250
# Optional: seed the human rebate surplus so the human's boost shows from the first run.
node scripts/admin.ts fund-surplus --market-id 9002 --amount 5
```

Fund the bot and the human with devnet SOL (`solana airdrop`) and send them
devnet USDC of that mint (`spl-token transfer --fund-recipient`).

## Run

```sh
RPC_URL=... ARENA_INTERNAL_API_SECRET=... ARENA_BOT_KEYPAIR=./bot.json ARENA_HUMAN_KEYPAIR=./human.json \
DEVNET_SANDBOX_VERIFIER_SECRET_KEY=... DEVNET_CONTROL_MARKET_ID=9001 DEVNET_PROTECTED_MARKET_ID=9002 \
node workers/hft-arena/worker.ts
```

Point the web app at it with `ARENA_WORKER_URL=http://localhost:8787` and the
same `ARENA_INTERNAL_API_SECRET`.

## Behavior

- One run at a time. A second `start` during a run gets `429 ARENA_BUSY`.
- A stream that connects late replays the run from its first tick. Runs are
  dropped 5 minutes after they finish. Open streams get a comment line every
  15 seconds.
- Every order is simulated before it is sent, except the first Sybil attempt.
  That one is sent anyway with `skipPreflight`, so it fails on chain with a
  signature. The second Sybil attempt (the fresh wallet) is only simulated, so
  its tick has the error but no signature. The bot pays its fee and token-account
  rent so the simulation reaches the router.
- If a step fails (RPC down, a wallet out of funds, an unexpected program error),
  the run ends with a `RUN_COMPLETE` tick that names the error.
- The verified channel caps a human at 1,000 USDC an hour. That allows about 25
  runs an hour; past that, the human's order fails with `HourlyCapExceeded`.
