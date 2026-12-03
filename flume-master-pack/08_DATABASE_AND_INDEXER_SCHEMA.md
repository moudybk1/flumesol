# 08. Database Schema & OrbitFlare Indexer Pipeline — Flume

While all financial invariants, fee splits, rate limits, and `FlumeTelemetry` counters live **100% trustlessly on Solana**, PostgreSQL (Supabase) powers fast UI charting, historical LP PnL series, HFT Arena replay logs, and API rate limiting.

---

## 1. Entity-Relationship Overview

```text
markets (1) ────────< (N) trades
   │
   ├────────────────< (N) lp_pnl_snapshots
   │
   └────────────────< (N) bot_arena_runs (1) ──< (N) bot_arena_events

flume_passes_cache (indexed mirror of on-chain FlumePass PDAs)
rate_limits (IP throttling for relayer & HFT Arena)
```

---

## 2. Core Tables Summary (Full SQL in `starter_configs/schema.sql`)

1. **`markets`**: Mirrors PREDICT `MarketAccount` + `FlumeConfig` PDA addresses, cluster (`mainnet-beta` / `devnet`), `is_control_pool` flag (for Devnet Arena pairs), expiry timestamp, and resolution status.
2. **`trades`**: Append-only ledger of every swap captured via OrbitFlare WebSocket (`tx_signature` PK), tagged by `channel_type` (`HUMAN`, `PUBLIC`, `BYPASS_BOT`), `direction`, `amount_usdc_micro`, `rebate_paid_micro`, `surcharge_paid_micro`, and `slot`.
3. **`lp_pnl_snapshots`**: Time-series snapshots (every 30s during active Arena runs, every 5m on Mainnet) recording `yes_price_bps`, `l_eff`, `unprotected_lp_value_usdc`, `lp_shield_usdc`, and `net_protected_lp_value_usdc` to plot crisp historical charts.
4. **`flume_passes_cache`**: Fast lookup mirror of `nullifier_hash -> bound_wallet`, `total_trades`, and `total_fees_saved_micro` for the `/stats` page (frontend wallet verification still hits Solana directly via `memcmp` offset 40 as source of truth).
5. **`bot_arena_runs` & `bot_arena_events`**: Persists every 30-second Live HFT Attack Arena run and its individual attack/block/capture transactions so judges can inspect past runs and verify our 24-hour benchmark dataset.
6. **`rate_limits`**: Lightweight sliding-window counter table (`key`, `window_start`, `count`) guarding `/api/relayer/register` and `/api/bot-arena/start` without requiring a separate Redis instance.

---

## 3. OrbitFlare WebSocket Indexer Pipeline (`workers/hft-arena/indexer.cjs`)

### Event Flow
1. **Subscribe via OrbitFlare WebSocket:**
   - `connection.onLogs(FLUME_PROGRAM_ID, callback, "confirmed")` -> parses Anchor events (`HumanSwapEvent`, `PublicSwapEvent`, `BypassFeesSyncedEvent`, `HumanRegisteredEvent`, `LpShieldClaimedEvent`).
   - `connection.onLogs(PREDICT_PROGRAM_ID, callback, "confirmed")` -> filters transactions touching any registered Flume `market_pda` where `FLUME_PROGRAM_ID` is NOT in `accountKeys`. These are tagged immediately as **`BYPASS_BOT`** trades in real time!
2. **Idempotent Upsert:** All database writes use `ON CONFLICT (tx_signature) DO NOTHING` so worker restarts or duplicate WebSocket frames never double-count volume.
3. **On-Chain Reconciliation Cron (Every 5 Minutes):**
   - Fetches every `FlumeTelemetry` and `FlumeConfig` PDA directly via `getMultipleAccountsInfo` (single batched RPC call).
   - Verifies that `SUM(trades.human_volume_usdc)` matches `FlumeTelemetry.human_volume_usdc` and `FlumeConfig.tracked_vault_balance <= creator_usdc.amount`.
   - Exposes `reconciled_at` and `onchain_verified: true` on `/api/stats/onchain` so judges know the numbers cannot be faked in Postgres.
