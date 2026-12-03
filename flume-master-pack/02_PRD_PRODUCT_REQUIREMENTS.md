# 02. Product Requirements Document (PRD) — Flume

**Document Version:** 1.0 (Hackathon Production Release)
**Target Launch:** Devnet Dec 4–5, 2026 | Mainnet Dec 6, 2026 | Final Submission Dec 8, 2026

---

## 1. Problem Statement & Opportunity

Prediction market AMMs on Solana face a two-sided market failure:
- **Liquidity Providers bleed money:** Even on Paradigm's optimal Gaussian pm-AMM (PREDICT), arbitrage bots extract LVR every time external news shifts probabilities faster than pool prices adjust. Worse, PREDICT allocates 0% of its 2% swap fee to LPs.
- **Retail Humans overpay:** Everyday users trading $10–$200 on Solflare or Phantom are not latency-arbitrageurs, yet they pay the exact same 2% fee as predatory HFT bots.

**Product Vision:** Make Flume the default retail trading terminal and LP protection layer for Solana prediction markets—where verified humans trade at **0% effective entry fee** and LPs earn an automated **LVR Shield** funded directly by bot volume.

---

## 2. Target User Personas

| Persona | Profile | Primary Pain Point | Core Value from Flume |
|---|---|---|---|
| **P1: Retail Human Trader** | Crypto-native Solflare/Phantom user trading $5–$200 on market catalysts. | Paying 2% flat swap fees + hidden slippage to cover MEV losses they didn't cause. | Verify once with World ID (Device or Orb) -> **0% effective entry fee**, gasless registration, 1-click trading. |
| **P2: Prediction Market LP** | DeFi yield seeker seeding $50–$10,000 USDC into pm-AMM pools. | Losing ~50% expected wealth to LVR while receiving 0% of PREDICT's 2% swap fee. | Earns **80% of all bot creator fees** (even bypassed bots!) + **85% of public channel surcharges** via post-resolution `claim_lp_shield`. |
| **P3: Unverified Trader / Whale / Arb Bot** | High-volume trader, aggregator, or HFT bot without World ID or trading >$250/tx. | Needs permissionless liquidity access without friction. | Still retains 100% permissionless access via Public Channel (2%–3% depending on volatility & LP skew). |
| **P4: Hackathon Judge** | Technical & product evaluators from Phoenix, Solflare, World, and PREDICT Spark (evaluating in 2–4 minutes). | Skeptical of vaporware, unverified math, or apps locked behind Orb hardware they don't own. | Instant **Live HFT Attack Arena (Devnet)** proving LVR protection in 30 seconds + **Judge Sandbox Mode** + real Mainnet Solscan metrics. |

---

## 3. Functional Requirements (FR)

### 3.1 Identity & Onboarding
- **FR-01 (Wallet Connection):** Support Solflare (primary spotlight) and Phantom via Solana Wallet Adapter across both Mainnet and Devnet clusters.
- **FR-02 (Auto-Detection on Reconnect):** Upon wallet connection, query `FlumeRouter` via RPC `memcmp` at byte offset 40 (`bound_wallet`). If a `FlumePass` PDA exists, immediately activate `FLUME VERIFIED (0% FEE)` badge without requiring a re-scan.
- **FR-03 (World ID Verification):** Integrate `@worldcoin/idkit` supporting both `VerificationLevel.Device` (no Orb required) and `VerificationLevel.Orb`, binding `signal = wallet.publicKey.toBase58()`.
- **FR-04 (Gasless First-Time Registration):** Backend relayer verifies the World ID proof, signs a 60-second Ed25519 attestation, builds `register_flume_pass` with relayer as `fee_payer` (covering ~0.0016 SOL PDA rent + tx fee), partially signs, and returns to client for user signature.
- **FR-05 (Judge Sandbox Mode — Devnet Only):** On the Devnet HFT Arena tab, provide a clearly labeled `"Simulate Verified Human (Devnet Sandbox)"` button that issues a Devnet verifier attestation so judges without World App can test 0% fee swaps and on-chain `NullifierCooldownActive` rejections live.
- **FR-06 (Wallet Rebind):** Support on-chain `rebind_wallet` with a mandatory 24-hour timelock so users who rotate wallets are not permanently locked out of their `nullifier_hash`.

