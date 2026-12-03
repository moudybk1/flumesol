//! PREDICT pm-AMM, called by hand: discriminators, account order and byte
//! offsets taken from the program's published IDL (`@pm-amm/sdk` 0.2.0,
//! `src/idl/pm_amm.json`). No crate dependency on PREDICT, so no version lock.
//!
//! `tests/router.test.ts` checks every constant here against that IDL.

use anchor_lang::{
    prelude::*,
    solana_program::{
        instruction::{AccountMeta, Instruction},
        program::{invoke, invoke_signed},
    },
};

use crate::state::{FlumeError, PREDICT_PROGRAM_ID};

pub const MARKET_SEED: &[u8] = b"market";
pub const LP_POSITION_SEED: &[u8] = b"lp";

const IX_INITIALIZE_MARKET: [u8; 8] = [35, 35, 189, 193, 155, 48, 170, 203];
const IX_SWAP: [u8; 8] = [248, 198, 158, 145, 225, 117, 135, 200];
const IX_RESOLVE_MARKET: [u8; 8] = [155, 23, 80, 173, 46, 74, 23, 239];

const MARKET_DISCRIMINATOR: [u8; 8] = [219, 190, 213, 55, 0, 227, 198, 154];
const LP_POSITION_DISCRIMINATOR: [u8; 8] = [105, 241, 37, 200, 224, 2, 252, 90];

// `Market` field offsets, discriminator included.
const MARKET_AUTHORITY: usize = 8;
const MARKET_END_TS: usize = 184;
const MARKET_L_ZERO: usize = 192;
const MARKET_RESERVE_YES: usize = 208;
const MARKET_RESERVE_NO: usize = 224;
const MARKET_LAST_ACCRUAL_TS: usize = 240;
const MARKET_TOTAL_LP_SHARES: usize = 296;
const MARKET_RESOLVED: usize = 312;
const MARKET_MIN_LEN: usize = 313;

// `LpPosition` field offsets.
const LP_SHARES: usize = 72;
const LP_MIN_LEN: usize = 88;

/// The fields of a PREDICT `Market` the router reads.
pub struct Market {
    pub authority: Pubkey,
    pub end_ts: i64,
    pub l_zero: u128,
    pub reserve_yes: u128,
    pub reserve_no: u128,
    pub last_accrual_ts: i64,
    pub total_lp_shares: u128,
    pub resolved: bool,
}

impl Market {
    pub fn yes_price_bps(&self) -> u16 {
        crate::math::yes_price_bps(self.l_zero, self.reserve_yes, self.reserve_no, self.end_ts, self.last_accrual_ts)
    }
}

fn bytes<const N: usize>(data: &[u8], at: usize) -> [u8; N] {
    let mut out = [0u8; N];
    out.copy_from_slice(&data[at..at + N]);
    out
}

/// PREDICT-owned account data of at least `min_len` bytes carrying `discriminator`.
fn checked_data<'a>(
    info: &'a AccountInfo,
    discriminator: [u8; 8],
    min_len: usize,
) -> Result<std::cell::Ref<'a, &'a mut [u8]>> {
    require_keys_eq!(*info.owner, PREDICT_PROGRAM_ID, FlumeError::InvalidPredictAccount);
    let data = info.try_borrow_data()?;
    require!(data.len() >= min_len && data[..8] == discriminator, FlumeError::InvalidPredictAccount);
    Ok(data)
}

pub fn read_market(info: &AccountInfo) -> Result<Market> {
    let data = checked_data(info, MARKET_DISCRIMINATOR, MARKET_MIN_LEN)?;
    Ok(Market {
        authority: Pubkey::new_from_array(bytes(&data, MARKET_AUTHORITY)),
        end_ts: i64::from_le_bytes(bytes(&data, MARKET_END_TS)),
        l_zero: u128::from_le_bytes(bytes(&data, MARKET_L_ZERO)),
        reserve_yes: u128::from_le_bytes(bytes(&data, MARKET_RESERVE_YES)),
        reserve_no: u128::from_le_bytes(bytes(&data, MARKET_RESERVE_NO)),
        last_accrual_ts: i64::from_le_bytes(bytes(&data, MARKET_LAST_ACCRUAL_TS)),
        total_lp_shares: u128::from_le_bytes(bytes(&data, MARKET_TOTAL_LP_SHARES)),
        resolved: data[MARKET_RESOLVED] != 0,
    })
}

