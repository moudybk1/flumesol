//! Test-only stand-in for PREDICT pm-AMM. Never deploy this.
//!
//! It has PREDICT's program id, instruction names, account order, account
//! layouts and fee rule (2% of the USDC leg, half to the DAO and half to
//! `market.authority`), so the router can be exercised without the real
//! program. It does NOT have PREDICT's curve: a buy mints one token per USDC
//! and a sell pays 0.5 USDC per token. Tests that need a particular price
//! write the reserves into the `Market` account directly.
//!
//! `tests/router.test.ts` compares this interface with PREDICT's published
//! IDL, field by field, so it cannot drift from the real one unnoticed.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, Transfer};

declare_id!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");

/// Size of a current PREDICT `Market` account. The fields below fill 429 bytes.
pub const MARKET_SPACE: usize = 443;
pub const SWAP_FEE_BPS: u64 = 200;
/// Fixed-point scale of reserves and LP shares.
const FRAC: u32 = 48;

#[program]
pub mod mock_predict {
    use super::*;

    pub fn initialize_market(
        ctx: Context<InitializeMarket>,
        market_id: u64,
        end_ts: i64,
        name: String,
        initial_price_bps: u16,
    ) -> Result<()> {
        require!(!name.is_empty() && name.len() <= 64, PredictError::InvalidName);
        require!(initial_price_bps > 0 && initial_price_bps < 10_000, PredictError::InvalidPrice);
        let now = Clock::get()?.unix_timestamp;
        require!(end_ts > now, PredictError::InvalidDuration);
        let mut name_bytes = [0u8; 64];
        name_bytes[..name.len()].copy_from_slice(name.as_bytes());
        let m = &mut ctx.accounts.market;
        m.authority = ctx.accounts.authority.key();
        m.market_id = market_id;
        m.collateral_mint = ctx.accounts.collateral_mint.key();
        m.yes_mint = ctx.accounts.yes_mint.key();
        m.no_mint = ctx.accounts.no_mint.key();
        m.vault = ctx.accounts.vault.key();
        m.start_ts = now;
        m.end_ts = end_ts;
        m.last_accrual_ts = now;
        m.bump = ctx.bumps.market;
        m.name = name_bytes;
        m.initial_price_bps = initial_price_bps;
        Ok(())
    }

    pub fn deposit_liquidity(ctx: Context<DepositLiquidity>, amount: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(!a.market.resolved, PredictError::MarketAlreadyResolved);
        require!(amount > 0, PredictError::InvalidBudget);
        token::transfer(
            CpiContext::new(
                a.token_program.key(),
                Transfer {
                    from: a.user_collateral.to_account_info(),
                    to: a.vault.to_account_info(),
                    authority: a.signer.to_account_info(),
                },
            ),
            amount,
        )?;
        let shares = (amount as u128) << FRAC;
        a.lp_position.owner = a.signer.key();
        a.lp_position.market = a.market.key();
        a.lp_position.shares += shares;
        a.lp_position.collateral_deposited += amount;
        a.lp_position.bump = ctx.bumps.lp_position;
        a.market.total_lp_shares += shares;
        Ok(())
    }

