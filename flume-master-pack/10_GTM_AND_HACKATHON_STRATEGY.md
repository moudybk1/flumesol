# 10. Go-To-Market (GTM) & Hackathon Winning Strategy — Flume

---

## 1. Phase 1: 48-Hour Hackathon GTM Playbook (Dec 7 – Dec 8, 2026)

Winning both the **$50K Main Track** (Phoenix, Solflare, World) and the **$1K PREDICT Bounty + $25K Backable Track** requires combining **unrivaled technical novelty** with **verifiable on-chain proof**.

### Tactic A: The "24-Hour Public LVR Torture Test" (Viral Technical Proof)
- On Sunday evening (Dec 6), launch two identical PREDICT pm-AMM markets on Devnet: **Control Pool** (unprotected) vs. **Flume Pool** (protected).
- Run the OrbitFlare-powered HFT Arbitrage Bot automatically every 30 minutes for 24 hours across all 3 attack vectors (Latency Snipe, Direct Bypass, Multi-Wallet Sybil).
- On Monday night (Dec 7), publish a concise, data-heavy research thread on X:
  > *"We attacked our own Solana pm-AMM with an HFT arb bot for 24 hours. The unprotected LP bled -$X to LVR. Using World ID + PREDICT pm-AMM, Flume captured 100% of direct bypass fees, blocked N Sybil wallets on-chain, and kept LPs green while humans traded at 0% fee. Live arena + Solscan receipts below."*
- Tag/mention `@Predict_PM_AMM`, `@JustSparkIdeas`, `@OrbitFlare`, `@solflare`, and `@PhoenixTrade` cleanly with real charts and Solscan links.

### Tactic B: Mainnet Real-User & Volume Sprint (PREDICT Bounty #1 Weight)
PREDICT explicitly weights **real on-chain traction** (users, trades, volume, fees generated on `GV1FM...N16y`) above all other criteria.
- Launch **2–3 hyper-relevant 24h–48h Mainnet markets** on Sunday Dec 6 evening (e.g., *"Will SOL close above $X on Dec 8 00:00 UTC?"*, *"Will BTC hold above $Y on Dec 8?"*).
- **Seed:** $25–$35 USDC liquidity per pool + $15 USDC `human_rebate_surplus`.
- **Target Acquisition (Zero Ad Spend):** Mobilize 25–45 real wallets across Solana builder communities, World App users (Device Verification takes 30 seconds, no Orb required), Web3 Discord/Telegram communities, and PREDICT's Telegram (`t.me/sparkdotfun/4496`) to place $1–$5 USDC real swaps.
- **Full Lifecycle Proof:** Resolve at least **1 Mainnet 24-hour market** on Monday night (Dec 7) and execute `claimWinnings` + `claim_lp_shield` on Mainnet so judges see end-to-end settlement proof on Solscan.

### Tactic C: Tailored Judge Framing (Submission Copy Structure)
Structure your submission description with 4 crisp scannable sections:
1. **The Problem & Live Demo Link** (Lead immediately with Live Mainnet URL + 1-click Devnet HFT Attack Arena).
2. **Why PREDICT pm-AMM?** (Dedicated section explaining Paradigm's Gaussian LVR dynamics, why LPs currently get 0% of PREDICT's 2% swap fee, how our Dual-PDA captures 100% of direct bypass bot fees without forking `GV1FM...N16y`, and our exact on-chain traction numbers).
3. **Why World ID + Solflare + Phoenix?** (One sharp bullet each showing non-cosmetic integration: `nullifier_hash` rate-limiting, 0% gasless Solflare retail UX, asymmetric skew + slot-velocity adverse-selection shield).
4. **Powered by OrbitFlare** (Highlight ultra-low latency RPC/WS powering both Mainnet execution and the Live HFT Arena).

---

## 2. Phase 2: Solving the Cold-Start Problem

Traditional DEXs die at launch because they must recruit LPs and traders simultaneously from zero. Flume bypasses cold-start via **Parasitic / Composable Liquidity Wrapping**:
- Flume never asks LPs to move to an unaudited, bespoke AMM curve. Liquidity sits natively inside **PREDICT pm-AMM** (`GV1FM...N16y`), protected by PREDICT's battle-tested solvency guard.
- For LPs, depositing into a Flume-wrapped market is **strictly dominant** over a vanilla PREDICT market: identical curve mechanics + identical `dC_t` residuals + **80% of all bot fees via `lp_shield_pool`** (versus 0% on vanilla PREDICT).
- For retail traders, trading on Flume is **strictly dominant**: identical liquidity depth + **0% effective entry fee** (versus 2% on vanilla PREDICT).

---

## 3. Phase 3: Month 1–3 Startup GTM (Post-Hackathon)

### Distribution Channel #1: Spark / Backable $25K Raise (Month 1)
If selected for the PREDICT Bounty, use Spark's Backable support ($25K target allocation):
- **$10,000** — Security review + on-chain Groth16 (`alt_bn128`) & Pyth resolution upgrade.
- **$10,000** — Bootstrapping initial liquidity & `human_rebate_surplus` for high-volume weekly Solana catalyst markets.
- **$5,000** — Retail Zero-Fee Trading Campaign co-marketed with World & Solflare communities.

### Distribution Channel #2: World Foundation Community Grant (Month 1–2)
- Pitch World Foundation on sponsoring **"Zero-Fee Prediction & Perp Trading for Verified Humans on Solana"** ($25K–$100K grant) — directly showcasing real DeFi utility for World ID beyond token claims.

### Distribution Channel #3: Wallet-Native Integration (Month 2–3)
- Pitch **Solflare** and **Phantom** to embed Flume's `"0% Fee Verified Human"` badge inside their native swap/prediction tabs—giving wallets a retention moat without burning treasury subsidies.

### Distribution Channel #4: B2B Toxic-Flow Hook SDK for Solana Perps & AMMs (Month 3+)
- Expand `FlumePass` into a composable **Soulbound Proof-of-Human Hook** for Solana Perp LP vaults (Drift / JLP-style pools) and emerging AMMs, charging a **15% protocol take** on captured toxic-flow surcharges.

---

## 4. Unit Economics & North Star Metrics

| Metric | Hackathon Target (Dec 8) | Month 3 Target |
|---|---|---|
| **Unique Verified Humans (`FlumePass` PDAs)** | 25 – 50 (Mainnet + Devnet) | 5,000+ |
| **Total Swaps on PREDICT pm-AMM** | 100 – 250+ | 50,000+ / mo |
| **LP LVR Offset % (from Bot Shield)** | Demonstrated empirically on 24h run | > 35% LVR offset |
| **Protocol Revenue (15% of Public Surcharges)** | Proven on-chain | Self-sustaining at $2M+/mo bot volume |
