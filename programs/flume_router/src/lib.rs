//! Flume router: two channels in front of one PREDICT pm-AMM pool.
//!
//! Spec: `flume-master-pack/04_SMART_CONTRACT_SPEC.md`. The account order of
//! `register_flume_pass`, `swap_verified`, `swap_public` and `claim_lp_shield`
//! is fixed by the web client (`apps/web/lib/flume/program.ts`); the fields of
//! their `Accounts` structs must stay in that order.

use anchor_lang::{prelude::*, system_program};
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked},
};

pub mod ed25519;
pub mod math;
pub mod predict;
pub mod state;

use math::{is_usdc_in, is_usdc_out};
use state::*;

declare_id!("98CrLggFSq6yXasvQp41dAFhS2hRbu8okcaPGq6xmQzX");

fn add(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b).ok_or_else(|| error!(FlumeError::MathOverflow))
}

/// Book USDC that reached the vault outside the router, which can only be the
/// creator fee of a direct PREDICT swap: 80% LP Shield, 20% human rebate
/// surplus. Runs first in every instruction that touches the vault, so no
/// later balance delta is mistaken for something else. Returns the amount booked.
fn sync_external_fees(config: &mut FlumeConfig, vault_amount: u64) -> Result<u64> {
    let delta = vault_amount.saturating_sub(config.tracked_vault_balance);
    if delta > 0 {
        let (shield, surplus) = math::split_creator_fee(delta);
        config.lp_shield_pool = add(config.lp_shield_pool, shield)?;
        config.human_rebate_surplus = add(config.human_rebate_surplus, surplus)?;
        config.tracked_vault_balance = vault_amount;
        emit!(BypassFeesSyncedEvent {
            market: config.market,
            amount: delta,
            lp_shield_added: shield,
            surplus_added: surplus,
        });
    }
    Ok(delta)
}

fn transfer_usdc<'info>(
    token_program: &Interface<'info, TokenInterface>,
    mint: &InterfaceAccount<'info, Mint>,
    from: AccountInfo<'info>,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    amount: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            token_program.key(),
            TransferChecked { from, mint: mint.to_account_info(), to, authority },
            signer_seeds,
        ),
        amount,
        mint.decimals,
    )
}

/// PREDICT `swap`'s accounts in PREDICT's order, then the program itself.
macro_rules! predict_swap_accounts {
    ($a:expr) => {
        [
            $a.trader.to_account_info(),
            $a.market.to_account_info(),
            $a.collateral_mint.to_account_info(),
            $a.yes_mint.to_account_info(),
            $a.no_mint.to_account_info(),
            $a.market_vault.to_account_info(),
            $a.trader_usdc.to_account_info(),
            $a.trader_yes.to_account_info(),
            $a.trader_no.to_account_info(),
            $a.dao_usdc.to_account_info(),
            $a.creator_usdc.to_account_info(),
            $a.token_program.to_account_info(),
            $a.predict_program.to_account_info(),
        ]
    };
}

struct SwapResult {
    /// Creator fee PREDICT paid into the vault during this swap.
    earned_fee: u64,
    /// On a sell, the USDC the curve paid out before PREDICT's fee. 0 otherwise.
    usdc_out_gross: u64,
    yes_price_after_bps: u16,
}

/// Call PREDICT `swap` and measure what it did to the three USDC accounts.
/// The token accounts must be current (reloaded after any earlier transfer).
fn predict_swap<'info>(
    accounts: &[AccountInfo<'info>; 13],
    trader_usdc: &mut InterfaceAccount<'info, TokenAccount>,
    dao_usdc: &mut InterfaceAccount<'info, TokenAccount>,
    creator_usdc: &mut InterfaceAccount<'info, TokenAccount>,
    direction: u8,
    amount_in: u64,
    min_output: u64,
) -> Result<SwapResult> {
    let (trader_before, dao_before, creator_before) = (trader_usdc.amount, dao_usdc.amount, creator_usdc.amount);
    predict::swap(accounts, direction, amount_in, min_output)?;
    trader_usdc.reload()?;
    dao_usdc.reload()?;
    creator_usdc.reload()?;
    let earned_fee = creator_usdc.amount.saturating_sub(creator_before);
    let usdc_out_gross = if is_usdc_out(direction) {
        let received = trader_usdc.amount.saturating_sub(trader_before);
        add(add(received, earned_fee)?, dao_usdc.amount.saturating_sub(dao_before))?
    } else {
        0
    };
    let yes_price_after_bps = predict::read_market(&accounts[1])?.yes_price_bps();
    Ok(SwapResult { earned_fee, usdc_out_gross, yes_price_after_bps })
}

fn check_direction(direction: u8) -> Result<()> {
    if direction > 5 {
        return Err(ProgramError::InvalidInstructionData.into());
    }
    Ok(())
}

#[program]
pub mod flume_router {
    use super::*;

