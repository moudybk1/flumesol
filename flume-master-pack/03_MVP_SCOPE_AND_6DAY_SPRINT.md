# 03. MVP Scope & 6-Day Execution Sprint Plan

**Current Clock:** Thursday, Dec 3, 2026 (00:15 WIB)
**Hard Submission Deadline:** Tuesday, Dec 8, 2026 4:00 PM ET = **Wednesday, Dec 9, 2026 4:00 AM WIB**
**Safe Internal Submission Target:** Tuesday, Dec 8, 2026 11:00 PM WIB (5-hour buffer for video upload & verification)
**Net Engineering Window:** 6 full days (~55–65 focused build hours)

---

## 1. Strict Priority Matrix (P0 / P1 / P2)

### P0 — Must Ship (Core Winning Product — Non-Negotiable)
1. **Anchor Program `flume_router` (Deployed to Devnet & Mainnet):**
   - `create_flume_market` (Dual-PDA: `FlumeConfig` + 0-byte `authority_signer`, CPI to PREDICT `initialize_market`, creates `creator_usdc` ATA).
   - `register_flume_pass` (Ed25519 introspection, gasless relayer fee payer, binds `nullifier_hash -> bound_wallet`).
   - `swap_verified` (`sync_external_fees`, cooldown/cap/hourly checks, Raw CPI to PREDICT `swap`, atomic 1% self-funded rebate + capped 1% entry boost).
   - `swap_public` (`sync_external_fees`, on-chain slot-velocity + asymmetric skew surcharge, Raw CPI to PREDICT `swap`).
   - `resolve_market_admin` (CPI to PREDICT `resolve_market` via `authority_signer`).
   - `claim_lp_shield` (post-resolution pro-rata payout of 80% bot fee pool using PREDICT `LpPosition.shares / Market.total_lp_shares` + `LpShieldClaimed` anti-double-claim PDA).
2. **Backend Relayer & APIs (Next.js App Router):**
   - `/api/world-verify` (World ID Cloud Verify API for Device & Orb + Ed25519 attestation signer).
   - `/api/relayer/register` (Partial-sign gasless `register_flume_pass` tx with rate limits).
   - `/api/sandbox-verify` (Devnet-only Judge Sandbox signer).
3. **Live Adversarial HFT Attack Arena (Devnet Worker + UI):**
   - Real Node.js CJS worker executing the 3 attack vectors (Control Snipe, Bypass Fee Capture, Sybil Rejection) on Solana Devnet with OrbitFlare RPC/WS.
   - Real-time split-screen LP PnL chart + clickable Solscan Devnet tx log.
4. **Mainnet Dual-Channel Trading Terminal (Next.js Dark-Mode UI):**
   - Solflare/Phantom adapter + auto-detect `FlumePass` via `memcmp` offset 40.
   - 2–3 curated, live, short-expiry Mainnet markets on PREDICT pm-AMM with real USDC liquidity.
   - Accurate `L_eff` reserve rescaling + Versioned Tx (`v0`) + ALT + `1.4M CU` + 3 idempotent ATAs.
5. **Proof & Submission Package:**
   - Public `/stats` page showing reconciled Mainnet & Devnet metrics.
   - 24-hour Devnet LVR benchmark data + 20–40 real Mainnet trades/humans.
   - Crisp 90-second demo video + GitHub README with dedicated `"Why PREDICT pm-AMM"` and OrbitFlare credit sections.

### P1 — High-Value Polish (Build ONLY if P0 is 100% Green by Sunday Night Dec 6)
- `rebind_wallet` instruction (24-hour timelock wallet rotation).
- `resolve_market_pyth` instruction (permissionless Pyth price feed settlement).
- Exportable "LVR Protection Audit Card" PNG generator for sharing on X.

### P2 — Cut Immediately (Do NOT Touch Before Dec 9)
- On-chain Groth16 `alt_bn128` verifier (document cleanly in V2 roadmap).
- Multi-outcome categorical group markets or Commitment Vault wrappers.
- User-facing permissionless market creation wizard.
- Mobile native app or Discord/Telegram bots.

---

## 2. Day-by-Day Engineering Schedule

### Day 1 — Thursday, Dec 3: Foundation & Smart Contract Core
- **Morning (Hours 1–3): Local Setup & External Access**
  - Claim OrbitFlare Developer Plan (free 7 days via Discord ticket) -> save HTTP + WS URLs (Devnet & Mainnet).
  - Create World ID App + `flume-trade` action (Device + Orb enabled) in World Developer Portal.
  - Generate dedicated `relayer_keypair.json` and `verifier_ed25519.json`.
  - Initialize monorepo (`programs/flume-router`, `apps/web`, `workers/hft-arena`).
  - Run `pnpm add @pm-amm/sdk @anchor-lang/core @solana/web3.js @solana/spl-token` and execute `starter_configs/extract_predict_idl.cjs` to capture exact 8-byte discriminators, swap account order, and `Market`/`LpPosition` byte offsets.
  - Download `https://predict-pm-amm.dev/helpers/pm-amm-helpers.ts` locally.
