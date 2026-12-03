# 09. Infrastructure, Deployment & DevOps Blueprint — Flume

---

## 1. Production Topology

| Component | Host / Service | Cluster | Scaling / Ops Config |
|---|---|---|---|
| **Frontend + API Relayer** | **Vercel** (Next.js App Router) | Mainnet + Devnet | Edge CDN, Serverless Node runtime (for `tweetnacl` + `@solana/web3.js`). Never expose private keys in `NEXT_PUBLIC_*`. |
| **HFT Bot Arena + Indexer Worker** | **VPS (Ubuntu + PM2 / Docker)** | Devnet (Arena) + Mainnet (Indexer) | Persistent WebSocket process (`pm2 start ecosystem.config.cjs`), auto-restart on disconnect, NGINX reverse proxy with TLS for SSE stream (`proxy_buffering off;`). |
| **Database** | **Supabase (PostgreSQL)** | Shared | Free tier sufficient (<50 MB); RLS enabled (public read-only on `markets`, `trades`, `lp_pnl_snapshots`, `bot_arena_*`; service-role-only writes). |
| **Solana RPC & WebSockets** | **OrbitFlare Developer Plan** | Mainnet + Devnet | Free 7-day hackathon upgrade ($49/mo tier). Use dedicated HTTP + WS endpoints; zero public RPC fallback during demos to prevent `429` errors. |
| **Smart Contract** | **Solana Mainnet-Beta & Devnet** | Dual Cluster | Compiled with `opt-level = "z"`, `lto = "fat"` (~180–220 KB `.so`). |

---

## 2. OrbitFlare RPC Hygiene & Performance Rules

1. **Batch Multi-Account Reads:** Use `connection.getMultipleAccountsInfo(pdas)` to fetch all markets + `FlumeConfig` + `FlumeTelemetry` in a single RPC call rather than N sequential `fetchMarket()` requests.
2. **Visibility-Aware Polling:** In React hooks, poll market state every `>= 15s` when idle and pause polling completely when `document.visibilityState === "hidden"`.
3. **WebSocket Heartbeat:** In `workers/hft-arena`, wrap OrbitFlare WebSocket subscriptions with a 25-second ping/reconnect watchdog so the 24-hour LVR benchmark never drops silently overnight.
4. **Priority Fees:** Set `ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 })` on Mainnet swaps (adaptive via OrbitFlare recent prioritization fees) to ensure sub-second landing.

---

## 3. Address Lookup Table (ALT) Lifecycle

Because PREDICT swap CPIs + 3 idempotent ATAs + `FlumePass` + `FlumeConfig` + `FlumeTelemetry` approach 18–22 accounts (~700 bytes raw), **every cluster deployment requires 1 ALT** containing static shared addresses:
- `PREDICT_PROGRAM_ID` (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`)
- `FLUME_PROGRAM_ID`
- `USDC_MINT` (cluster-specific)
- `PREDICT_DAO_USDC_ATA` (derived for `4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph`)
- `TOKEN_PROGRAM_ID`, `ASSOCIATED_TOKEN_PROGRAM_ID`, `SYSTEM_PROGRAM_ID`
- Active `Market`, `yesMint`, `noMint`, `marketVault`, `FlumeConfig`, `authority_signer`, `creator_usdc`, and `FlumeTelemetry` PDAs.

**Important Solana Rule:** Wait at least **1 slot** after `extendLookupTable` before referencing the newly added addresses in a `VersionedTransaction`.

---

## 4. Relayer Wallet Operations & Alerts

- **Mainnet Relayer Funding:** Fund `RELAYER_PUBLIC_KEY` with **0.15 SOL** (covers ~85–90 gasless `register_flume_pass` creations at ~0.0016 SOL each).
- **Low-Balance Guard:** In `/api/relayer/register`, check relayer balance before signing. If balance `< 0.01 SOL`, return `503 RELAYER_PAUSED` cleanly so the UI automatically falls back to letting the user pay their own 0.0016 SOL rent instead of throwing an unhandled crash.
- **Devnet Bot Auto-Refill:** Before each HFT Arena run, check Devnet bot mUSDC balance. If `< 300 mUSDC`, automatically invoke `POST https://pm-amm-devnet.vercel.app/api/faucet` for the bot wallet.

---

## 5. VPS Deployment Config (`ecosystem.config.cjs` & NGINX SSE)

```javascript
// workers/hft-arena/ecosystem.config.cjs
module.exports = {
  apps: [
    {
      name: "flume-arena-worker",
      script: "arena-server.cjs",
      instances: 1,
      autorestart: true,
      max_memory_restart: "512M",
      env: { NODE_ENV: "production", PORT: 4001 }
    },
    {
      name: "flume-indexer",
      script: "indexer.cjs",
      instances: 1,
      autorestart: true,
      max_memory_restart: "512M",
      env: { NODE_ENV: "production" }
    }
  ]
};
```
**NGINX SSE Requirement:** Add `proxy_buffering off; proxy_cache off; chunked_transfer_encoding on;` on the `/api/bot-arena/stream` route so Server-Sent Events stream tick-by-tick without buffering until the 30-second run ends.

---

## 6. Post-Hackathon Mainnet Rent Recovery (After Dec 15, 2026)

Do NOT close the Mainnet program during judging (Dec 8 – Dec 15, 2026). Once winners are announced on Dec 15, if you wish to recover the ~1.4–2.0 SOL deployment rent before V2 upgrade:
```bash
# Ensure all markets are resolved and LPs/users have claimed first!
solana program close <FLUME_MAINNET_PROGRAM_ID> \
  --bypass-warning \
  --recipient <YOUR_WALLET_PUBKEY> \
  --url <ORBITFLARE_MAINNET_RPC>
```