    /// Create a PREDICT market whose `authority` is this router's 0-byte PDA,
    /// so the creator half of every swap fee lands in the router's vault.
    ///
    /// Only the program's upgrade authority may call this. A FlumePass is
    /// global, and any market's `verifier_pubkey` can mint one, so letting
    /// anyone create a market would let anyone forge passes.
    pub fn create_flume_market(
        ctx: Context<CreateFlumeMarket>,
        market_id: u64,
        end_ts: i64,
        name: String,
        initial_price_bps: u16,
        verifier_pubkey: [u8; 32],
        seed_rent_lamports: u64,
    ) -> Result<()> {
        let a = ctx.accounts;
        let config_key = a.flume_config.key();
        let authority_seeds: &[&[u8]] = &[AUTHORITY_SEED, config_key.as_ref(), &[ctx.bumps.authority_signer]];

        // PREDICT charges its account rent to `authority` through the system
        // program, which only accepts a payer that carries no data.
        system_program::transfer(
            CpiContext::new(
                a.system_program.key(),
                system_program::Transfer { from: a.admin.to_account_info(), to: a.authority_signer.to_account_info() },
            ),
            seed_rent_lamports,
        )?;
        predict::initialize_market(
            &[
                a.authority_signer.to_account_info(),
                a.market.to_account_info(),
                a.collateral_mint.to_account_info(),
                a.yes_mint.to_account_info(),
                a.no_mint.to_account_info(),
                a.market_vault.to_account_info(),
                a.yes_metadata.to_account_info(),
                a.no_metadata.to_account_info(),
                a.token_metadata_program.to_account_info(),
                a.system_program.to_account_info(),
                a.token_program.to_account_info(),
                a.rent.to_account_info(),
                a.predict_program.to_account_info(),
            ],
            market_id,
            end_ts,
            &name,
            initial_price_bps,
            authority_seeds,
        )?;
        let market = predict::read_market(&a.market)?;
        require_keys_eq!(market.authority, a.authority_signer.key(), FlumeError::InvalidPredictAccount);

        a.flume_config.set_inner(FlumeConfig {
            admin: a.admin.key(),
            market: a.market.key(),
            collateral_mint: a.collateral_mint.key(),
            verifier_pubkey,
            human_size_cap: DEFAULT_HUMAN_SIZE_CAP,
            human_hourly_cap: DEFAULT_HUMAN_HOURLY_CAP,
            human_daily_bonus_cap: DEFAULT_HUMAN_DAILY_BONUS_CAP,
            human_cooldown_secs: DEFAULT_HUMAN_COOLDOWN_SECS,
            // Anything already in the vault is booked by the first sync.
            tracked_vault_balance: 0,
            lp_shield_pool: 0,
            human_rebate_surplus: 0,
            protocol_treasury_accrued: 0,
            authority_bump: ctx.bumps.authority_signer,
            bump: ctx.bumps.flume_config,
        });
        a.telemetry.set_inner(FlumeTelemetry {
            market: a.market.key(),
            human_volume_usdc: 0,
            public_volume_usdc: 0,
            human_tx_count: 0,
            public_tx_count: 0,
            bypass_bot_fees_captured: 0,
            total_human_rebates_paid: 0,
            last_yes_price_bps: initial_price_bps,
            last_update_slot: Clock::get()?.slot,
            bump: ctx.bumps.telemetry,
        });

        // Return what PREDICT did not spend. The PDA is left with 0 lamports and 0 bytes.
        let leftover = a.authority_signer.lamports();
        if leftover > 0 {
            system_program::transfer(
                CpiContext::new_with_signer(
                    a.system_program.key(),
                    system_program::Transfer {
                        from: a.authority_signer.to_account_info(),
                        to: a.admin.to_account_info(),
                    },
                    &[authority_seeds],
                ),
                leftover,
            )?;
        }
        Ok(())
    }

    /// Bind a World ID nullifier to `trader`, once. Must directly follow the
    /// Ed25519 instruction carrying the verifier's attestation.
    pub fn register_flume_pass(
        ctx: Context<RegisterFlumePass>,
        nullifier_hash: [u8; 32],
        expiry_ts: i64,
    ) -> Result<()> {
        let a = ctx.accounts;
        require!(Clock::get()?.unix_timestamp <= expiry_ts, FlumeError::AttestationExpired);
        let message = ed25519::attestation_message(ed25519::REGISTRATION_PREFIX, a.trader.key, &nullifier_hash, expiry_ts);
        ed25519::verify_ed25519_attestation(&a.ix_sysvar, &a.flume_config.verifier_pubkey, &message)?;

        a.flume_pass.set_inner(FlumePass {
            nullifier_hash,
            bound_wallet: a.trader.key(),
            pending_wallet: Pubkey::default(),
            rebind_unlock_ts: 0,
            last_trade_ts: 0,
            hour_window_start: 0,
            hour_window_volume: 0,
            day_window_start: 0,
            day_bonus_claimed: 0,
            total_trades: 0,
            total_fees_saved: 0,
            bump: ctx.bumps.flume_pass,
        });
        emit!(HumanRegisteredEvent { nullifier_hash, bound_wallet: a.trader.key() });
        Ok(())
    }

