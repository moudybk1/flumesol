# 04. Smart Contract Specification (`flume_router`)

**Framework:** Anchor (`>= 0.30.1` / compatible with `@anchor-lang/core@^1.0`)
**Target Program (CPI):** PREDICT pm-AMM (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`)
**Token Compatibility:** `anchor_spl::token_interface` (supports both SPL Token and Token-2022)

---

## 1. PDA Architecture & Byte Layouts

### 1.1 Dual-PDA Market Ownership (Anti-Rent-Data Bug)
Because PREDICT's `initialize_market` deducts ~0.04 SOL rent from `authority`, Solana's runtime rejects any `authority` account that carries state data (`Transfer: 'from' must not carry data`). Therefore:
- **`FlumeConfig` PDA** stores all router configuration and accounting state.
- **`authority_signer` PDA** carries **0 bytes of data**, owns the `creator_usdc` ATA, and is passed as `market.authority` to PREDICT.

| Account | PDA Seeds | Space (Bytes) | Purpose |
|---|---|---|---|
| `FlumeConfig` | `[b"flume_config", market.key().as_ref()]` | `8 + 194 = 202` | Config, fee splits, `tracked_vault_balance`, `lp_shield_pool`, `human_rebate_surplus`. |
| `authority_signer` | `[b"authority", flume_config.key().as_ref()]` | `0` (SystemAccount) | Zero-data signer PDA serving as PREDICT `market.authority` & owner of `creator_usdc`. |
| `FlumeTelemetry` | `[b"telemetry", market.key().as_ref()]` | `8 + 91 = 99` | On-chain analytics counters + `last_yes_price_bps` & `last_update_slot` for velocity surcharge. |
| `FlumePass` | `[b"flume_pass", nullifier_hash.as_ref()]` | `8 + 157 = 165` | **Global** per-human PDA bound to `bound_wallet`, cooldown, hourly cap, daily bonus cap, and rebind timelock. |
| `LpShieldClaimed` | `[b"claimed", market.key().as_ref(), lp_owner.key().as_ref()]` | `8 + 1 = 9` | Marker PDA created on `claim_lp_shield` to guarantee zero double-claims. |

### 1.2 Exact Account Struct Definitions

```rust
use anchor_lang::prelude::*;

pub const PREDICT_PROGRAM_ID: Pubkey =
    pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");

#[account]
pub struct FlumeConfig {
    pub admin: Pubkey,                  // 32 - protocol admin (can call resolve_market_admin)
    pub market: Pubkey,                 // 32 - PREDICT MarketAccount PDA
    pub collateral_mint: Pubkey,        // 32 - USDC mint (devnet or mainnet)
    pub verifier_pubkey: [u8; 32],      // 32 - Ed25519 pubkey for World ID attestation
    pub human_size_cap: u64,            // 8  - default: 250_000_000 (250 USDC)
    pub human_hourly_cap: u64,          // 8  - default: 1_000_000_000 (1,000 USDC)
    pub human_daily_bonus_cap: u64,     // 8  - default: 5_000_000 (5 USDC bonus/24h/human)
    pub human_cooldown_secs: i64,       // 8  - default: 20 seconds
    pub tracked_vault_balance: u64,     // 8  - reconciled balance of authority_signer's creator_usdc
    pub lp_shield_pool: u64,            // 8  - accumulated USDC claimable by LPs post-resolution
    pub human_rebate_surplus: u64,      // 8  - accumulated USDC funding 1% entry Zero-Fee Boost
    pub protocol_treasury_accrued: u64, // 8  - 15% of public channel surcharges
    pub authority_bump: u8,             // 1
    pub bump: u8,                       // 1
}

#[account]
pub struct FlumePass {
    // CRITICAL OFFSET MAP FOR FRONTEND `memcmp`:
    // Bytes  0..8  : Anchor Account Discriminator (8 bytes)
    // Bytes  8..40 : nullifier_hash ([u8; 32])
    // Bytes 40..72 : bound_wallet (Pubkey)  <-- QUERY `memcmp` AT OFFSET 40!
    pub nullifier_hash: [u8; 32],       // 32
    pub bound_wallet: Pubkey,           // 32
    pub pending_wallet: Pubkey,         // 32 (for 24h timelock rebind; Pubkey::default() if none)
    pub rebind_unlock_ts: i64,          // 8
    pub last_trade_ts: i64,             // 8
    pub hour_window_start: i64,         // 8
    pub hour_window_volume: u64,        // 8
    pub day_window_start: i64,          // 8
    pub day_bonus_claimed: u64,         // 8
    pub total_trades: u32,              // 4
    pub total_fees_saved: u64,          // 8
    pub bump: u8,                       // 1
}

#[account]
pub struct FlumeTelemetry {
    pub market: Pubkey,                 // 32
    pub human_volume_usdc: u64,         // 8
    pub public_volume_usdc: u64,        // 8
    pub human_tx_count: u64,            // 8
    pub public_tx_count: u64,           // 8
    pub bypass_bot_fees_captured: u64,  // 8
    pub total_human_rebates_paid: u64,  // 8
    pub last_yes_price_bps: u16,        // 2 (0..10000)
    pub last_update_slot: u64,          // 8
    pub bump: u8,                       // 1
}

#[account]
pub struct LpShieldClaimed {
    pub claimed: bool,                  // 1
}
```

---

## 2. Instruction Specifications

### 2.1 `create_flume_market`
Initializes a Flume-wrapped binary market on PREDICT pm-AMM.
- **Args:** `market_id: u64`, `end_ts: i64`, `name: String`, `initial_price_bps: u16`, `verifier_pubkey: [u8; 32]`, `seed_rent_lamports: u64` (default `50_000_000` = 0.05 SOL).
- **Execution Steps:**
  1. Transfer `seed_rent_lamports` from `admin` to 0-byte `authority_signer` PDA via `system_program::transfer`.
  2. Perform Raw CPI (`invoke_signed` using `[b"authority", flume_config.key(), &[authority_bump]]`) to PREDICT `initialize_market(market_id, end_ts, name, initial_price_bps)`.
  3. Create `creator_usdc` ATA owned by `authority_signer` (payer = `admin`).
  4. Initialize `FlumeConfig` and `FlumeTelemetry` (`last_yes_price_bps = initial_price_bps`, `last_update_slot = clock.slot`).
  5. Sweep any remaining lamports above 0 from `authority_signer` back to `admin`.

### 2.2 `register_flume_pass`
One-time World ID binding paid by the gasless relayer.
- **Args:** `nullifier_hash: [u8; 32]`, `expiry_ts: i64`.
- **Accounts:** `payer` (Relayer, signer, mut — pays PDA rent & tx fee), `trader` (User wallet, signer — proves wallet ownership), `flume_config` (read `verifier_pubkey`), `flume_pass` (`init`, payer = `payer`, seeds = `[b"flume_pass", nullifier_hash]`), `ix_sysvar` (`Sysvar::instructions`), `system_program`.
- **Execution Steps:**
  1. Verify `clock.unix_timestamp <= expiry_ts`.
  2. Construct expected message bytes: `b"FLUME_REG_V1" || trader.key().to_bytes() || nullifier_hash || expiry_ts.to_le_bytes()`.
  3. Call `verify_ed25519_attestation(&ix_sysvar, &flume_config.verifier_pubkey, &expected_msg)` (enforces `num_sigs == 1` and all instruction indices == `u16::MAX`).
  4. Write `nullifier_hash`, `bound_wallet = trader.key()`, zero counters, and bump.

### 2.3 `swap_verified`
Zero-backend, on-chain rate-limited swap with atomic fee rebate.
- **Args:** `direction: u8` (`0=UsdcToYes, 1=UsdcToNo, 2=YesToUsdc, 3=NoToUsdc, 4=YesToNo, 5=NoToYes`), `amount_in: u64`, `min_output: u64`.
- **Execution Steps:**
  1. Run `sync_external_fees()` comparing `creator_usdc.amount` vs `config.tracked_vault_balance` (captures 100% of direct-to-PREDICT bot bypass fees; splits 80% LP Shield / 20% Human Surplus).
  2. Assert `flume_pass.bound_wallet == trader.key()`.
  3. Assert `now - flume_pass.last_trade_ts >= config.human_cooldown_secs` (else `NullifierCooldownActive`).
  4. For USDC-input legs (`0, 1`), assert `amount_in <= config.human_size_cap` and update rolling 1-hour volume `<= config.human_hourly_cap`.
  5. Record `bal_before = ctx.accounts.creator_usdc.amount`.
  6. Execute Raw CPI to PREDICT `swap(direction, amount_in, min_output)` with `signer = trader` and `creator_usdc = authority_signer_usdc_ata`.
  7. Call `ctx.accounts.creator_usdc.reload()?`; compute `earned_fee = creator_usdc.amount.saturating_sub(bal_before)`.
  8. Reset `day_bonus_claimed` if `now - day_window_start >= 86_400`.
  9. Compute boost:
     - If `direction == 0 || direction == 1`: `boost = earned_fee.min(remaining_daily_bonus).min(config.human_rebate_surplus)`
     - Else: `boost = 0` (anti wash-trading rule).
  10. `total_rebate = earned_fee + boost`. Transfer `total_rebate` from `creator_usdc` to `trader_usdc` using `authority_signer` PDA seeds.
  11. Reload `creator_usdc` and set `config.tracked_vault_balance = creator_usdc.amount`.
  12. Update `FlumePass` & `FlumeTelemetry` (`human_volume_usdc`, `human_tx_count`, `total_human_rebates_paid`, `last_yes_price_bps`, `last_update_slot`).

### 2.4 `swap_public`
Permissionless lane for unverified users, whales, and bots with on-chain slot-velocity asymmetric surcharge.
- **Args:** `direction: u8`, `amount_in: u64`, `min_output: u64`, `current_yes_bps: u16` (validated or read from PREDICT `MarketAccount` reserves).
- **Execution Steps:**
  1. Run `sync_external_fees()`.
  2. Compute `surcharge_bps = compute_asymmetric_bot_fee_bps(current_yes_bps, telemetry.last_yes_price_bps, slots_elapsed, is_buying_yes)`.
  3. On USDC-input legs (`0, 1`), deduct `surcharge = amount_in * surcharge_bps / 10_000` directly from `trader_usdc` into `creator_usdc` (85% credited to `lp_shield_pool`, 15% to `protocol_treasury_accrued`).
  4. Execute Raw CPI to PREDICT `swap` with `net_amount_in = amount_in - surcharge`.
  5. Reload `creator_usdc`, credit 80% of the newly arrived PREDICT 1% creator fee to `lp_shield_pool` and 20% to `human_rebate_surplus`, and update `tracked_vault_balance`.

### 2.5 `resolve_market_admin`
- **Args:** `winning_side: u8` (`1 = Yes`, `2 = No`).
- **Checks:** `signer == flume_config.admin`.
- **Execution:** Run `sync_external_fees()`, then invoke PREDICT `resolve_market` via Raw CPI signed by `authority_signer`.

### 2.6 `claim_lp_shield`
Post-resolution pro-rata claim of the 80% bot fee pool.
- **Checks:**
  1. `market_account.owner == PREDICT_PROGRAM_ID` and `lp_position_account.owner == PREDICT_PROGRAM_ID`.
  2. Verify `lp_position_account.key() == Pubkey::find_program_address(&[b"lp", market.key().as_ref(), lp_owner.key().as_ref()], &PREDICT_PROGRAM_ID).0`.
  3. Deserialize `resolved`, `total_lp_shares (u128)`, and `lp_shares (u128)` at verified IDL byte offsets; assert `resolved == true`.
  4. Create `LpShieldClaimed` PDA (`init`, fails automatically on duplicate claim).
- **Math (Overflow-Safe I80F48 Scaling):**
  ```rust
  let lp_scaled = lp_shares >> 32;
  let total_scaled = total_lp_shares >> 32;
  require!(total_scaled > 0 && lp_scaled > 0, FlumeError::ZeroLpShares);
  let payout = (config.lp_shield_pool as u128)
      .checked_mul(lp_scaled).ok_or(FlumeError::MathOverflow)?
      .checked_div(total_scaled).ok_or(FlumeError::MathOverflow)? as u64;
  ```
- **Transfer:** Send `payout` from `creator_usdc` to `lp_owner_usdc` signed by `authority_signer`, then sync `tracked_vault_balance`.

---

## 3. Custom Error Codes

```rust
#[error_code]
pub enum FlumeError {
    #[msg("Invalid or malformed Ed25519 verification instruction")]
    InvalidEd25519Ix,               // 6000
    #[msg("World ID attestation signature or payload mismatch")]
    InvalidAttestation,             // 6001
    #[msg("World ID attestation has expired")]
    AttestationExpired,             // 6002
    #[msg("Flume rate-limit active: wait 20s between trades")]
    NullifierCooldownActive,        // 6003
    #[msg("Signer does not match wallet bound to this World ID nullifier")]
    WalletMismatch,                 // 6004
    #[msg("Order exceeds $250 Flume retail size cap")]
    HumanSizeCapExceeded,           // 6005
    #[msg("Order exceeds $1,000 Flume rolling hourly volume cap")]
    HourlyCapExceeded,              // 6006
    #[msg("Market is not yet resolved on PREDICT pm-AMM")]
    MarketNotResolved,              // 6007
    #[msg("Invalid PREDICT pm-AMM account owner or PDA derivation")]
    InvalidPredictAccount,          // 6008
    #[msg("LP holds zero shares in this market")]
    ZeroLpShares,                   // 6009
    #[msg("Arithmetic overflow")]
    MathOverflow,                   // 6010
    #[msg("Rebind timelock (24h) has not elapsed")]
    RebindTimelockActive,           // 6011
    #[msg("Unauthorized admin caller")]
    UnauthorizedAdmin,              // 6012
}
```