### 3.2 Dual-Channel Trading Terminal (Mainnet & Devnet)
- **FR-07 (Market Discovery):** Display active Flume-protected PREDICT pm-AMM markets (filtered by `FlumeConfig` registry & PREDICT `dataSize = 443`), showing live rescaled YES/NO prices, time remaining, total liquidity, LP Shield accumulated, and Human vs. Bot volume ratio.
- **FR-08 (Real-Time Exact Quoting):** Rescale PREDICT reserves using `L_eff(now) / L_eff(lastAccrualTs)` before quoting output and computing `minOutput` (default 1% slippage) to prevent `SlippageExceeded (6007)`.
- **FR-09 (Automatic Lane Routing & Smart Guardrails):**
  - Verified Human + `amount <= $250` + cooldown clear -> route to `swap_verified` (show `0.00%` effective fee if surplus available, else `1.00%` self-funded fallback).
  - Verified Human + `amount > $250` -> display non-blocking alert offering either *"Split into $250 Flume order"* or *"Route full size via Public Channel"*.
  - Verified Human during 20s cooldown -> display live circular countdown ring; allow immediate trade via Public Channel if urgent, or wait for 0% Flume.
  - Unverified User -> route to `swap_public` displaying exact live asymmetric surcharge (2.00%–3.00%) alongside a 1-click CTA *"Verify Human to save $X.XX"*.
- **FR-10 (Idempotent ATA & Heavy CU Packaging):** Every swap transaction MUST prepend `ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })`, priority fees, and idempotent ATA creation for `usdcAta`, `yesAta`, and `noAta`, compiled as a Versioned Transaction (`v0`) with an Address Lookup Table (ALT).
- **FR-11 (Post-Resolution Claiming):** Provide 1-click `claimWinnings` for traders (0% fee) and a unified LP Claim flow (`claimLpResiduals` -> `claimWinnings` -> `claim_lp_shield`).

### 3.3 Live Adversarial HFT Attack Arena (Devnet)
- **FR-12 (One-Click Live Attack):** Provide a `"Launch Live HFT Attack (30s)"` button (rate-limited 1 run / 60s / IP) that triggers a real Node.js arbitrage bot against two identical PREDICT pm-AMM pools on Solana Devnet:
  1. **Control Pool (Unprotected PREDICT pm-AMM)**
  2. **Protected Pool (FlumeRouter-Wrapped PREDICT pm-AMM)**
- **FR-13 (Three Real Attack Scenarios):** During the 30-second run, the worker executes real on-chain transactions demonstrating:
  1. *Latency Snipe on Control Pool* -> Bot profits, Control LP PnL drops red.
  2. *Direct Bypass / Public Channel Snipe on Flume Pool* -> Bot pays 2–3%, `sync_external_fees` captures 100% of bypass fee, Flume LP Shield grows green.
  3. *Multi-Wallet Sybil Attack on Flume* -> Bot attempts second trade within 20s using a fresh keypair -> Contract rejects with `NullifierCooldownActive` / `WalletMismatch`.
- **FR-14 (Live Telemetry Stream):** Stream real-time events via Server-Sent Events (SSE) displaying dual LP PnL curves and clickable Solscan Devnet transaction links for every single attack, block, and rebate.

### 3.4 Transparency & Judge Stats Dashboard (`/stats`)
- **FR-15 (On-Chain Proof Page):** Public dashboard pulling reconciled metrics directly from `FlumeTelemetry` PDAs and OrbitFlare RPC: unique verified humans, total human volume, total bot/bypass volume, total USDC fees saved by humans, total LP Shield USDC accumulated, and live Solscan links for all Mainnet pools and Program IDs.

---

## 4. Non-Functional Requirements (NFR)

| Category | Requirement |
|---|---|
| **Performance / Latency** | RPC reads via OrbitFlare < 150ms p95; quote updates < 100ms client-side; HFT Arena SSE event latency < 800ms from slot confirmation. |
| **Reliability & RPC Hygiene** | Batch all multi-market reads (`getMultipleAccountsInfo`); poll >= 15s when idle; pause polling when browser tab is hidden; zero 429 rate-limit failures. |
| **Graceful Solvency Degradation** | `swap_verified` MUST NEVER revert if `human_rebate_surplus == 0`; smoothly degrade from 0% fee to 1% self-funded fee. |
| **Visual Aesthetic** | Clean, minimalist, sharp, high-contrast **dark-mode institutional terminal** (inspired by Phoenix / Hyperliquid). Zero generic AI gradients, zero cluttered badges, monospace numerals (`tabular-nums`) for all prices, bps, and telemetry. |
| **Mobile Responsiveness** | Trading terminal and `/stats` fully usable on mobile viewports (Solflare mobile in-app browser compatible); HFT Arena gracefully stacks split-screen panels vertically on mobile. |

---

## 5. Out-of-Scope (Explicitly Deferred to V2)

- Full on-chain Groth16 verification via `alt_bn128` (V1 uses bind-once Ed25519 attestation; `FlumePass` schema is V2-compatible).
- Multi-outcome categorical group markets (V1 focuses exclusively on crisp Binary YES/NO markets).
- Permissionless user-created markets via UI (V1 deploys 3–5 curated high-interest markets via admin script so liquidity is concentrated and resolution is guaranteed).
- Automated Pyth on-chain resolution (P1 bonus only if P0 finishes by Sunday Dec 6 evening; P0 uses `resolve_market_admin`).