    /// Verified Channel: rate-limited per human, PREDICT's creator fee returned
    /// in the same transaction, plus a capped boost on entries.
    pub fn swap_verified(ctx: Context<SwapVerified>, direction: u8, amount_in: u64, min_output: u64) -> Result<()> {
        check_direction(direction)?;
        let clock = Clock::get()?;
        let now = clock.unix_timestamp;
        let a = ctx.accounts;
        let synced = sync_external_fees(&mut a.flume_config, a.creator_usdc.amount)?;

        let config = &a.flume_config;
        let pass = &a.flume_pass;
        require_keys_eq!(pass.bound_wallet, a.trader.key(), FlumeError::WalletMismatch);
        require!(
            now.saturating_sub(pass.last_trade_ts) >= config.human_cooldown_secs,
            FlumeError::NullifierCooldownActive
        );
        let usdc_in = is_usdc_in(direction);
        let hour_used = math::hour_volume_used(pass.hour_window_volume, pass.hour_window_start, now, HOUR_SECS);
        if usdc_in {
            require!(amount_in <= config.human_size_cap, FlumeError::HumanSizeCapExceeded);
            require!(
                hour_used.checked_add(amount_in).is_some_and(|v| v <= config.human_hourly_cap),
                FlumeError::HourlyCapExceeded
            );
        }

        let swap = predict_swap(
            &predict_swap_accounts!(a),
            &mut a.trader_usdc,
            &mut a.dao_usdc,
            &mut a.creator_usdc,
            direction,
            amount_in,
            min_output,
        )?;

        // The 1% creator fee always goes back, on both legs. The boost only tops
        // up entries, so a buy-then-sell round trip still pays the DAO's 1% twice.
        let bonus_used =
            if now.saturating_sub(pass.day_window_start) >= DAY_SECS { 0 } else { pass.day_bonus_claimed };
        let boost = if usdc_in {
            swap.earned_fee
                .min(config.human_daily_bonus_cap.saturating_sub(bonus_used))
                .min(config.human_rebate_surplus)
        } else {
            0
        };
        let rebate = add(swap.earned_fee, boost)?;
        if rebate > 0 {
            let config_key = a.flume_config.key();
            transfer_usdc(
                &a.token_program,
                &a.collateral_mint,
                a.creator_usdc.to_account_info(),
                a.trader_usdc.to_account_info(),
                a.authority_signer.to_account_info(),
                rebate,
                &[&[AUTHORITY_SEED, config_key.as_ref(), &[a.flume_config.authority_bump]]],
            )?;
            a.creator_usdc.reload()?;
        }

        let config = &mut a.flume_config;
        config.human_rebate_surplus -= boost;
        config.tracked_vault_balance = a.creator_usdc.amount;

        let pass = &mut a.flume_pass;
        if usdc_in {
            pass.hour_window_start = now;
            pass.hour_window_volume = hour_used + amount_in;
        }
        if now.saturating_sub(pass.day_window_start) >= DAY_SECS {
            pass.day_window_start = now;
        }
        pass.day_bonus_claimed = bonus_used + boost;
        pass.last_trade_ts = now;
        pass.total_trades = pass.total_trades.checked_add(1).ok_or(FlumeError::MathOverflow)?;
        pass.total_fees_saved = add(pass.total_fees_saved, rebate)?;

        let volume_usdc = if usdc_in { amount_in } else { swap.usdc_out_gross };
        let t = &mut a.telemetry;
        t.bypass_bot_fees_captured = add(t.bypass_bot_fees_captured, synced)?;
        t.human_volume_usdc = add(t.human_volume_usdc, volume_usdc)?;
        t.human_tx_count = add(t.human_tx_count, 1)?;
        t.total_human_rebates_paid = add(t.total_human_rebates_paid, rebate)?;
        t.last_yes_price_bps = swap.yes_price_after_bps;
        t.last_update_slot = clock.slot;

        emit!(HumanSwapEvent {
            market: a.market.key(),
            trader: a.trader.key(),
            direction,
            amount_in,
            volume_usdc,
            rebate,
            boost,
            yes_price_after_bps: swap.yes_price_after_bps,
        });
        Ok(())
    }

