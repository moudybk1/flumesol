-- Flume PostgreSQL / Supabase Migration Schema
-- Run inside Supabase SQL Editor

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Registered Flume & Control Pools (Mainnet & Devnet)
CREATE TABLE IF NOT EXISTS markets (
  market_pda TEXT PRIMARY KEY,
  cluster TEXT NOT NULL CHECK (cluster IN ('mainnet-beta', 'devnet')),
  market_id BIGINT NOT NULL,
  flume_config_pda TEXT,
  authority_signer_pda TEXT,
  telemetry_pda TEXT,
  name TEXT NOT NULL,
  yes_mint TEXT NOT NULL,
  no_mint TEXT NOT NULL,
  market_vault TEXT NOT NULL,
  creator_usdc_ata TEXT,
  initial_price_bps INT NOT NULL,
  end_ts TIMESTAMPTZ NOT NULL,
  is_control_pool BOOLEAN NOT NULL DEFAULT FALSE,
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  winning_side SMALLINT NOT NULL DEFAULT 0, -- 0=unresolved, 1=YES, 2=NO
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_markets_cluster_resolved ON markets(cluster, resolved);

-- 2. Append-Only Indexed Swaps (Flume, Public Channel, and Direct Bypass Bots)
CREATE TABLE IF NOT EXISTS trades (
  tx_signature TEXT PRIMARY KEY,
  cluster TEXT NOT NULL CHECK (cluster IN ('mainnet-beta', 'devnet')),
  market_pda TEXT NOT NULL REFERENCES markets(market_pda) ON DELETE CASCADE,
  channel_type TEXT NOT NULL CHECK (channel_type IN ('HUMAN', 'PUBLIC', 'BYPASS_BOT')),
  trader_wallet TEXT NOT NULL,
  direction TEXT NOT NULL,
  amount_usdc_micro BIGINT NOT NULL,
  output_micro BIGINT NOT NULL DEFAULT 0,
  rebate_paid_micro BIGINT NOT NULL DEFAULT 0,
  surcharge_paid_micro BIGINT NOT NULL DEFAULT 0,
  lp_shield_added_micro BIGINT NOT NULL DEFAULT 0,
  yes_price_after_bps INT,
  slot BIGINT NOT NULL,
  block_time TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trades_market_time ON trades(market_pda, block_time DESC);
CREATE INDEX IF NOT EXISTS idx_trades_cluster_channel ON trades(cluster, channel_type);

-- 3. LP PnL Time-Series Snapshots (Powers Dual LP PnL Charts)
CREATE TABLE IF NOT EXISTS lp_pnl_snapshots (
  id BIGSERIAL PRIMARY KEY,
  cluster TEXT NOT NULL CHECK (cluster IN ('mainnet-beta', 'devnet')),
  market_pda TEXT NOT NULL REFERENCES markets(market_pda) ON DELETE CASCADE,
  yes_price_bps INT NOT NULL,
  l_eff NUMERIC(20, 6) NOT NULL,
  unprotected_lp_value_usdc NUMERIC(18, 6) NOT NULL,
  lp_shield_usdc NUMERIC(18, 6) NOT NULL DEFAULT 0,
  net_protected_lp_value_usdc NUMERIC(18, 6) NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lp_snapshots_market_time ON lp_pnl_snapshots(market_pda, captured_at ASC);

-- 4. Mirror Cache of On-Chain FlumePass PDAs (For Fast /stats Aggregation)
CREATE TABLE IF NOT EXISTS flume_passes_cache (
  nullifier_hash TEXT PRIMARY KEY,
  cluster TEXT NOT NULL CHECK (cluster IN ('mainnet-beta', 'devnet')),
  flume_pass_pda TEXT NOT NULL UNIQUE,
  bound_wallet TEXT NOT NULL,
  verification_level TEXT NOT NULL DEFAULT 'device', -- 'device' | 'orb' | 'sandbox'
  total_trades INT NOT NULL DEFAULT 0,
  total_fees_saved_micro BIGINT NOT NULL DEFAULT 0,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_flume_passes_wallet ON flume_passes_cache(cluster, bound_wallet);

-- 5. Live HFT Attack Arena Runs (Devnet Proof & 24h Benchmark History)
CREATE TABLE IF NOT EXISTS bot_arena_runs (
  run_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  control_pool_pda TEXT NOT NULL,
  protected_pool_pda TEXT NOT NULL,
  triggered_by_ip_hash TEXT,
  status TEXT NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
  control_lp_delta_usdc NUMERIC(18, 6) DEFAULT 0,
  protected_lp_delta_usdc NUMERIC(18, 6) DEFAULT 0,
  bypass_fees_captured_usdc NUMERIC(18, 6) DEFAULT 0,
  sybil_blocks_count INT DEFAULT 0,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS bot_arena_events (
  id BIGSERIAL PRIMARY KEY,
  run_id UUID NOT NULL REFERENCES bot_arena_runs(run_id) ON DELETE CASCADE,
  step_index INT NOT NULL,
  action TEXT NOT NULL, -- 'CONTROL_SNIPED' | 'BYPASS_BOT_CAPTURED' | 'PUBLIC_TAXED' | 'SYBIL_BLOCKED' | 'HUMAN_ZERO_FEE'
  pool_label TEXT NOT NULL CHECK (pool_label IN ('CONTROL', 'PROTECTED')),
  tx_signature TEXT,
  error_code INT,
  error_name TEXT,
  control_lp_pnl_usdc NUMERIC(18, 6) NOT NULL,
  protected_lp_pnl_usdc NUMERIC(18, 6) NOT NULL,
  lp_shield_usdc NUMERIC(18, 6) NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_arena_events_run ON bot_arena_events(run_id, step_index ASC);

-- 6. Lightweight Sliding-Window Rate Limiter (No Redis Needed)
CREATE TABLE IF NOT EXISTS rate_limits (
  rate_key TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  hit_count INT NOT NULL DEFAULT 1
);

-- Enable Row Level Security (Public Read-Only; Writes via Service Role Key Only)
ALTER TABLE markets ENABLE ROW LEVEL SECURITY;
ALTER TABLE trades ENABLE ROW LEVEL SECURITY;
ALTER TABLE lp_pnl_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE flume_passes_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_arena_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_arena_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public read markets" ON markets FOR SELECT USING (true);
CREATE POLICY "Public read trades" ON trades FOR SELECT USING (true);
CREATE POLICY "Public read snapshots" ON lp_pnl_snapshots FOR SELECT USING (true);
CREATE POLICY "Public read arena runs" ON bot_arena_runs FOR SELECT USING (true);
CREATE POLICY "Public read arena events" ON bot_arena_events FOR SELECT USING (true);