    pub fn swap<'info>(
        ctx: Context<'info, Swap<'info>>,
        direction: SwapDirection,
        amount_in: u64,
        min_output: u64,
    ) -> Result<()> {
        let a = ctx.accounts;
        require!(!a.market.resolved, PredictError::MarketAlreadyResolved);
        require!(Clock::get()?.unix_timestamp < a.market.end_ts, PredictError::MarketExpired);
        if let Some(creator) = &a.creator_usdc {
            require_keys_eq!(creator.owner, a.market.authority, PredictError::Unauthorized);
        }
        let market_id = a.market.market_id.to_le_bytes();
        let market_seeds: &[&[u8]] = &[b"market", &market_id, &[a.market.bump]];
        let token_program = a.token_program.key();
        let moved = (amount_in as u128) << FRAC;

        // Fee on a USDC amount: (dao share, creator share). With no creator account, the DAO takes it all.
        let fee_split = |usdc: u64| {
            let fee = usdc * SWAP_FEE_BPS / 10_000;
            let creator = if a.creator_usdc.is_some() { fee / 2 } else { 0 };
            (fee - creator, creator)
        };
        // Fee destinations and the amount each receives.
        let pay_fees = |from: AccountInfo<'info>,
                        authority: AccountInfo<'info>,
                        dao: u64,
                        creator: u64,
                        seeds: &[&[&[u8]]]|
         -> Result<()> {
            token::transfer(
                CpiContext::new_with_signer(
                    token_program,
                    Transfer { from: from.clone(), to: a.dao_usdc.to_account_info(), authority: authority.clone() },
                    seeds,
                ),
                dao,
            )?;
            if let Some(creator_usdc) = &a.creator_usdc {
                token::transfer(
                    CpiContext::new_with_signer(
                        token_program,
                        Transfer { from, to: creator_usdc.to_account_info(), authority },
                        seeds,
                    ),
                    creator,
                )?;
            }
            Ok(())
        };
        let mint_to = |mint: &Account<'info, Mint>, to: &Account<'info, TokenAccount>, amount: u64| {
            token::mint_to(
                CpiContext::new_with_signer(
                    token_program,
                    MintTo {
                        mint: mint.to_account_info(),
                        to: to.to_account_info(),
                        authority: a.market.to_account_info(),
                    },
                    &[market_seeds],
                ),
                amount,
            )
        };
        let burn = |mint: &Account<'info, Mint>, from: &Account<'info, TokenAccount>, amount: u64| {
            token::burn(
                CpiContext::new(
                    token_program,
                    Burn {
                        mint: mint.to_account_info(),
                        from: from.to_account_info(),
                        authority: a.signer.to_account_info(),
                    },
                ),
                amount,
            )
        };

        let (reserve_yes_up, reserve_no_up);
        match direction {
            SwapDirection::UsdcToYes | SwapDirection::UsdcToNo => {
                let buy_yes = matches!(direction, SwapDirection::UsdcToYes);
                let (dao, creator) = fee_split(amount_in);
                let net = amount_in - dao - creator;
                require!(net >= min_output, PredictError::SlippageExceeded);
                let user = a.user_collateral.to_account_info();
                token::transfer(
                    CpiContext::new(
                        token_program,
                        Transfer {
                            from: user.clone(),
                            to: a.vault.to_account_info(),
                            authority: a.signer.to_account_info(),
                        },
                    ),
                    net,
                )?;
                pay_fees(user, a.signer.to_account_info(), dao, creator, &[])?;
                if buy_yes {
                    mint_to(&a.yes_mint, &a.user_yes, net)?;
                } else {
                    mint_to(&a.no_mint, &a.user_no, net)?;
                }
                // Buying YES leaves more NO in the pool, which raises the YES price.
                let net = (net as u128) << FRAC;
                (reserve_yes_up, reserve_no_up) = if buy_yes { (0, net) } else { (net, 0) };
            }
            SwapDirection::YesToUsdc | SwapDirection::NoToUsdc => {
                let sell_yes = matches!(direction, SwapDirection::YesToUsdc);
                let gross = amount_in / 2;
                let (dao, creator) = fee_split(gross);
                let out = gross - dao - creator;
                require!(out >= min_output, PredictError::SlippageExceeded);
                if sell_yes {
                    burn(&a.yes_mint, &a.user_yes, amount_in)?;
                } else {
                    burn(&a.no_mint, &a.user_no, amount_in)?;
                }
                let vault = a.vault.to_account_info();
                token::transfer(
                    CpiContext::new_with_signer(
                        token_program,
                        Transfer {
                            from: vault.clone(),
                            to: a.user_collateral.to_account_info(),
                            authority: a.market.to_account_info(),
                        },
                        &[market_seeds],
                    ),
                    out,
                )?;
                pay_fees(vault, a.market.to_account_info(), dao, creator, &[market_seeds])?;
                (reserve_yes_up, reserve_no_up) = if sell_yes { (moved, 0) } else { (0, moved) };
            }
            SwapDirection::YesToNo => {
                require!(amount_in >= min_output, PredictError::SlippageExceeded);
                burn(&a.yes_mint, &a.user_yes, amount_in)?;
                mint_to(&a.no_mint, &a.user_no, amount_in)?;
                (reserve_yes_up, reserve_no_up) = (moved, 0);
            }
            SwapDirection::NoToYes => {
                require!(amount_in >= min_output, PredictError::SlippageExceeded);
                burn(&a.no_mint, &a.user_no, amount_in)?;
                mint_to(&a.yes_mint, &a.user_yes, amount_in)?;
                (reserve_yes_up, reserve_no_up) = (0, moved);
            }
        }
        a.market.reserve_yes += reserve_yes_up;
        a.market.reserve_no += reserve_no_up;
        Ok(())
    }

    pub fn resolve_market(ctx: Context<ResolveMarket>, winning_side: Side) -> Result<()> {
        let m = &mut ctx.accounts.market;
        require_keys_eq!(ctx.accounts.signer.key(), m.authority, PredictError::Unauthorized);
        require!(!m.resolved, PredictError::MarketAlreadyResolved);
        require!(Clock::get()?.unix_timestamp >= m.end_ts, PredictError::MarketNotExpired);
        m.resolved = true;
        m.winning_side = match winning_side {
            Side::Yes => 1,
            Side::No => 2,
        };
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub enum Side {
    Yes,
    No,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub enum SwapDirection {
    UsdcToYes,
    UsdcToNo,
    YesToUsdc,
    NoToUsdc,
    YesToNo,
    NoToYes,
}

#[account]
pub struct Market {
    pub authority: Pubkey,
    pub market_id: u64,
    pub collateral_mint: Pubkey,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub vault: Pubkey,
    pub start_ts: i64,
    pub end_ts: i64,
    pub l_zero: u128,
    pub reserve_yes: u128,
    pub reserve_no: u128,
    pub last_accrual_ts: i64,
    pub cum_yes_per_share: u128,
    pub cum_no_per_share: u128,
    pub total_yes_distributed: u64,
    pub total_no_distributed: u64,
    pub total_lp_shares: u128,
    pub resolved: bool,
    pub winning_side: u8,
    pub bump: u8,
    pub name: [u8; 64],
    pub initial_price_bps: u16,
    pub group: Pubkey,
    pub unclaimed_excess_yes: u64,
    pub unclaimed_excess_no: u64,
}

#[account]
#[derive(InitSpace)]
pub struct LpPosition {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub shares: u128,
    pub collateral_deposited: u64,
    pub yes_per_share_checkpoint: u128,
    pub no_per_share_checkpoint: u128,
    pub bump: u8,
    pub excess_yes: u64,
    pub excess_no: u64,
}

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct InitializeMarket<'info> {
    /// Pays for every account below, as in PREDICT: so it must carry no data.
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(init, payer = authority, space = MARKET_SPACE, seeds = [b"market", market_id.to_le_bytes().as_ref()], bump)]
    pub market: Box<Account<'info, Market>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = authority, seeds = [b"yes_mint", market.key().as_ref()], bump, mint::decimals = 6, mint::authority = market)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = authority, seeds = [b"no_mint", market.key().as_ref()], bump, mint::decimals = 6, mint::authority = market)]
    pub no_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = authority, seeds = [b"vault", market.key().as_ref()], bump, token::mint = collateral_mint, token::authority = market)]
    pub vault: Box<Account<'info, TokenAccount>>,
    /// CHECK: PREDICT writes Metaplex metadata here; the stand-in does not.
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,
    /// CHECK: as above.
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,
    /// CHECK: unused by the stand-in.
    pub token_metadata_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct DepositLiquidity<'info> {
    #[account(mut)]
    pub signer: Signer<'info>,
    #[account(mut, has_one = collateral_mint, has_one = vault)]
    pub market: Box<Account<'info, Market>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub user_collateral: Box<Account<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = signer,
        space = 8 + LpPosition::INIT_SPACE,
        seeds = [b"lp", market.key().as_ref(), signer.key().as_ref()],
        bump
    )]
    pub lp_position: Box<Account<'info, LpPosition>>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Swap<'info> {
    #[account(mut)]
    pub signer: Signer<'info>,
    #[account(mut, has_one = collateral_mint, has_one = yes_mint, has_one = no_mint, has_one = vault)]
    pub market: Box<Account<'info, Market>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub user_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub user_yes: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub user_no: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub dao_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub creator_usdc: Option<Box<Account<'info, TokenAccount>>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ResolveMarket<'info> {
    pub signer: Signer<'info>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
}