- **Afternoon/Evening (Hours 4–10): Anchor Program Implementation**
  - Implement all structs (`FlumeConfig`, `FlumePass`, `FlumeTelemetry`, `LpShieldClaimed`) and `utils/ed25519.rs`.
  - Implement `create_flume_market`, `register_flume_pass`, `swap_verified`, `swap_public`, `resolve_market_admin`, `claim_lp_shield`.
  - Compile with release optimization flags (`Cargo.release.toml`) and verify `.so` size (~180–220 KB).
- **Day 1 Exit Gate:** `anchor build` succeeds cleanly; local unit tests pass for Ed25519 introspection, cooldown/cap enforcement, `sync_external_fees`, and asymmetric skew math.

### Day 2 — Friday, Dec 4: Devnet Deployment & Real PREDICT CPI Proof
- **Morning (Hours 1–4): Devnet Deploy & Bootstrap**
  - Fund builder & relayer Devnet wallets via `starter_configs/devnet_bootstrap.cjs` (PREDICT faucet: 1,000 mUSDC + SOL).
  - Deploy `flume_router` to Solana Devnet.
  - Create Address Lookup Table (ALT) on Devnet containing PREDICT Program ID, Token Program, DAO USDC ATA, and market accounts.
  - Execute `create_flume_market` on Devnet -> verify `MarketAccount` created on `GV1FM...N16y` with `authority_signer` as authority and `creator_usdc` initialized.
  - Deposit 250 mUSDC liquidity into both Control Pool and Flume Pool.
- **Afternoon/Evening (Hours 5–10): End-to-End CPI Verification**
  - Run integration script verifying:
    1. `register_flume_pass` via relayer (user pays 0 SOL).
    2. `swap_verified` (CPI succeeds inside 1.4M CU, atomic rebate lands in user wallet).
    3. Immediate 2nd swap triggers `NullifierCooldownActive (6003)`.
    4. Direct swap to PREDICT (bypassing router) -> next call to `sync_external_fees` increments `bypass_bot_fees_captured` and splits 80/20.
    5. `resolve_market_admin` -> `claim_lp_shield` pays out exact pro-rata USDC and blocks double-claim.
- **Day 2 Exit Gate:** Real Devnet Solscan links proving all 5 lifecycle operations on `GV1FM...N16y`.

### Day 3 — Saturday, Dec 5: Relayer API, World ID & Live HFT Arena Worker
- **Morning (Hours 1–4): Next.js Backend & Database**
  - Apply `starter_configs/schema.sql` to Supabase Postgres.
  - Implement `/api/world-verify`, `/api/sandbox-verify`, `/api/relayer/register`, and `/api/markets/[pda]/quote`.
  - Test real World ID Device Verification on mobile against `/api/world-verify` -> `register_flume_pass` on Devnet.
- **Afternoon/Evening (Hours 5–10): Adversarial HFT Bot Arena Worker**
  - Build `workers/hft-arena` (Node CJS) connected to OrbitFlare Devnet WebSocket.
  - Implement the 30-second live attack sequence (Control Pool snipe, Flume direct bypass + public surcharge snipe, Sybil multi-wallet bypass attempt).
  - Expose `/api/bot-arena/start` and `/api/bot-arena/stream` (SSE) with IP rate limiting (1 run / 60s).
  - Build OrbitFlare WebSocket Indexer syncing `FlumeTelemetry` and swaps into Postgres.
- **Day 3 Exit Gate:** Triggering `/api/bot-arena/start` runs a full 30-second real on-chain Devnet attack and streams JSON telemetry with live Explorer signatures.

### Day 4 — Sunday, Dec 6: Institutional Dark-Mode UI & Mainnet Launch
- **Morning/Afternoon (Hours 1–7): Frontend Build**
  - Build clean dark-mode terminal: Header (OrbitFlare latency pill, cluster switch, Solflare connect, `FLUME VERIFIED` badge), **Tab 1: Dual-Channel Trade Terminal**, **Tab 2: Live HFT Attack Arena** (split-screen Recharts/Lightweight-Charts LP PnL curves + matrix event feed), **Tab 3: LP Shield & Claims**, and **`/stats`** proof page.
  - Verify `memcmp` offset-40 auto-detection on page reload.