    /// Public Channel: open to anyone. A USDC buy that worsens the pool's skew
    /// pays a surcharge priced from how fast the price has been moving.
    ///
    /// `current_yes_bps` is the price the caller quoted at. The surcharge is
    /// priced from the pool's own reserves instead: a caller-supplied price
    /// would let a bot name 50% and pay nothing. `min_output` still bounds
    /// what the trader accepts if the price moved since the quote.
    #[allow(unused_variables)]
    pub fn swap_public(
        ctx: Context<SwapPublic>,
        direction: u8,
        amount_in: u64,
        min_output: u64,
        current_yes_bps: u16,
    ) -> Result<()> {
        check_direction(direction)?;
        let slot = Clock::get()?.slot;
        let a = ctx.accounts;
        let synced = sync_external_fees(&mut a.flume_config, a.creator_usdc.amount)?;

        let usdc_in = is_usdc_in(direction);
        let surcharge_bps = math::surcharge_bps(
            predict::read_market(&a.market)?.yes_price_bps(),
            a.telemetry.last_yes_price_bps,
            slot.saturating_sub(a.telemetry.last_update_slot),
            direction,
        );
        // surcharge_bps is 0 unless this is a USDC buy.
        let surcharge = (amount_in as u128 * surcharge_bps as u128 / math::BPS as u128) as u64;
        let (surcharge_shield, surcharge_treasury) = math::split_surcharge(surcharge);
        if surcharge > 0 {
            transfer_usdc(
                &a.token_program,
                &a.collateral_mint,
                a.trader_usdc.to_account_info(),
                a.creator_usdc.to_account_info(),
                a.trader.to_account_info(),
                surcharge,
                &[],
            )?;
            a.trader_usdc.reload()?;
            a.creator_usdc.reload()?;
        }

        let swap = predict_swap(
            &predict_swap_accounts!(a),
            &mut a.trader_usdc,
            &mut a.dao_usdc,
            &mut a.creator_usdc,
            direction,
            amount_in - surcharge,
            min_output,
        )?;

        let (fee_shield, fee_surplus) = math::split_creator_fee(swap.earned_fee);
        let lp_shield_added = add(surcharge_shield, fee_shield)?;
        let config = &mut a.flume_config;
        config.lp_shield_pool = add(config.lp_shield_pool, lp_shield_added)?;
        config.protocol_treasury_accrued = add(config.protocol_treasury_accrued, surcharge_treasury)?;
        config.human_rebate_surplus = add(config.human_rebate_surplus, fee_surplus)?;
        config.tracked_vault_balance = a.creator_usdc.amount;

        let volume_usdc = if usdc_in { amount_in } else { swap.usdc_out_gross };
        let t = &mut a.telemetry;
        t.bypass_bot_fees_captured = add(t.bypass_bot_fees_captured, synced)?;
        t.public_volume_usdc = add(t.public_volume_usdc, volume_usdc)?;
        t.public_tx_count = add(t.public_tx_count, 1)?;
        t.last_yes_price_bps = swap.yes_price_after_bps;
        t.last_update_slot = slot;

        emit!(PublicSwapEvent {
            market: a.market.key(),
            trader: a.trader.key(),
            direction,
            amount_in,
            volume_usdc,
            surcharge_bps: surcharge_bps as u16,
            surcharge,
            lp_shield_added,
            yes_price_after_bps: swap.yes_price_after_bps,
        });
        Ok(())
    }

    /// Resolve the PREDICT market as its authority. `winning_side`: 1 = YES, 2 = NO.
    pub fn resolve_market_admin(ctx: Context<ResolveMarketAdmin>, winning_side: u8) -> Result<()> {
        let side = match winning_side {
            1 => 0,
            2 => 1,
            _ => return Err(ProgramError::InvalidInstructionData.into()),
        };
        let a = ctx.accounts;
        let synced = sync_external_fees(&mut a.flume_config, a.creator_usdc.amount)?;
        a.telemetry.bypass_bot_fees_captured = add(a.telemetry.bypass_bot_fees_captured, synced)?;

        let config_key = a.flume_config.key();
        predict::resolve_market(
            &[a.authority_signer.to_account_info(), a.market.to_account_info(), a.predict_program.to_account_info()],
            side,
            &[AUTHORITY_SEED, config_key.as_ref(), &[a.flume_config.authority_bump]],
        )?;

        let market = predict::read_market(&a.market)?;
        a.snapshot.total_lp_shares = market.total_lp_shares;
        a.snapshot.paid = 0;
        a.snapshot.resolved_ts = Clock::get()?.unix_timestamp;
        a.snapshot.bump = ctx.bumps.snapshot;
        Ok(())
    }

    /// Pay an LP its share of the LP Shield pool, once, after resolution:
    /// `lp_shield_pool * lp_shares / total_lp_shares at resolution`, and never
    /// more in total than the pool.
    pub fn claim_lp_shield(ctx: Context<ClaimLpShield>) -> Result<()> {
        let a = ctx.accounts;
        // No telemetry account in this instruction (the client does not send
        // one), so a late arrival is booked to the pools but not to the counter.
        sync_external_fees(&mut a.flume_config, a.creator_usdc.amount)?;

        let lp_shares = predict::read_lp_shares(&a.lp_position, a.market.key, a.lp_owner.key)?;

        // Shares are fixed-point. Dropping 32 fractional bits keeps the product
        // with a u64 pool inside a u128 for any real pool. The share count can
        // only have shrunk since resolution (withdrawals burn shares), and the
        // running total caps what a late deposit could add.
        let lp_scaled = lp_shares >> 32;
        let total_scaled = a.snapshot.total_lp_shares >> 32;
        require!(lp_scaled > 0 && total_scaled > 0, FlumeError::ZeroLpShares);
        let share = (a.flume_config.lp_shield_pool as u128)
            .checked_mul(lp_scaled)
            .and_then(|v| v.checked_div(total_scaled))
            .and_then(|v| u64::try_from(v).ok())
            .ok_or(FlumeError::MathOverflow)?;
        let payout = share.min(a.flume_config.lp_shield_pool.saturating_sub(a.snapshot.paid));
        a.snapshot.paid = add(a.snapshot.paid, payout)?;

        if payout > 0 {
            let config_key = a.flume_config.key();
            transfer_usdc(
                &a.token_program,
                &a.collateral_mint,
                a.creator_usdc.to_account_info(),
                a.lp_owner_usdc.to_account_info(),
                a.authority_signer.to_account_info(),
                payout,
                &[&[AUTHORITY_SEED, config_key.as_ref(), &[a.flume_config.authority_bump]]],
            )?;
            a.creator_usdc.reload()?;
        }
        a.flume_config.tracked_vault_balance = a.creator_usdc.amount;
        a.claimed.claimed = true;

        emit!(LpShieldClaimedEvent { market: a.market.key(), lp_owner: a.lp_owner.key(), payout });
        Ok(())
    }