/// The first nine PREDICT errors, in PREDICT's order, so the codes match.
#[error_code]
pub enum PredictError {
    #[msg("Market already resolved")]
    MarketAlreadyResolved, // 6000
    #[msg("Market not yet resolved")]
    MarketNotResolved, // 6001
    #[msg("Market has expired")]
    MarketExpired, // 6002
    #[msg("Market has not expired yet")]
    MarketNotExpired, // 6003
    #[msg("Insufficient liquidity or balance")]
    InsufficientLiquidity, // 6004
    #[msg("Swap output below minimum")]
    InsufficientOutput, // 6005
    #[msg("Insufficient user token balance")]
    InsufficientBalance, // 6006
    #[msg("Slippage tolerance exceeded")]
    SlippageExceeded, // 6007
    #[msg("Unauthorized")]
    Unauthorized, // 6008
    #[msg("Invalid price: must be in (0, 1)")]
    InvalidPrice, // 6009
    #[msg("Math overflow")]
    MathOverflow, // 6010
    #[msg("No residuals to claim")]
    NoResidualsToClaim, // 6011
    #[msg("Invalid duration")]
    InvalidDuration, // 6012
    #[msg("Invalid budget or amount")]
    InvalidBudget, // 6013
    #[msg("Invalid winning mint: does not match resolved side")]
    InvalidWinningMint, // 6014
    #[msg("Insufficient vault balance")]
    InsufficientVault, // 6015
    #[msg("Invalid name: must be 1-64 bytes")]
    InvalidName, // 6016
}
