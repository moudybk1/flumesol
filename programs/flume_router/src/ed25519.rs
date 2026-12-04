//! Attestation check through the instructions sysvar (master pack 04 §2.2, 05 T-03/T-04).
//!
//! The Ed25519 precompile verifies the signature; this only has to prove that
//! the instruction right before ours was that precompile, checking exactly one
//! signature over exactly our message with exactly the verifier's key.

use anchor_lang::prelude::*;
use solana_instructions_sysvar::get_instruction_relative;

use crate::state::FlumeError;

pub const ED25519_PROGRAM_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");
pub const REGISTRATION_PREFIX: &[u8; 12] = b"FLUME_REG_V1";
/// A different prefix for rebinds, so a registration attestation can never move a pass.
pub const REBIND_PREFIX: &[u8; 12] = b"FLUME_REBIND";
pub const ATTESTATION_LEN: usize = 12 + 32 + 32 + 8;

/// The 84 bytes the verifier signs: prefix || wallet || nullifier_hash || expiry_ts (i64 LE),
/// with `REGISTRATION_PREFIX` or `REBIND_PREFIX`.
/// Binding the wallet stops a sniffed attestation being used for another wallet.
pub fn attestation_message(prefix: &[u8; 12], wallet: &Pubkey, nullifier_hash: &[u8; 32], expiry_ts: i64) -> [u8; ATTESTATION_LEN] {
    let mut msg = [0u8; ATTESTATION_LEN];
    msg[..12].copy_from_slice(prefix);
    msg[12..44].copy_from_slice(wallet.as_ref());
    msg[44..76].copy_from_slice(nullifier_hash);
    msg[76..].copy_from_slice(&expiry_ts.to_le_bytes());
    msg
}

/// Ed25519 instruction data: `num_signatures: u8`, a padding byte, then one
/// 14-byte record of seven u16s per signature.
const HEADER_LEN: usize = 2 + 14;

pub fn verify_ed25519_attestation(ix_sysvar: &AccountInfo, verifier: &[u8; 32], message: &[u8]) -> Result<()> {
    let ix = get_instruction_relative(-1, ix_sysvar).map_err(|_| error!(FlumeError::InvalidEd25519Ix))?;
    let data = &ix.data;
    require!(
        ix.program_id == ED25519_PROGRAM_ID && ix.accounts.is_empty() && data.len() >= HEADER_LEN && data[0] == 1,
        FlumeError::InvalidEd25519Ix
    );
    let u16_at = |i: usize| u16::from_le_bytes([data[i], data[i + 1]]);
    let (signature_offset, signature_ix) = (u16_at(2) as usize, u16_at(4));
    let (pubkey_offset, pubkey_ix) = (u16_at(6) as usize, u16_at(8));
    let (message_offset, message_len, message_ix) = (u16_at(10) as usize, u16_at(12) as usize, u16_at(14));
    // u16::MAX means "this instruction": no borrowing bytes from another one.
    require!(
        signature_ix == u16::MAX
            && pubkey_ix == u16::MAX
            && message_ix == u16::MAX
            && signature_offset + 64 <= data.len()
            && pubkey_offset + 32 <= data.len()
            && message_offset + message_len <= data.len(),
        FlumeError::InvalidEd25519Ix
    );
    require!(
        data[pubkey_offset..pubkey_offset + 32] == verifier[..]
            && data[message_offset..message_offset + message_len] == *message,
        FlumeError::InvalidAttestation
    );
    Ok(())
}
