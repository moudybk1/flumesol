//! Accounts, seeds, defaults, errors and events (master pack 04 §1 and §3).
//!
//! The byte layouts are a contract with the web client
//! (`apps/web/lib/flume/accounts.ts`): do not reorder or resize a field.

use anchor_lang::prelude::*;

/// PREDICT pm-AMM: the same program id on devnet and mainnet-beta.
pub const PREDICT_PROGRAM_ID: Pubkey = pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");

pub const CONFIG_SEED: &[u8] = b"flume_config";
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const TELEMETRY_SEED: &[u8] = b"telemetry";
pub const PASS_SEED: &[u8] = b"flume_pass";
pub const CLAIMED_SEED: &[u8] = b"claimed";
pub const SHIELD_SEED: &[u8] = b"shield";

pub const DEFAULT_HUMAN_SIZE_CAP: u64 = 250_000_000;
pub const DEFAULT_HUMAN_HOURLY_CAP: u64 = 1_000_000_000;
pub const DEFAULT_HUMAN_DAILY_BONUS_CAP: u64 = 5_000_000;
pub const DEFAULT_HUMAN_COOLDOWN_SECS: i64 = 20;

pub const HOUR_SECS: i64 = 3_600;
pub const DAY_SECS: i64 = 86_400;
pub const REBIND_TIMELOCK_SECS: i64 = 86_400;
/// After resolution, LPs have this long to claim before `close_out_market` may sweep what is left.
pub const CLAIM_WINDOW_SECS: i64 = 30 * DAY_SECS;

/// Router configuration and accounting for one PREDICT market. 202 bytes.
#[account]
#[derive(InitSpace)]
pub struct FlumeConfig {
    /// May resolve the market. Set to the signer of `create_flume_market`.
    pub admin: Pubkey,
    /// The PREDICT `Market` account this config wraps.
    pub market: Pubkey,
    pub collateral_mint: Pubkey,
    /// Ed25519 key whose attestations `register_flume_pass` accepts.
    pub verifier_pubkey: [u8; 32],
    pub human_size_cap: u64,
    pub human_hourly_cap: u64,
    pub human_daily_bonus_cap: u64,
    pub human_cooldown_secs: i64,
    /// `creator_usdc` balance the router has accounted for.
    pub tracked_vault_balance: u64,
    /// USDC LPs can claim after resolution. Never decremented: every LP is
    /// paid its share of the same total; `ShieldSnapshot.paid` tracks the payouts.
    pub lp_shield_pool: u64,
    /// USDC available to fund entry boosts.
    pub human_rebate_surplus: u64,
    /// 15% of public-channel surcharges not yet paid out by `withdraw_treasury`.
    pub protocol_treasury_accrued: u64,
    pub authority_bump: u8,
    pub bump: u8,
}

/// One per human, seeded by the World ID nullifier. 165 bytes.
/// `bound_wallet` sits at byte 40: the client finds a wallet's pass by `memcmp` there.
#[account]
#[derive(InitSpace)]
pub struct FlumePass {
    pub nullifier_hash: [u8; 32],
    pub bound_wallet: Pubkey,
    /// `Pubkey::default()` when no rebind is pending.
    pub pending_wallet: Pubkey,
    pub rebind_unlock_ts: i64,
    pub last_trade_ts: i64,
    pub hour_window_start: i64,
    pub hour_window_volume: u64,
    pub day_window_start: i64,
    pub day_bonus_claimed: u64,
    pub total_trades: u32,
    pub total_fees_saved: u64,
    pub bump: u8,
}

/// Per-market counters, plus the last price and slot the surcharge is measured from. 99 bytes.
#[account]
#[derive(InitSpace)]
pub struct FlumeTelemetry {
    pub market: Pubkey,
    pub human_volume_usdc: u64,
    pub public_volume_usdc: u64,
    pub human_tx_count: u64,
    pub public_tx_count: u64,
    pub bypass_bot_fees_captured: u64,
    pub total_human_rebates_paid: u64,
    pub last_yes_price_bps: u16,
    pub last_update_slot: u64,
    pub bump: u8,
}

/// Exists once an LP has claimed its LP Shield share for a market. 9 bytes.
#[account]
#[derive(InitSpace)]
pub struct LpShieldClaimed {
    pub claimed: bool,
}