- **Evening (Hours 8–10): Mainnet Deployment**
  - Deploy optimized `flume_router.so` to Solana Mainnet (~1.4–2.0 SOL refundable rent).
  - Create Mainnet ALT.
  - Launch **2–3 high-relevance short-expiry markets** (e.g., *"Will SOL close above $X on Dec 8 00:00 UTC?"*, *"Will BTC touch $Y before Dec 8?"*) seeded with $25–$50 USDC each + $15 USDC initial `human_rebate_surplus`.
  - Deploy frontend to Vercel and worker to VPS (PM2).
- **Day 4 Exit Gate:** Live production URL functioning end-to-end on both Mainnet (Trading) and Devnet (HFT Arena).

### Day 5 — Monday, Dec 7: 24-Hour LVR Torture Test & Real Mainnet Traction
- **Full Day Focus: Evidence & On-Chain Numbers (Crucial for PREDICT Bounty)**
  - Run automated 24-hour Devnet LVR benchmark (periodic HFT bot runs every 30 minutes) to generate indisputable empirical charts (*"X attacks mitigated, Y% LVR offset"*).
  - Activate 20–40 real users (Solana builder groups, Indonesian & global Web3 communities, World App users) to verify via World ID Device Verification (free) and place micro trades ($1–$5 USDC) on Mainnet pools.
  - Execute 1 full 24-hour market cycle on Mainnet (`create -> human trades + bot trades -> resolve -> claim_winnings + claim_lp_shield`) so judges see a completed lifecycle on Solscan.
  - Publish research-style X thread summarizing the 24-hour live LVR experiment with charts and live app link.

### Day 6 — Tuesday, Dec 8: Polish, 90-Second Demo Video & Final Submission
- **Morning/Afternoon:**
  - Fix any UX rough edges discovered during Monday's live user testing.
  - Finalize GitHub repository: clean code, MIT license, architecture diagram, explicit `"Why PREDICT pm-AMM"` mathematical write-up, OrbitFlare mention, and verified Solscan links.
- **Evening (Target 19:00–23:00 WIB):**
  - Record crisp **90-second demo video** (1080p, clear voiceover, zero filler).
  - Submit on `hackathons.solana.com/hackathons/perps-and-prediction-markets` targeting both **Main Track** and **Best Use of PREDICT pm-AMM Bounty** before **23:00 WIB** (5 hours ahead of the 04:00 WIB cutoff).

---

## 3. Capital & Cost Budget (Refundable vs. Spent)

| Item | Estimated Cost | Recoverable? | Notes |
|---|---|---|---|
| Mainnet Program Rent (`.so` ~180–220 KB) | 1.4 – 2.0 SOL | **Yes (100%)** | Run `solana program close` after judging ends Dec 15, 2026. |
| Mainnet Relayer Wallet Seed | 0.15 SOL | Mostly | Covers gasless `register_flume_pass` (~0.0016 SOL x ~80 users). |
| Mainnet Market Liquidity Seed (2–3 pools) | $50 – $90 USDC | Mostly | Recoverable post-resolution via `claimLpResiduals` + `claimWinnings` + `claim_lp_shield`. |
| Mainnet Initial `human_rebate_surplus` | $15 USDC | Partial | Guarantees 0% fee for early humans before bots enter. |
| OrbitFlare RPC / World ID / Vercel / Supabase | $0 | N/A | Hackathon Developer Plan (OrbitFlare) + free tiers. |

---

## 4. 90-Second Demo Video Script (Storyboard)

- **0:00–0:15 (The Hook & Problem):** *"Prediction market AMMs have a fatal leak: millisecond HFT bots snipe stale prices, draining LPs via LVR while forcing retail humans to pay 2% flat fees. On PREDICT pm-AMM today, LPs get 0% of that swap fee."*
- **0:15–0:45 (The Kill Shot — Live HFT Attack Arena on Devnet):** Click `"Launch Live HFT Attack"`. Show split-screen live chart: *"We're firing a real OrbitFlare-powered arb bot at two identical PREDICT pools on Devnet. Left: unprotected LP bleeds red. Right: Flume captures 100% of direct bypass fees into the LP Shield, taxes skew-worsening bots up to 3%, and rejects multi-wallet Sybil attacks on-chain with `NullifierCooldownActive`."* Click a live Solscan error log.
- **0:45–1:15 (Real Utility — Mainnet Live Trading):** Switch to Mainnet tab. Connect Solflare -> badge auto-turns green `FLUME VERIFIED: 0.00% FEE` via `memcmp` lookup. Execute a live USDC trade on PREDICT pm-AMM -> show atomic rebate returning to wallet on Solscan.
- **1:15–1:30 (Traction & Vision):** Show `/stats` dashboard with live Mainnet volume, verified humans, LP Shield earned, and closing statement: *"World ID isn't a login button—it's a DeFi market microstructure primitive. Today on PREDICT pm-AMM; tomorrow as a universal toxic-flow hook for Solana Perps LP vaults."*
