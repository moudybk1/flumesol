# 05. Security Specification & Threat Model — Flume

This document enumerates every smart-contract, cryptographic, economic, and operational attack vector against Flume and specifies the exact defensive control implemented in MVP (and V2 where applicable).

---

## 1. Threat Matrix (14 Attack Vectors & Mitigations)

| # | Threat Vector | Severity | Attack Mechanism | Exact Defense / Control |
|---|---|---|---|---|
| **T-01** | **Permissionless Router Bypass** | **CRITICAL** | HFT bot calls PREDICT (`GV1FM...N16y`) directly to avoid Flume's surcharge. | `authority_signer` PDA is `market.authority`. PREDICT natively forces a 2% USDC-leg fee and sends 1% directly to `authority_signer`'s `creator_usdc` ATA. `sync_external_fees()` captures 100% of silent bypass fees on the next router tx (80% LP Shield / 20% Human Surplus). |
| **T-02** | **Self-Rebate Wash-Trading Drain** | **CRITICAL** | Verified human repeatedly buys & sells YES/NO every 20s to drain `human_rebate_surplus` into PREDICT DAO. | Asymmetric Entry-Only Rebate: (a) 1% baseline rebate is 100% self-funded by PREDICT's creator fee ($0 vault cost); (b) +1% boost applies ONLY on buy legs (`UsdcToYes`/`UsdcToNo`) and is hard-capped at `$5/24h/nullifier_hash`. Any round-trip wash trade loses at least 1% to PREDICT DAO + slippage. |
| **T-03** | **World ID Proof Mempool Frontrunning** | **CRITICAL** | Attacker sniffs a valid World ID proof or Ed25519 attestation from the mempool and registers their own wallet under the victim's `nullifier_hash`. | World ID `signal` is cryptographically bound to `trader.key().toBase58()`, and the Ed25519 message payload hashes `b"FLUME_REG_V1" \|\| trader_pubkey \|\| nullifier_hash \|\| expiry_ts`. `register_flume_pass` enforces `trader` is a required `Signer`. |
| **T-04** | **Ed25519 Instruction Spoofing** | **CRITICAL** | Attacker crafts a transaction with a fake Ed25519 instruction pointing `public_key_instruction_index` to arbitrary bytes in another instruction. | `verify_ed25519_attestation()` strictly checks: `ix.program_id == ed25519_program::ID`, `ix.accounts.is_empty()`, `num_sigs == 1`, and `sig_ix_idx == u16::MAX && pk_ix_idx == u16::MAX && msg_ix_idx == u16::MAX`. |
| **T-05** | **Multi-Wallet Sybil HFT Attack** | **HIGH** | Bot operator generates 100 wallets to bypass the 20s cooldown and $250 size cap. | `FlumePass` PDA is seeded strictly by `[b"flume_pass", nullifier_hash]`, NOT `wallet_pubkey`. One human maps to one `bound_wallet`; spinning up fresh wallets fails with `WalletMismatch (6004)`. |
| **T-06** | **"Rent-a-Human" Click-Farm** | **MEDIUM** | Syndicate pays real humans to manually click arbitrage trades on cue. | $250/trade cap + 20s cooldown bounds gross arbitrage profit on a 0.5% spread to ~$1.25 before slippage—economically unviable compared to coordinating real-time human operators. |
| **T-07** | **Silent Bypass Accounting Drift** | **HIGH** | Unrecorded bypass fees inflate `creator_usdc` without updating `lp_shield_pool` or causing incorrect `earned_fee` deltas. | `sync_external_fees()` runs at the very start of EVERY router instruction (`swap_verified`, `swap_public`, `resolve_market_admin`, `claim_lp_shield`), reconciling `creator_usdc.amount - tracked_vault_balance` before any CPI occurs. |
| **T-08** | **Rebate Vault Insolvency / DoS** | **HIGH** | Early humans trade when `human_rebate_surplus == 0`, causing `transfer` to revert and halting Flume. | Graceful degradation: `boost = earned_fee.min(remaining_daily_bonus).min(config.human_rebate_surplus)`. Swaps never revert; effective fee smoothly falls back to 1.00% self-funded until bot surplus replenishes. |
| **T-09** | **LP Shield Double-Claim / Fake Market** | **CRITICAL** | Attacker passes a spoofed `LpPosition` account or calls `claim_lp_shield` repeatedly. | Contract asserts `market.owner == PREDICT_PROGRAM_ID`, `lp_pos.owner == PREDICT_PROGRAM_ID`, verifies PDA derivation `["lp", market, lp_owner]` against `PREDICT_PROGRAM_ID`, checks `resolved == true`, and initializes marker PDA `LpShieldClaimed [b"claimed", market, lp_owner]` (fails on repeat call). |
| **T-10** | **I80F48 Multiplication Overflow** | **HIGH** | Multiplying `lp_shield_pool (u64)` by `lp_shares (u128 I80F48)` overflows `u128`. | Right-shift both `lp_shares` and `total_lp_shares` by 32 bits (`>> 32`) before `checked_mul` / `checked_div`. Retains 16 bits of fractional precision while guaranteeing zero overflow up to >$10^15 USDC. |
| **T-11** | **Correlated Retail Flow / LP Skew** | **MEDIUM** | Verified humans herd heavily onto YES, leaving LP dangerously exposed if bots are over-taxed for rebalancing. | Asymmetric Skew Surcharge: `swap_public` checks `worsens_skew`. Bots trading *against* the skew (rebalancing LP inventory) incur 0 bps extra router surcharge. |
| **T-12** | **Wallet Rebind Sybil-Hopping** | **MEDIUM** | User exploits `rebind_wallet` to rapidly hop between wallets to dodge tracking. | `rebind_wallet` enforces a mandatory **24-hour timelock** (`rebind_unlock_ts = now + 86_400`) and requires a fresh World ID verification proof. |
| **T-13** | **Gasless Relayer Wallet Drain** | **HIGH** | Attacker spams `/api/relayer/register` with junk transactions to drain the relayer's SOL balance. | Relayer strictly signs ONLY transactions whose instructions are `[Ed25519SigVerify, FlumeRouter::register_flume_pass]`, AFTER World ID Cloud API confirms a brand-new unused `nullifier_hash`, plus Redis/Postgres IP rate-limit (max 3 regs/IP/day) and max relayer spend cap (0.15 SOL). |
| **T-14** | **Devnet HFT Bot Arena Drain / Abuse** | **MEDIUM** | Bots spam `/api/bot-arena/start` to exhaust OrbitFlare RPC quota or Devnet mUSDC. | HFT Arena runs exclusively on Devnet (zero real funds), enforces strict IP rate limit (1 run / 60s / IP, global concurrency cap = 2 simultaneous runs), and auto-refills via PREDICT's Devnet faucet if balance < 500 mUSDC. |

