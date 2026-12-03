# 01. Technical Blueprint — Flume

## 1. Architectural Philosophy & Design Constraints

Flume is engineered around **five non-negotiable architectural invariants**:

1. **Zero Liquidity Fragmentation (Single-Pool, Dual-Channel):** Human and bot orders MUST settle against the exact same underlying PREDICT pm-AMM pool. Splitting liquidity into "human-only" and "bot-only" pools widens slippage and degrades price discovery.
2. **Unbypassable Economic Capture (No Protocol Fork Required):** Because `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` enforces a protocol-level 2% fee on every USDC-leg swap (split 50% PREDICT DAO / 50% `market.authority`), Flume registers its own **0-byte `authority_signer` PDA** as `market.authority`. Bypassing our router still feeds 1% of bot volume directly into our vault.
3. **Bind-Once On-Chain Identity (`register_flume_pass`):** Never force World ID proof verification inside swap transactions. Doing so hits World ID's default `max_verifications` limit, blows past Solana's 1,232-byte legacy transaction cap, and steals Compute Units from PREDICT's heavy Gaussian math (`1,400,000 CU`). Instead, bind `nullifier_hash -> bound_wallet` once via gasless relayer; all future swaps verify purely on-chain in <5,000 CU.
4. **Zero-Oracle Toxic-Flow Pricing:** General prediction markets lack on-chain external reference price oracles. Therefore, dynamic bot surcharges on `swap_public` are derived 100% deterministically on-chain from **slot-velocity price delta** and **asymmetric LP inventory skew**.
5. **100% Identical Program Architecture Across Devnet & Mainnet:** PREDICT pm-AMM runs the identical Program ID on both clusters (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`). Mainnet handles real-money live trading; Devnet hosts the free, real-onchain Live Adversarial HFT Attack Arena.

---

## 2. High-Level System Architecture

```text
┌─────────────────────────────────────────────────────────────────────────────────┐
│                              CLIENT LAYER (Next.js)                             │
│  ┌────────────────────────────────────┐  ┌───────────────────────────────────┐  │
│  │  Tab 1: Live Trade (Mainnet-Beta)  │  │ Tab 2: HFT Attack Arena (Devnet)  │  │
│  │  • Solflare / Phantom Adapter      │  │ • Dual Pool Live Comparison Chart │  │
│  │  • World ID IDKit (Device + Orb)   │  │ • Judge Sandbox Human Simulator   │  │
│  │  • Auto-detect Human (memcmp @ 40) │  │ • "Launch 30s HFT Attack" Trigger │  │
│  │  • Versioned Tx (v0) + ALT + 1.4M  │  │ • Real-Time Explorer Tx Terminal  │  │
│  └─────────────────┬──────────────────┘  └─────────────────┬─────────────────┘  │
└────────────────────┼───────────────────────────────────────┼────────────────────┘
                     │                                       │
          ┌──────────▼──────────┐                 ┌──────────▼──────────┐
          │   Next.js API /     │                 │  Adversarial HFT    │
          │   Gasless Relayer   │                 │  Bot Arena Worker   │
          │ • /api/world-verify │                 │  (Node.js CJS / VPS)│
          │ • /api/relayer/reg  │                 │ • OrbitFlare WS     │
          │ • Ed25519 Signer    │                 │ • 3 Attack Vectors  │
          └──────────┬──────────┘                 └──────────┬──────────┘
                     │                                       │
                     └───────────────────┬───────────────────┘
                                         │ OrbitFlare Low-Latency RPC & WS
                                         ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│                         SOLANA ON-CHAIN EXECUTION LAYER                         │
│                                                                                 │
│  ┌───────────────────────────────────────────────────────────────────────────┐  │
│  │                FlumeRouter Program (Anchor / Rust)                    │  │
│  │  • Dual-PDA: FlumeConfig (state) + authority_signer (0-byte market auth)   │  │
│  │  • Global FlumePass PDA: seeds = ["flume_pass", nullifier_hash]         │  │
│  │  • sync_external_fees(): captures 100% of silent direct-to-PREDICT bots   │  │
│  │  • swap_verified(): cooldown/cap check -> Raw CPI -> atomic rebate      │  │
│  │  • swap_public(): slot-velocity asymmetric surcharge -> Raw CPI      │  │
│  │  • claim_lp_shield(): post-resolution 80% bot-fee distribution to LPs     │  │
│  └───────────────────────────────────┬───────────────────────────────────────┘  │
│                                      │ Raw CPI (invoke_signed, 1.4M CU)         │
│                                      ▼                                          │
│  ┌───────────────────────────────────────────────────────────────────────────┐  │
│  │           PREDICT pm-AMM (GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y)   │  │
│  │  • Gaussian Dynamic Invariant: L_eff = L_0 * sqrt(T - t)                  │  │
│  │  • 2% Protocol Fee (USDC leg): 1% DAO + 1% creator_usdc (authority_signer)│  │
│  │  • Continuous dC_t LP accrual + On-chain solvency guard                   │  │
│  └───────────────────────────────────────────────────────────────────────────┘  │
└───────────────────────────────────────┬─────────────────────────────────────────┘
                                        │ WebSocket Program Logs & Account Changes
                                        ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│                    INDEXER & ANALYTICS LAYER (VPS + Supabase)                   │
│  • OrbitFlare WebSocket Listener -> Postgres (trades, snapshots, telemetry)     │
│  • Live /stats Verification Dashboard (100% reconciled with FlumeTelemetry PDA)  │
└─────────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Core Mathematical & Economic Model

### 3.1 Underlying PREDICT pm-AMM Dynamics
Per Paradigm's pm-AMM paper (Moallemi & Robinson, 2024) as deployed on PREDICT:
- Outcome token YES price $P_t$ under Gaussian score dynamics:
  $$P_t = \Phi\!\left(\frac{y - x}{L_{\text{eff}}}\right), \quad L_{\text{eff}}(t) = L_0 \sqrt{\max(T - t, 1)}$$
- Pool value function:
  $$V(P_t) = L_{\text{eff}} \cdot \phi\!\left(\Phi^{-1}(P_t)\right)$$
- **Critical Reserve Rescaling Rule:** Stored reserves $(x_{\text{last}}, y_{\text{last}})$ in `MarketAccount` reflect `lastAccrualTs`. Before computing any swap quote or `minOutput`, the client MUST rescale reserves to `now`:
  $$x_{\text{now}} = x_{\text{last}} \cdot \frac{L_{\text{eff}}(t_{\text{now}})}{L_{\text{eff}}(t_{\text{last}})}, \quad y_{\text{now}} = y_{\text{last}} \cdot \frac{L_{\text{eff}}(t_{\text{now}})}{L_{\text{eff}}(t_{\text{last}})}$$
  Skipping this causes 15–80% quote drift on idle markets and triggers `SlippageExceeded (6007)`.

### 3.2 Glosten–Milgrom Flow Segmentation Motivation
In classical adverse-selection market making, an LP facing fraction $\alpha$ of toxic (informed HFT) flow and $(1-\alpha)$ of uninformed retail flow requires a breakeven fee proportional to:
$$f_{\text{breakeven}} \propto \frac{\alpha}{1-\alpha} \cdot \sigma \sqrt{\Delta t}$$
In PREDICT's base deployment, LPs receive **0% of the 2% swap fee** (1% goes to PREDICT DAO, 1% goes to `market.authority`), leaving LPs exposed to an expected terminal wealth loss of $E[W_T] = W_0 / 2$ purely from LVR.

Flume alters the LP PnL equation by redirecting bot-generated creator fees back to LPs:
$$\text{LP Net Wealth} = W_{\text{pm-AMM}}(T) + 0.80 \cdot \text{BotCreatorFees}_{\text{1\%}} + 0.85 \cdot \text{PublicSurcharges}$$

### 3.3 Asymmetric Entry-Only Rebate (Wash-Trading Proof)
On any USDC-leg trade of size $N$ through `swap_verified`, PREDICT deducts $0.02 N$ ($0.01 N$ to PREDICT DAO, $0.01 N$ returned to Flume's `creator_usdc`).

| Trade Leg | Base Rebate (Self-Funded) | Zero-Fee Boost (From Bot Surplus) | Effective Fee Paid by Human | Net Cost to Flume Vault |
|---|---|---|---|---|
| **Entry Buy** (`UsdcToYes` / `UsdcToNo`) | `1.00%` (exact `earned_fee`) | Up to `1.00%` (capped by `min(earned_fee, remaining_daily_cap, human_rebate_surplus)`) | **`0.00%`** (or `1.00%` if surplus = 0) | At most `1.00%` (bounded by $5/day/human) |
| **Early Exit Sell** (`YesToUsdc` / `NoToUsdc`) | `1.00%` (exact `earned_fee`) | `0.00%` (no boost on sell leg) | `1.00%` | **`$0.00`** |
| **Post-Resolution Claim** (`claimWinnings`) | N/A | N/A | **`0.00%`** (native PREDICT rule) | **`$0.00`** |

**Mathematical Proof Against Wash-Trading:**
Suppose a malicious verified human buys $100 YES and immediately sells YES back to USDC to farm rebates:
- Buy leg ($100): Pays $2 to PREDICT -> receives $1 self-funded + $1 boost = $2 back (net fee = $0).
- Sell leg (~$100): Pays $2 to PREDICT -> receives $1 self-funded + $0 boost = $1 back (net fee = **-$1.00 loss** to PREDICT DAO, plus curve slippage).
- Result: Every round-trip wash trade is strictly **negative EV** for the attacker, and even directional entry boosts are hard-capped at `$5.00 USDC / 24h / nullifier_hash`.

### 3.4 On-Chain Slot-Velocity + Asymmetric Skew Surcharge (Public Channel)
For unverified/bot swaps routed via `swap_public`, an additional router surcharge $s_{\text{router}} \in [0, 100]\text{ bps}$ is added on top of PREDICT's 200 bps fee (total 2.00%–3.00%):
- Let $P_{\text{now}}$ be current YES probability in bps ($0\text{–}10000$), $\Delta P = |P_{\text{now}} - P_{\text{last}}|$, and $\Delta \text{slot} = \text{slot}_{\text{now}} - \text{slot}_{\text{last}}$.
- **Skew Check:**
  $$\text{worsens\_skew} = (P_{\text{now}} > 5500 \land \text{buying\_yes}) \lor (P_{\text{now}} < 4500 \land \text{buying\_no})$$
- If `NOT worsens_skew` (bot is helping rebalance LP inventory back toward 50/50): **$s_{\text{router}} = 0\text{ bps}$** (bot pays only PREDICT's 2% base fee, of which 80% of our 1% half still feeds LP shield).
- If `worsens_skew`:
  $$s_{\text{router}} = \min\!\left(100, \; \begin{cases} 25 + 2 \cdot \Delta P & \text{if } \Delta\text{slot} < 25 \\ 25 + \lfloor \Delta P / 2 \rfloor & \text{otherwise} \end{cases}\right)\text{ bps}$$
- Surcharge split: **85%** to `lp_shield_pool`, **15%** to `protocol_treasury`.

---

## 4. Critical PREDICT pm-AMM Integration Details (Verified from Live Docs)

| Parameter | Verified Value | Engineering Impact |
|---|---|---|
| **Program ID (Devnet & Mainnet)** | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` | Identical CPI layout on both clusters. |
| **Mainnet Collateral Mint** | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | Real Circle USDC (6 decimals). |
| **Devnet Collateral Mint** | `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` | Mock USDC (6 decimals); free 1,000 mUSDC faucet available. |
| **PREDICT Protocol DAO** | `4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph` | Receives 50% (1%) of every USDC-leg swap fee. |
| **Compute Unit Requirement** | `CU.HEAVY = 1_400_000` | Every swap tx MUST prepend `setComputeUnitLimit({ units: 1_400_000 })`. |
| **Mandatory User ATAs** | `usdcAta`, `yesAta`, `noAta` | `ix.swap` reverts with `AccountNotInitialized (3012)` unless BOTH YES & NO ATAs exist regardless of swap direction. |
| **Dual-PDA Requirement** | `authority_signer` = 0 bytes data | `initialize_market` deducts ~0.04 SOL rent from `authority`. Using a data-bearing PDA fails Solana's `Transfer: 'from' must not carry data` check. |
| **Market Account Filter** | `dataSize = 443` | Always filter `fetchAllMarkets(443)` to skip legacy layouts. |
| **Post-Resolution LP Lock** | `withdraw_liquidity` disabled after `resolved == true` | Guarantees `lp_position.shares / market.total_lp_shares` is permanently frozen post-resolution for bug-free `claim_lp_shield`. |

---

## 5. V2 Post-Hackathon Roadmap

1. **On-Chain Groth16 Verification (`alt_bn128` Syscall):** Replace the MVP's single-use Ed25519 attestation during `register_flume_pass` with trustless on-chain World ID Groth16 verification using Solana's native `alt_bn128` syscalls—requiring zero changes to `FlumePass` PDAs or `swap_verified`.
2. **Permissionless Pyth Oracle Resolution (`resolve_market_pyth`):** Upgrade `authority_signer` to resolve price-based markets automatically via Pyth Hermes on-chain feeds, solving PREDICT's Limitation #1 (Centralized Resolution).
3. **Open-Source PR to `sparkfun-labs/pm-amm`:** Propose an optional fee/hook parameter on `YES <-> NO` swaps for router-controlled markets to close the remaining 0% fee `YES <-> NO` bot arbitrage loop.
4. **Expansion to Solana Perps LP Vaults (JLP / Drift):** Generalize `FlumePass` as a cross-protocol Soulbound Proof-of-Human Hook SDK allowing Solana Perpetual DEXs to offer discounted taker fees for retail humans while charging dynamic toxic-flow fees to HFT takers.