/// Taken by `resolve_market_admin`, one per market. LPs can withdraw from PREDICT
/// after resolution, which burns shares; dividing by the live total would let the
/// last claimants take more than the pool. 41 bytes.
#[account]
#[derive(InitSpace)]
pub struct ShieldSnapshot {
    /// PREDICT `total_lp_shares` at resolution.
    pub total_lp_shares: u128,
    /// LP Shield paid out so far; never more than `FlumeConfig.lp_shield_pool`.
    pub paid: u64,
    pub resolved_ts: i64,
    pub bump: u8,
}

const _: () = {
    assert!(8 + FlumeConfig::INIT_SPACE == 202);
    assert!(8 + FlumePass::INIT_SPACE == 165);
    assert!(8 + FlumeTelemetry::INIT_SPACE == 99);
    assert!(8 + LpShieldClaimed::INIT_SPACE == 9);
    assert!(8 + ShieldSnapshot::INIT_SPACE == 41);
};

#[error_code]
pub enum FlumeError {
    #[msg("Invalid or malformed Ed25519 verification instruction")]
    InvalidEd25519Ix, // 6000
    #[msg("World ID attestation signature or payload mismatch")]
    InvalidAttestation, // 6001
    #[msg("World ID attestation has expired")]
    AttestationExpired, // 6002
    #[msg("Flume rate-limit active: wait 20s between trades")]
    NullifierCooldownActive, // 6003
    #[msg("Signer does not match wallet bound to this World ID nullifier")]
    WalletMismatch, // 6004
    #[msg("Order exceeds $250 Flume retail size cap")]
    HumanSizeCapExceeded, // 6005
    #[msg("Order exceeds $1,000 Flume rolling hourly volume cap")]
    HourlyCapExceeded, // 6006
    #[msg("Market is not yet resolved on PREDICT pm-AMM")]
    MarketNotResolved, // 6007
    #[msg("Invalid PREDICT pm-AMM account owner or PDA derivation")]
    InvalidPredictAccount, // 6008
    #[msg("LP holds zero shares in this market")]
    ZeroLpShares, // 6009
    #[msg("Arithmetic overflow")]
    MathOverflow, // 6010
    #[msg("Rebind timelock (24h) has not elapsed")]
    RebindTimelockActive, // 6011
    #[msg("Unauthorized admin caller")]
    UnauthorizedAdmin, // 6012
    #[msg("LPs can still claim the LP Shield: the claim window has not closed")]
    ClaimWindowOpen, // 6013
}

// Events named in master pack 08 §3 for the indexer. Amounts are micro-USDC.

#[event]
pub struct HumanRegisteredEvent {
    pub nullifier_hash: [u8; 32],
    pub bound_wallet: Pubkey,
}

#[event]
pub struct HumanSwapEvent {
    pub market: Pubkey,
    pub trader: Pubkey,
    pub direction: u8,
    pub amount_in: u64,
    /// USDC the PREDICT fee was charged on: the input on a buy, the gross output on a sell.
    pub volume_usdc: u64,
    /// Creator fee returned plus boost.
    pub rebate: u64,
    pub boost: u64,
    pub yes_price_after_bps: u16,
}

#[event]
pub struct PublicSwapEvent {
    pub market: Pubkey,
    pub trader: Pubkey,
    pub direction: u8,
    pub amount_in: u64,
    pub volume_usdc: u64,
    pub surcharge_bps: u16,
    pub surcharge: u64,
    pub lp_shield_added: u64,
    pub yes_price_after_bps: u16,
}

#[event]
pub struct BypassFeesSyncedEvent {
    pub market: Pubkey,
    pub amount: u64,
    pub lp_shield_added: u64,
    pub surplus_added: u64,
}

#[event]
pub struct LpShieldClaimedEvent {
    pub market: Pubkey,
    pub lp_owner: Pubkey,
    pub payout: u64,
}

/// Not in the master pack. `protocol_treasury_accrued` returns to 0 on a
/// withdrawal, so this is the only record of what the treasury has earned in total.
#[event]
pub struct MarketClosedOutEvent {
    pub market: Pubkey,
    pub destination: Pubkey,
    /// Unclaimed LP Shield, unspent rebate surplus and treasury, all swept.
    pub amount: u64,
}

#[event]
pub struct TreasuryWithdrawnEvent {
    pub market: Pubkey,
    pub destination: Pubkey,
    pub amount: u64,
}
