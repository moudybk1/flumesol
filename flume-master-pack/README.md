# Flume — Flow-Segmented Liquidity Routing for Solana pm-AMM & Perps

> **Master Engineering, Product, Security, Infrastructure & GTM Specification Pack**
> **Target Event:** Solana Perps and Prediction Markets Hackathon (Deadline: Dec 8, 2026 4:00 PM ET / Dec 9, 2026 4:00 AM WIB)
> **Core Base Layer:** PREDICT pm-AMM (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`)
> **Key Partners / Stack:** World ID (ZK Proof-of-Human), OrbitFlare (Ultra-Low Latency RPC/WS), Solflare Wallet, Solana Anchor (Rust), Next.js (TypeScript)

---

## 1. Executive Summary

Automated Market Makers for prediction markets (even Paradigm's optimal Gaussian **pm-AMM**) suffer from a structural economic flaw: **toxic flow (adverse selection / Loss-Versus-Rebalancing, LVR)**. High-frequency arbitrage bots monitor external price feeds in milliseconds and snipe stale pool prices, systematically extracting value from Liquidity Providers (LPs). Because permissionless protocols cannot distinguish a millisecond latency-arbitrage bot from an ordinary retail human, they charge high flat swap fees (e.g., 2.00% on PREDICT pm-AMM) to everyone—forcing retail humans to subsidize bot extraction while LPs still receive 0% of swap fees on PREDICT today.

**Flume** transforms **World ID** from a cosmetic login button into a **DeFi market microstructure primitive**. By deploying a Dual-PDA Anchor router (`FlumeRouter`) as the `market.authority` of PREDICT pm-AMM markets, Flume enforces **Single-Pool, Dual-Channel Flow Segmentation** without fragmenting liquidity:

1. **Unbypassable Bot Tax & LP LVR Shield:** Every swap on PREDICT pm-AMM incurs a protocol-level 2% fee on the USDC leg (1% to PREDICT DAO, 1% to `market.authority`). Even if an HFT bot bypasses our UI and calls PREDICT directly, 1% of its volume automatically lands in Flume's `creator_usdc` vault. Our `sync_external_fees()` accounting captures 100% of silent bypass fees and routes **80% directly to LPs (`lp_shield_pool`)** and **20% to subsidize humans (`human_rebate_surplus`)**.
2. **0% Effective Fee for Verified Humans:** Users verify once per wallet via **World ID (Device or Orb)** using a gasless relayer (`register_flume_pass`). On subsequent trades, `swap_verified` enforces cryptographic rate-limits bound to the human's `nullifier_hash` ($250/trade cap, 20s cooldown, $1,000/hr cap), executes a Raw CPI swap on PREDICT pm-AMM, and atomically refunds the 1% creator fee (net cost $0) plus up to a 1% entry-leg boost (capped per human per 24h) from bot surplus—yielding **0% effective entry fee** while mathematically blocking wash-trading and Sybil multi-wallet attacks.
3. **Asymmetric Slot-Velocity Surcharge (Public Channel):** Unverified traders, whales, and bots routing through `swap_public` pay an on-chain slot-velocity + asymmetric skew surcharge (up to 3.0% total when worsening LP inventory skew during volatility spikes, or baseline when rebalancing LP inventory).
4. **Live HFT Attack Arena (Devnet Proof Engine):** Alongside live Mainnet trading, Flume ships a live adversarial HFT arbitrage bot powered by **OrbitFlare WebSockets** on Solana Devnet (using the identical PREDICT Program ID and free faucet), allowing judges and users to trigger a live 30-second latency attack and watch an unprotected pm-AMM LP bleed red while a Flume-protected LP stays green.

---

## 2. Judge & Bounty Alignment Matrix

| Stakeholder | Prize / Role | Why Flume Wins Their Vote |
|---|---|---|
| **World** | Main Track Judge ($50K) | First non-cosmetic DeFi microstructure use of World ID: `nullifier_hash` changes swap fee mathematics and blocks multi-wallet HFT Sybil attacks on-chain. Supports both Orb & Device Verification. |
| **Phoenix** | Main Track Judge ($50K) | Directly tackles their core obsession: *toxic flow, adverse selection, LVR reduction, correlated retail flow (asymmetric skew surcharge)*, and zero-fragmentation single-pool routing. |
| **Solflare** | Main Track Judge ($50K) | Delivers an instant retail consumer benefit (*"0% Fee Verified Human Trading"*), gasless onboarding via relayer, auto-reconnect via on-chain `memcmp` lookup, and 1-click wallet UX. |
| **PREDICT / Spark** | Bounty ($1K + up to $25K Backable) | Built natively on `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` without forking. Solves PREDICT's biggest LP pain point (LPs currently get 0% of the 2% swap fee) while driving real Mainnet volume. |
| **OrbitFlare** | Infrastructure Partner | Core dependency for both sub-second transaction landing on Mainnet and real-time raw/WebSocket price streaming for the Live Adversarial HFT Bot Arena on Devnet. |

---

## 3. Package Contents

| File | Description |
|---|---|
| `01_TECHNICAL_BLUEPRINT.md` | Full system architecture, Dual-PDA design, PREDICT pm-AMM internals, economic equations, and V2 roadmap. |
| `02_PRD_PRODUCT_REQUIREMENTS.md` | Personas, functional/non-functional requirements (FR/NFR), UI layout specs, and acceptance criteria. |
| `03_MVP_SCOPE_AND_6DAY_SPRINT.md` | Strict P0/P1/P2 scope boundaries, Dec 3–8 daily execution plan, capital budget, and 90-second demo script. |
| `04_SMART_CONTRACT_SPEC.md` | Complete Anchor/Rust specification, PDA layouts, Raw CPI design, Ed25519 introspection, and error codes. |
| `05_SECURITY_AND_THREAT_MODEL.md` | 14 threat vectors, economic exploit proofs (wash-trading, rent-a-human, bypass), and pre-mainnet audit checklist. |
| `06_API_SPECIFICATION.md` | REST & SSE/WS API contracts, payloads, rate limiting, and Solana `v0` + ALT + `memcmp` client helpers. |
| `07_USER_FLOWS_AND_UX_SPEC.md` | 6 complete user journeys, edge-case handling, and institutional dark-mode design system tokens. |
| `08_DATABASE_AND_INDEXER_SCHEMA.md` | PostgreSQL/Supabase schema, OrbitFlare WebSocket indexer pipeline, and on-chain reconciliation logic. |
| `09_INFRASTRUCTURE_AND_DEVOPS.md` | Vercel, VPS/PM2, Supabase, OrbitFlare RPC setup, ALT scripts, relayer ops, and Mainnet rent recovery. |
| `10_GTM_AND_HACKATHON_STRATEGY.md` | 48-hour hackathon traction playbook, cold-start solution, Month 1–3 startup GTM, and submission pitch copy. |
| `11_DEVELOPER_RUNBOOK_AND_SCRIPTS.md` | Step-by-step setup commands, troubleshooting PREDICT gotchas (`3012`, `6007`, `1.4M CU`, CJS/ESM). |
| `starter_configs/` | Ready-to-use `schema.sql`, `.env.example`, `Cargo.release.toml`, `extract_predict_idl.cjs`, and `devnet_bootstrap.cjs`. |
