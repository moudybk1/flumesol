# 07. User Flows & UX Design System Specification — Flume

---

## 1. Six Core User Journeys

### Flow 1: First-Time Retail Human Onboarding (Gasless)
```text
[Land on Flume]
  -> Click "Connect Solflare"
  -> Client runs findFlumePassForWallet (memcmp @ offset 40) -> returns null
  -> Status Pill shows Amber: "PUBLIC CHANNEL • 2.00–3.00% FEE"
  -> Inline banner inside Trade Card: "Verify Human with World ID -> Unlock 0.00% Entry Fee (Free, 1-time)"
  -> User clicks "Verify Human" -> World ID IDKit modal opens (Device or Orb)
  -> User scans QR on World App (20 seconds) -> ZK proof returned
  -> Client calls POST /api/world-verify -> receives Ed25519 attestation
  -> Client calls POST /api/relayer/register -> receives gasless partially-signed v0 tx
  -> Solflare popup shows: "Register Flume Identity (Network fee paid by relayer: 0.000 SOL)"
  -> User clicks Approve -> Confirmed on-chain (~1.2s via OrbitFlare)
  -> Status Pill flips Emerald Green: "FLUME VERIFIED • 0.00% FEE"
  -> Trade button immediately updates to "Buy YES — 0.00% Fee (Save $1.00)"
```

### Flow 2: Returning Verified Human (Zero-Friction 1-Click Trade)
```text
[Return to App Next Day]
  -> Connect Solflare -> memcmp @ offset 40 finds FlumePass PDA in <150ms
  -> Immediately displays "FLUME VERIFIED • 0.00% FEE" (NO World ID re-scan!)
  -> User enters $50 USDC on YES
  -> Live quote shows:
       PREDICT Base Fee: 2.00% ($1.00)
       Flume Rebate: -1.00% self-funded -1.00% bot boost = -$1.00
       Net Effective Fee: 0.00% ($0.00)
  -> User clicks "Buy YES (0% Fee)" -> Signs 1 Versioned Tx in Solflare
  -> Toast confirms swap + shows clickable Solscan link + "You saved $1.00 USDC"
  -> 20-second circular Cooldown Ring activates on the button
```
**Edge-Case Handling in Flow 2:**
- *Input > $250:* Button splits cleanly into two choices: `"Cap at $250 (0% Flume)"` or `"Trade Full $X via Public Channel (2.xx%)"`.
- *Cooldown Active (<20s):* Button shows `"Flume ready in 14s"` with secondary subtle link `"Urgent? Execute now via Public Channel"`.
- *Bot Surplus Empty (`human_rebate_surplus == 0`):* Fee badge cleanly updates to `"1.00% FEE (50% OFF — Bot Boost Refilling)"`; swap still works without error.

### Flow 3: Unverified User / Whale (Public Channel)
```text
[Connect Wallet Without World ID]
  -> Enter $500 USDC on YES
  -> Trade Card displays live Public Channel breakdown:
       PREDICT Fee: 2.00%
       Dynamic Skew Surcharge: +0.65% (or +0.00% if rebalancing LP skew!)
       Total Fee: 2.65%
  -> Clear note: "80% of protocol fees fund the LP LVR Shield."
  -> Click "Trade Public Channel" -> Executes swap_public via v0 tx
```

### Flow 4: Hackathon Judge 60-Second Evaluation Flow (Devnet Arena)
```text
[Judge Opens App -> Clicks "HFT Attack Arena (Devnet)" Tab]
  -> Sees Split-Screen Live Chart:
       Red Line:  Unprotected PREDICT pm-AMM LP PnL
       Green Line: Flume-Protected PREDICT pm-AMM LP PnL
  -> Step A (30s): Judge clicks big button "Launch Live HFT Attack (30s)"
       • Real Devnet bot fires 3 attack waves via OrbitFlare WS
       • Terminal streams live Explorer tx links:
         [SNIPED]   Control Pool LP loses -$4.20 to latency arb
         [CAPTURED] Direct Bypass Bot taxed 2% -> +$1.80 to Flume LP Shield
         [TAXED]    Skew-worsening Public Bot taxed 2.85% -> +$2.90 to LP Shield
         [BLOCKED]  Sybil Wallet #2 rejected -> Error 6003: NullifierCooldownActive
  -> Step B (15s): Judge clicks "Judge Sandbox: Simulate Verified Human (Devnet)"
       • Instant Devnet attestation -> registers FlumePass -> executes 0% fee swap
       • Judge clicks Swap a 2nd time within 20s -> sees live on-chain cooldown block!
```

### Flow 5: Liquidity Provider Journey (LP Shield)
```text
[Switch to "LP Shield" Tab]
  -> Select active market -> Enter USDC -> Click "Deposit Liquidity" (calls PREDICT depositLiquidity)
  -> Live LP Card displays:
       • Your Pool Share (%)
       • PREDICT dC_t Accrued Residuals (YES + NO)
       • Flume LP Shield Share (USDC accrued from 80% bot fees + 85% surcharges)
       • Net Protected Yield vs. Unprotected LVR Projection
  -> Post-Resolution (after end_ts & resolve_market_admin):
       • Single guided 3-step button bar:
         1. Claim Residuals (PREDICT)
         2. Claim Winnings (PREDICT, 0% fee)
         3. Claim LP Shield Bonus (Flume -> transfers USDC, creates LpShieldClaimed PDA)
```

### Flow 6: Wallet Rebind Recovery (P1 / Documented)
- User initiates `request_rebind` with fresh World ID proof binding `new_wallet` -> sets `pending_wallet` and `rebind_unlock_ts = now + 86_400`.
- After 24 hours, user calls `finalize_rebind` -> `bound_wallet` atomically rotates to `new_wallet`.

---

## 2. Visual Design System (Minimalist Dark-Mode Institutional Terminal)

Designed to look like **Phoenix / Hyperliquid**—sharp, minimalist, high-density, zero "AI slop" neon blobs or generic gradients.

### Color Tokens
| Token | Hex | Usage |
|---|---|---|
| `--bg-canvas` | `#090A0D` | Main application background |
| `--bg-surface` | `#111318` | Cards, trade terminal, chart container |
| `--bg-elevated` | `#181B22` | Inputs, hover states, modal surfaces |
| `--border-subtle` | `#232732` | 1px crisp structural dividers |
| `--text-primary` | `#F3F5F8` | Primary labels, active numerals |
| `--text-secondary` | `#8B93A7` | Metadata, table headers, secondary hints |
| `--accent-human` | `#10B981` | Emerald — Verified Human, 0% Fee, Protected LP PnL |
| `--accent-public` | `#F59E0B` | Amber — Public Channel, Surcharge warning, Cooldown |
| `--accent-danger` | `#EF4444` | Crimson — Unprotected LP Bleed, Blocked Sybil, NO side |
| `--accent-yes` | `#22C55E` | Sharp Green — YES outcome shares |

### Typography & Numeric Discipline
- **UI Headings & Body:** `Inter` or `Geist Sans` (tight tracking `-0.02em` on headings).
- **All Prices, bps, Solscan Hashes, Timers, & Telemetry Logs:** `JetBrains Mono` / `Geist Mono` with `font-variant-numeric: tabular-nums` so streaming numbers never jitter horizontally.
- **Border Radius:** Tight, sharp corners (`4px` inputs/buttons, `8px` panels)—no overly rounded pill clutter.