    /// Start moving a FlumePass to `new_wallet`. Needs a fresh attestation
    /// binding this nullifier to the new wallet, and takes effect 24 hours
    /// later through `finalize_rebind`. A new request replaces a pending one.
    /// The attestation carries `REBIND_PREFIX`, so a registration attestation
    /// cannot start a rebind.
    pub fn request_rebind(ctx: Context<RequestRebind>, expiry_ts: i64) -> Result<()> {
        let a = ctx.accounts;
        let now = Clock::get()?.unix_timestamp;
        require!(now <= expiry_ts, FlumeError::AttestationExpired);
        let message =
            ed25519::attestation_message(ed25519::REBIND_PREFIX, a.new_wallet.key, &a.flume_pass.nullifier_hash, expiry_ts);
        ed25519::verify_ed25519_attestation(&a.ix_sysvar, &a.flume_config.verifier_pubkey, &message)?;

        a.flume_pass.pending_wallet = a.new_wallet.key();
        a.flume_pass.rebind_unlock_ts = now + REBIND_TIMELOCK_SECS;
        Ok(())
    }

    /// Complete a rebind once its timelock has passed. Signed by the pending wallet.
    pub fn finalize_rebind(ctx: Context<FinalizeRebind>) -> Result<()> {
        let pass = &mut ctx.accounts.flume_pass;
        require_keys_eq!(pass.pending_wallet, ctx.accounts.new_wallet.key(), FlumeError::WalletMismatch);
        require!(Clock::get()?.unix_timestamp >= pass.rebind_unlock_ts, FlumeError::RebindTimelockActive);
        pass.bound_wallet = pass.pending_wallet;
        pass.pending_wallet = Pubkey::default();
        pass.rebind_unlock_ts = 0;
        Ok(())
    }

    /// Add USDC to a market's human rebate surplus, all of it. A plain token
    /// transfer into the vault would be booked 80/20 like a bypass fee instead.
    pub fn fund_rebate_surplus(ctx: Context<FundRebateSurplus>, amount: u64) -> Result<()> {
        let a = ctx.accounts;
        let synced = sync_external_fees(&mut a.flume_config, a.creator_usdc.amount)?;
        a.telemetry.bypass_bot_fees_captured = add(a.telemetry.bypass_bot_fees_captured, synced)?;
        a.flume_config.human_rebate_surplus = add(a.flume_config.human_rebate_surplus, amount)?;

        transfer_usdc(
            &a.token_program,
            &a.collateral_mint,
            a.funder_usdc.to_account_info(),
            a.creator_usdc.to_account_info(),
            a.funder.to_account_info(),
            amount,
            &[],
        )?;
        a.creator_usdc.reload()?;
        a.flume_config.tracked_vault_balance = a.creator_usdc.amount;
        Ok(())
    }

    /// Move fees that a direct PREDICT swap paid into a token account the
    /// authority PDA owns other than its vault. PREDICT only checks that
    /// `creator_usdc` belongs to the market authority, so a bot can name a
    /// second account the router never reads; measured against PREDICT's own
    /// program. Not in the master pack. Permissionless: it can only move this
    /// market's collateral from the PDA's own account into the PDA's vault,
    /// where it is booked like any bypass fee, 80% LP Shield and 20% surplus.
    pub fn sweep_stray_fees(ctx: Context<SweepStrayFees>) -> Result<()> {
        let a = ctx.accounts;
        let synced = sync_external_fees(&mut a.flume_config, a.creator_usdc.amount)?;
        a.telemetry.bypass_bot_fees_captured = add(a.telemetry.bypass_bot_fees_captured, synced)?;

        let amount = a.stray_usdc.amount;
        if amount > 0 {
            let config_key = a.flume_config.key();
            transfer_usdc(
                &a.token_program,
                &a.collateral_mint,
                a.stray_usdc.to_account_info(),
                a.creator_usdc.to_account_info(),
                a.authority_signer.to_account_info(),
                amount,
                &[&[AUTHORITY_SEED, config_key.as_ref(), &[a.flume_config.authority_bump]]],
            )?;
            a.creator_usdc.reload()?;
            let swept = sync_external_fees(&mut a.flume_config, a.creator_usdc.amount)?;
            a.telemetry.bypass_bot_fees_captured = add(a.telemetry.bypass_bot_fees_captured, swept)?;
        }
        Ok(())
    }

    /// Once the claim window after resolution has closed, sweep everything left in
    /// the vault (unclaimed LP Shield, unspent rebate surplus, treasury) to
    /// `destination_usdc`. Admin only. Without it, a resolved market's surplus
    /// would be stuck: nothing can spend it once PREDICT stops taking swaps.
    pub fn close_out_market(ctx: Context<CloseOutMarket>) -> Result<()> {
        let a = ctx.accounts;
        require!(
            Clock::get()?.unix_timestamp >= a.snapshot.resolved_ts + CLAIM_WINDOW_SECS,
            FlumeError::ClaimWindowOpen
        );
        sync_external_fees(&mut a.flume_config, a.creator_usdc.amount)?;
        let amount = a.creator_usdc.amount;
        let config_key = a.flume_config.key();
        transfer_usdc(
            &a.token_program,
            &a.collateral_mint,
            a.creator_usdc.to_account_info(),
            a.destination_usdc.to_account_info(),
            a.authority_signer.to_account_info(),
            amount,
            &[&[AUTHORITY_SEED, config_key.as_ref(), &[a.flume_config.authority_bump]]],
        )?;
        a.snapshot.paid = a.flume_config.lp_shield_pool;
        a.flume_config.human_rebate_surplus = 0;
        a.flume_config.protocol_treasury_accrued = 0;
        a.flume_config.tracked_vault_balance = 0;
        emit!(MarketClosedOutEvent { market: a.flume_config.market, destination: a.destination_usdc.key(), amount });
        Ok(())
    }