/// `LpPosition.shares`, after checking the account is PREDICT's position PDA
/// for this market and owner.
pub fn read_lp_shares(info: &AccountInfo, market: &Pubkey, owner: &Pubkey) -> Result<u128> {
    let (expected, _) =
        Pubkey::find_program_address(&[LP_POSITION_SEED, market.as_ref(), owner.as_ref()], &PREDICT_PROGRAM_ID);
    require_keys_eq!(*info.key, expected, FlumeError::InvalidPredictAccount);
    let data = checked_data(info, LP_POSITION_DISCRIMINATOR, LP_MIN_LEN)?;
    Ok(u128::from_le_bytes(bytes(&data, LP_SHARES)))
}

/// One meta per `writable` entry; the trailing program account gets none.
fn metas(infos: &[AccountInfo], writable: &[bool], signer: usize) -> Vec<AccountMeta> {
    infos
        .iter()
        .zip(writable)
        .enumerate()
        .map(|(i, (info, w))| AccountMeta { pubkey: *info.key, is_signer: i == signer, is_writable: *w })
        .collect()
}

/// `initialize_market(market_id, end_ts, name, initial_price_bps)`, signed by the
/// 0-byte authority PDA, which also pays the rent of everything PREDICT creates.
///
/// `accounts`, in PREDICT's order: authority, market, collateral_mint, yes_mint,
/// no_mint, vault, yes_metadata, no_metadata, token_metadata_program,
/// system_program, token_program, rent. Then the PREDICT program itself.
pub fn initialize_market(
    accounts: &[AccountInfo; 13],
    market_id: u64,
    end_ts: i64,
    name: &str,
    initial_price_bps: u16,
    authority_seeds: &[&[u8]],
) -> Result<()> {
    const WRITABLE: [bool; 12] = [true, true, false, true, true, true, true, true, false, false, false, false];
    let mut data = Vec::with_capacity(30 + name.len());
    data.extend_from_slice(&IX_INITIALIZE_MARKET);
    data.extend_from_slice(&market_id.to_le_bytes());
    data.extend_from_slice(&end_ts.to_le_bytes());
    data.extend_from_slice(&(name.len() as u32).to_le_bytes());
    data.extend_from_slice(name.as_bytes());
    data.extend_from_slice(&initial_price_bps.to_le_bytes());
    let ix = Instruction { program_id: PREDICT_PROGRAM_ID, accounts: metas(accounts, &WRITABLE, 0), data };
    invoke_signed(&ix, accounts, &[authority_seeds]).map_err(Into::into)
}

/// `swap(direction, amount_in, min_output)`. The trader signed the outer
/// transaction, so the signature carries through.
///
/// `accounts`, in PREDICT's order: signer, market, collateral_mint, yes_mint,
/// no_mint, vault, user_collateral, user_yes, user_no, dao_usdc, creator_usdc,
/// token_program. Then the PREDICT program itself.
pub fn swap(accounts: &[AccountInfo; 13], direction: u8, amount_in: u64, min_output: u64) -> Result<()> {
    const WRITABLE: [bool; 12] = [true, true, false, true, true, true, true, true, true, true, true, false];
    let mut data = Vec::with_capacity(25);
    data.extend_from_slice(&IX_SWAP);
    data.push(direction); // SwapDirection is a fieldless enum: one byte, the variant index
    data.extend_from_slice(&amount_in.to_le_bytes());
    data.extend_from_slice(&min_output.to_le_bytes());
    let ix = Instruction { program_id: PREDICT_PROGRAM_ID, accounts: metas(accounts, &WRITABLE, 0), data };
    invoke(&ix, accounts).map_err(Into::into)
}

/// `resolve_market(winning_side)`, signed by the authority PDA.
/// `side` is PREDICT's `Side` variant index: 0 = Yes, 1 = No.
///
/// `accounts`: signer (the authority PDA), market. Then the PREDICT program itself.
pub fn resolve_market(accounts: &[AccountInfo; 3], side: u8, authority_seeds: &[&[u8]]) -> Result<()> {
    const WRITABLE: [bool; 2] = [false, true];
    let mut data = Vec::with_capacity(9);
    data.extend_from_slice(&IX_RESOLVE_MARKET);
    data.push(side);
    let ix = Instruction { program_id: PREDICT_PROGRAM_ID, accounts: metas(accounts, &WRITABLE, 0), data };
    invoke_signed(&ix, accounts, &[authority_seeds]).map_err(Into::into)
}