---

## 2. Cryptographic & Trust Assumptions (Transparent Documentation for Judges)

1. **MVP Attestation Signer (`Ed25519`):**
   - *Assumption:* The backend verifier (`verifier_pubkey`) faithfully validates World ID ZK proofs against `https://developer.worldcoin.org/api/v2/verify/{app_id}` before signing a 60-second `register_flume_pass` attestation.
   - *Risk Containment:* Even if the verifier key were compromised, an attacker **cannot steal user funds, drain LP liquidity, or bypass PREDICT's solvency guard**—the worst-case blast radius is minting fake `FlumePass` PDAs bounded by `$5/day` boost cap.
   - *V2 Elimination:* Swap `verify_ed25519_attestation` inside `register_flume_pass` for native Solana `alt_bn128` Groth16 verification against a synced World ID Merkle root oracle.
2. **Market Resolution Authority (`resolve_market_admin`):**
   - *Assumption:* Inherits PREDICT pm-AMM §7 Limitation #1 (admin resolution).
   - *V2 Elimination:* Upgrade `authority_signer` to invoke `resolve_market_pyth` reading verified Pyth price accounts directly on-chain.
3. **Zero-Fee `YES <-> NO` Swaps on PREDICT:**
   - *Known Upstream Behavior:* PREDICT charges 0% on direct `YES <-> NO` swaps. Flume captures fees whenever capital enters or exits USDC (the primary rebalancing & settlement rail). We transparently document this and propose an upstream PR to `sparkfun-labs/pm-amm` for optional router-level `YES <-> NO` hooks.

---

## 3. Pre-Mainnet Security Checklist (Must Pass Before Sunday Dec 6 Deploy)

- [ ] Verify `FlumeConfig.admin` and program upgrade authority use hardware/cold-separated keypair (never commit keys to Git).
- [ ] Confirm `authority_signer` PDA carries `0` bytes of data and sweep leftover lamports after `create_flume_market`.
- [ ] Run negative tests for all 13 custom Anchor errors (`6000`–`6012`).
- [ ] Confirm `swap_verified` succeeds when `human_rebate_surplus == 0` (graceful fallback to 1% effective fee).
- [ ] Confirm `claim_lp_shield` rejects calls when `market.resolved == false`, rejects fake `LpPosition` accounts, and rejects second claim attempts.
- [ ] Confirm relayer rejects any transaction containing unexpected extra instructions or non-matching `programId`.
- [ ] Verify `.env` secrets (`VERIFIER_ED25519_SECRET_KEY`, `RELAYER_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ORBITFLARE_API_KEY`) are strictly server-side (never prefixed with `NEXT_PUBLIC_`).