    /// Pay the whole protocol treasury to `destination_usdc`. Admin only.
    /// The LP Shield pool and the rebate surplus stay in the vault.
    pub fn withdraw_treasury(ctx: Context<WithdrawTreasury>) -> Result<()> {
        let a = ctx.accounts;
        let synced = sync_external_fees(&mut a.flume_config, a.creator_usdc.amount)?;
        a.telemetry.bypass_bot_fees_captured = add(a.telemetry.bypass_bot_fees_captured, synced)?;

        let amount = a.flume_config.protocol_treasury_accrued;
        a.flume_config.protocol_treasury_accrued = 0;
        let config_key = a.flume_config.key();
        transfer_usdc(
            &a.token_program,
            &a.collateral_mint,
            a.creator_usdc.to_account_info(),
            a.destination_usdc.to_account_info(),
            a.authority_signer.to_account_info(),
            amount,
            &[&[AUTHORITY_SEED, config_key.as_ref(), &[a.flume_config.authority_bump]]],
        )?;
        a.creator_usdc.reload()?;
        a.flume_config.tracked_vault_balance = a.creator_usdc.amount;

        emit!(TreasuryWithdrawnEvent {
            market: a.flume_config.market,
            destination: a.destination_usdc.key(),
            amount,
        });
        Ok(())
    }
}

#[derive(Accounts)]
pub struct CreateFlumeMarket<'info> {
    /// Pays every rent in this instruction and becomes `FlumeConfig.admin`.
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + FlumeConfig::INIT_SPACE,
        seeds = [CONFIG_SEED, market.key().as_ref()],
        bump
    )]
    pub flume_config: Box<Account<'info, FlumeConfig>>,
    /// CHECK: this program's PDA. Never holds data: it only signs for PREDICT and owns the vault.
    #[account(mut, seeds = [AUTHORITY_SEED, flume_config.key().as_ref()], bump)]
    pub authority_signer: UncheckedAccount<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + FlumeTelemetry::INIT_SPACE,
        seeds = [TELEMETRY_SEED, market.key().as_ref()],
        bump
    )]
    pub telemetry: Box<Account<'info, FlumeTelemetry>>,
    /// CHECK: created by PREDICT in this instruction, then read back and checked.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    pub collateral_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: created and validated by PREDICT.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: created and validated by PREDICT.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: created and validated by PREDICT.
    #[account(mut)]
    pub market_vault: UncheckedAccount<'info>,
    /// CHECK: created and validated by PREDICT.
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,
    /// CHECK: created and validated by PREDICT.
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,
    /// The router's fee vault. `init_if_needed`: anyone can create an
    /// associated token account, so one made in advance must not block creation.
    #[account(
        init_if_needed,
        payer = admin,
        associated_token::mint = collateral_mint,
        associated_token::authority = authority_signer,
        associated_token::token_program = token_program
    )]
    pub creator_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: address-checked.
    #[account(address = PREDICT_PROGRAM_ID)]
    pub predict_program: UncheckedAccount<'info>,
    /// CHECK: validated by PREDICT.
    pub token_metadata_program: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ FlumeError::UnauthorizedAdmin)]
    pub program: Program<'info, program::FlumeRouter>,
    #[account(constraint = program_data.upgrade_authority_address == Some(admin.key()) @ FlumeError::UnauthorizedAdmin)]
    pub program_data: Account<'info, ProgramData>,
}

#[derive(Accounts)]
#[instruction(nullifier_hash: [u8; 32])]
pub struct RegisterFlumePass<'info> {
    /// The relayer, or the trader paying their own rent.
    #[account(mut)]
    pub payer: Signer<'info>,
    pub trader: Signer<'info>,
    pub flume_config: Account<'info, FlumeConfig>,
    #[account(
        init,
        payer = payer,
        space = 8 + FlumePass::INIT_SPACE,
        seeds = [PASS_SEED, nullifier_hash.as_ref()],
        bump
    )]
    pub flume_pass: Account<'info, FlumePass>,
    /// CHECK: address-checked.
    #[account(address = solana_instructions_sysvar::ID)]
    pub ix_sysvar: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SwapVerified<'info> {
    #[account(mut)]
    pub trader: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED, market.key().as_ref()],
        bump = flume_config.bump,
        has_one = collateral_mint
    )]
    pub flume_config: Box<Account<'info, FlumeConfig>>,
    /// CHECK: this program's 0-byte PDA; signs the rebate.
    #[account(seeds = [AUTHORITY_SEED, flume_config.key().as_ref()], bump = flume_config.authority_bump)]
    pub authority_signer: UncheckedAccount<'info>,
    #[account(mut, seeds = [TELEMETRY_SEED, market.key().as_ref()], bump = telemetry.bump)]
    pub telemetry: Box<Account<'info, FlumeTelemetry>>,
    #[account(mut)]
    pub flume_pass: Box<Account<'info, FlumePass>>,
    /// CHECK: tied to `flume_config` by its seeds; owner and layout checked when read.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    pub collateral_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: validated by PREDICT.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: validated by PREDICT.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: validated by PREDICT.
    #[account(mut)]
    pub market_vault: UncheckedAccount<'info>,
    #[account(mut, token::mint = collateral_mint)]
    pub trader_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: validated by PREDICT.
    #[account(mut)]
    pub trader_yes: UncheckedAccount<'info>,
    /// CHECK: validated by PREDICT.
    #[account(mut)]
    pub trader_no: UncheckedAccount<'info>,
    /// PREDICT validates the address; read here only to measure its fee.
    #[account(mut)]
    pub dao_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        associated_token::mint = collateral_mint,
        associated_token::authority = authority_signer,
        associated_token::token_program = token_program
    )]
    pub creator_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: address-checked.
    #[account(address = PREDICT_PROGRAM_ID)]
    pub predict_program: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// `SwapVerified` without the pass.
#[derive(Accounts)]
pub struct SwapPublic<'info> {
    #[account(mut)]
    pub trader: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED, market.key().as_ref()],
        bump = flume_config.bump,
        has_one = collateral_mint
    )]
    pub flume_config: Box<Account<'info, FlumeConfig>>,
    /// CHECK: this program's 0-byte PDA.
    #[account(seeds = [AUTHORITY_SEED, flume_config.key().as_ref()], bump = flume_config.authority_bump)]
    pub authority_signer: UncheckedAccount<'info>,
    #[account(mut, seeds = [TELEMETRY_SEED, market.key().as_ref()], bump = telemetry.bump)]
    pub telemetry: Box<Account<'info, FlumeTelemetry>>,
    /// CHECK: tied to `flume_config` by its seeds; owner and layout checked when read.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    pub collateral_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: validated by PREDICT.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: validated by PREDICT.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: validated by PREDICT.
    #[account(mut)]
    pub market_vault: UncheckedAccount<'info>,
    #[account(mut, token::mint = collateral_mint)]
    pub trader_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: validated by PREDICT.
    #[account(mut)]
    pub trader_yes: UncheckedAccount<'info>,
    /// CHECK: validated by PREDICT.
    #[account(mut)]
    pub trader_no: UncheckedAccount<'info>,
    /// PREDICT validates the address; read here only to measure its fee.
    #[account(mut)]
    pub dao_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        associated_token::mint = collateral_mint,
        associated_token::authority = authority_signer,
        associated_token::token_program = token_program
    )]
    pub creator_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: address-checked.
    #[account(address = PREDICT_PROGRAM_ID)]
    pub predict_program: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct ResolveMarketAdmin<'info> {
    /// Pays the snapshot's rent.
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED, market.key().as_ref()],
        bump = flume_config.bump,
        has_one = admin @ FlumeError::UnauthorizedAdmin,
        has_one = collateral_mint
    )]
    pub flume_config: Box<Account<'info, FlumeConfig>>,
    /// CHECK: this program's 0-byte PDA; signs the resolution.
    #[account(seeds = [AUTHORITY_SEED, flume_config.key().as_ref()], bump = flume_config.authority_bump)]
    pub authority_signer: UncheckedAccount<'info>,
    #[account(mut, seeds = [TELEMETRY_SEED, market.key().as_ref()], bump = telemetry.bump)]
    pub telemetry: Box<Account<'info, FlumeTelemetry>>,
    /// CHECK: tied to `flume_config` by its seeds; validated by PREDICT.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    pub collateral_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        associated_token::mint = collateral_mint,
        associated_token::authority = authority_signer,
        associated_token::token_program = token_program
    )]
    pub creator_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: address-checked.
    #[account(address = PREDICT_PROGRAM_ID)]
    pub predict_program: UncheckedAccount<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + ShieldSnapshot::INIT_SPACE,
        seeds = [SHIELD_SEED, flume_config.key().as_ref()],
        bump
    )]
    pub snapshot: Box<Account<'info, ShieldSnapshot>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimLpShield<'info> {
    #[account(mut)]
    pub lp_owner: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED, market.key().as_ref()],
        bump = flume_config.bump,
        has_one = collateral_mint
    )]
    pub flume_config: Box<Account<'info, FlumeConfig>>,
    /// CHECK: this program's 0-byte PDA; signs the payout.
    #[account(seeds = [AUTHORITY_SEED, flume_config.key().as_ref()], bump = flume_config.authority_bump)]
    pub authority_signer: UncheckedAccount<'info>,
    /// CHECK: tied to `flume_config` by its seeds; owner and layout checked when read.
    pub market: UncheckedAccount<'info>,
    pub collateral_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: owner, PDA derivation and layout checked when read.
    pub lp_position: UncheckedAccount<'info>,
    /// Exists once the market is resolved.
    #[account(mut, seeds = [SHIELD_SEED, flume_config.key().as_ref()], bump = snapshot.bump)]
    pub snapshot: Box<Account<'info, ShieldSnapshot>>,
    /// Creating this is what stops a second claim.
    #[account(
        init,
        payer = lp_owner,
        space = 8 + LpShieldClaimed::INIT_SPACE,
        seeds = [CLAIMED_SEED, market.key().as_ref(), lp_owner.key().as_ref()],
        bump
    )]
    pub claimed: Account<'info, LpShieldClaimed>,
    #[account(
        mut,
        associated_token::mint = collateral_mint,
        associated_token::authority = authority_signer,
        associated_token::token_program = token_program
    )]
    pub creator_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = collateral_mint)]
    pub lp_owner_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RequestRebind<'info> {
    pub new_wallet: Signer<'info>,
    pub flume_config: Account<'info, FlumeConfig>,
    #[account(mut)]
    pub flume_pass: Account<'info, FlumePass>,
    /// CHECK: address-checked.
    #[account(address = solana_instructions_sysvar::ID)]
    pub ix_sysvar: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct FinalizeRebind<'info> {
    pub new_wallet: Signer<'info>,
    #[account(mut)]
    pub flume_pass: Account<'info, FlumePass>,
}

#[derive(Accounts)]
pub struct FundRebateSurplus<'info> {
    pub funder: Signer<'info>,
    #[account(mut, has_one = collateral_mint)]
    pub flume_config: Box<Account<'info, FlumeConfig>>,
    /// CHECK: this program's 0-byte PDA.
    #[account(seeds = [AUTHORITY_SEED, flume_config.key().as_ref()], bump = flume_config.authority_bump)]
    pub authority_signer: UncheckedAccount<'info>,
    #[account(mut, seeds = [TELEMETRY_SEED, flume_config.market.as_ref()], bump = telemetry.bump)]
    pub telemetry: Box<Account<'info, FlumeTelemetry>>,
    pub collateral_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = collateral_mint)]
    pub funder_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        associated_token::mint = collateral_mint,
        associated_token::authority = authority_signer,
        associated_token::token_program = token_program
    )]
    pub creator_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct SweepStrayFees<'info> {
    #[account(mut, has_one = collateral_mint)]
    pub flume_config: Box<Account<'info, FlumeConfig>>,
    /// CHECK: this program's 0-byte PDA; signs the sweep.
    #[account(seeds = [AUTHORITY_SEED, flume_config.key().as_ref()], bump = flume_config.authority_bump)]
    pub authority_signer: UncheckedAccount<'info>,
    #[account(mut, seeds = [TELEMETRY_SEED, flume_config.market.as_ref()], bump = telemetry.bump)]
    pub telemetry: Box<Account<'info, FlumeTelemetry>>,
    pub collateral_mint: Box<InterfaceAccount<'info, Mint>>,
    /// Any account of the collateral mint that the authority PDA owns. Naming
    /// the vault itself fails Anchor's duplicate-mutable-account check (2040).
    #[account(mut, token::mint = collateral_mint, token::authority = authority_signer, token::token_program = token_program)]
    pub stray_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        associated_token::mint = collateral_mint,
        associated_token::authority = authority_signer,
        associated_token::token_program = token_program
    )]
    pub creator_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct CloseOutMarket<'info> {
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin @ FlumeError::UnauthorizedAdmin, has_one = collateral_mint)]
    pub flume_config: Box<Account<'info, FlumeConfig>>,
    /// CHECK: this program's 0-byte PDA; signs the payout.
    #[account(seeds = [AUTHORITY_SEED, flume_config.key().as_ref()], bump = flume_config.authority_bump)]
    pub authority_signer: UncheckedAccount<'info>,
    #[account(mut, seeds = [SHIELD_SEED, flume_config.key().as_ref()], bump = snapshot.bump)]
    pub snapshot: Box<Account<'info, ShieldSnapshot>>,
    pub collateral_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        associated_token::mint = collateral_mint,
        associated_token::authority = authority_signer,
        associated_token::token_program = token_program
    )]
    pub creator_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Not the vault itself: Anchor rejects the same account passed twice as writable.
    #[account(mut, token::mint = collateral_mint)]
    pub destination_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct WithdrawTreasury<'info> {
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin @ FlumeError::UnauthorizedAdmin, has_one = collateral_mint)]
    pub flume_config: Box<Account<'info, FlumeConfig>>,
    /// CHECK: this program's 0-byte PDA; signs the payout.
    #[account(seeds = [AUTHORITY_SEED, flume_config.key().as_ref()], bump = flume_config.authority_bump)]
    pub authority_signer: UncheckedAccount<'info>,
    #[account(mut, seeds = [TELEMETRY_SEED, flume_config.market.as_ref()], bump = telemetry.bump)]
    pub telemetry: Box<Account<'info, FlumeTelemetry>>,
    pub collateral_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        associated_token::mint = collateral_mint,
        associated_token::authority = authority_signer,
        associated_token::token_program = token_program
    )]
    pub creator_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Any account of the collateral mint the admin names. Not the vault, which
    /// would zero the treasury and leave the USDC unbooked: Anchor rejects the
    /// same account passed twice as writable (ConstraintDuplicateMutableAccount).
    #[account(mut, token::mint = collateral_mint)]
    pub destination_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}
