//! percolator-oracle-feed — a custom (format 0, `FEED_CUSTOM`) oracle feed writer for Percolator.
//!
//! Layout of the 64-byte feed account (Percolator reads the first 32 bytes):
//!   0..4   u32 LE  magic = 0x44454546 ("FEED")   (`FeedOff.magic`, `MAGIC_FEED`)
//!   4..8   u32 LE  reserved (0)
//!   8..16  u64 LE  price in E6                   (`FeedOff.price`)
//!   16..24 u64 LE  confidence in E6              (`FeedOff.conf`)
//!   24..32 u64 LE  publish slot                  (`FeedOff.publishSlot`)
//!   32..64         authority pubkey (the only signer allowed to write)
//!
//! Instructions:
//!   0  init   [authority(signer), feed(writable)]                       — writes magic + authority
//!   1  write  [authority(signer), feed(writable), clock sysvar] data = [1, price u64 LE, conf u64 LE]
//!   2  set_authority [authority(signer), feed(writable), new_authority]  data = [2] (new_authority is a signer)

use solana_account_info::{next_account_info, AccountInfo};
use solana_program_entrypoint::{entrypoint, ProgramResult};
use solana_program_error::ProgramError;
use solana_pubkey::Pubkey;

pub const MAGIC_FEED: u32 = 0x4445_4546; // "FEED"
pub const FEED_LEN: usize = 64;
pub const MAX_PRICE: u64 = 1_000_000_000_000; // Percolator MAX_PRICE (E6)

fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let it = &mut accounts.iter();

    // ---- instruction 0: init ----
    if data.first() == Some(&0) && data.len() == 1 {
        let authority = next_account_info(it)?;
        let feed = next_account_info(it)?;
        if !authority.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if feed.owner != program_id {
            return Err(ProgramError::IncorrectProgramId);
        }
        let mut d = feed.try_borrow_mut_data()?;
        if d.len() < FEED_LEN {
            return Err(ProgramError::AccountDataTooSmall);
        }
        d.fill(0);
        d[0..4].copy_from_slice(&MAGIC_FEED.to_le_bytes());
        d[32..64].copy_from_slice(authority.key.as_ref());
        return Ok(());
    }

    // ---- instruction 1: write ----
    if data.first() == Some(&1) && data.len() >= 17 {
        let authority = next_account_info(it)?;
        let feed = next_account_info(it)?;
        let clock = next_account_info(it)?;
        if !authority.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if feed.owner != program_id {
            return Err(ProgramError::IncorrectProgramId);
        }
        let price = u64::from_le_bytes(data[1..9].try_into().unwrap());
        let conf = u64::from_le_bytes(data[9..17].try_into().unwrap());
        if price == 0 || price > MAX_PRICE || conf > price {
            return Err(ProgramError::InvalidInstructionData);
        }
        // slot from the Clock sysvar (bincode: slot u64 LE at offset 0)
        let c = clock.try_borrow_data()?;
        if c.len() < 8 {
            return Err(ProgramError::AccountDataTooSmall);
        }
        let slot = u64::from_le_bytes(c[0..8].try_into().unwrap());
        let mut d = feed.try_borrow_mut_data()?;
        if d.len() < FEED_LEN {
            return Err(ProgramError::AccountDataTooSmall);
        }
        if u32::from_le_bytes(d[0..4].try_into().unwrap()) != MAGIC_FEED {
            return Err(ProgramError::UninitializedAccount);
        }
        if &d[32..64] != authority.key.as_ref() {
            return Err(ProgramError::MissingRequiredSignature);
        }
        d[8..16].copy_from_slice(&price.to_le_bytes());
        d[16..24].copy_from_slice(&conf.to_le_bytes());
        d[24..32].copy_from_slice(&slot.to_le_bytes());
        return Ok(());
    }

    // ---- instruction 2: set_authority ----
    if data.first() == Some(&2) && data.len() == 1 {
        let authority = next_account_info(it)?;
        let feed = next_account_info(it)?;
        let new_authority = next_account_info(it)?;
        if !authority.is_signer || !new_authority.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if feed.owner != program_id {
            return Err(ProgramError::IncorrectProgramId);
        }
        let mut d = feed.try_borrow_mut_data()?;
        if d.len() < FEED_LEN {
            return Err(ProgramError::AccountDataTooSmall);
        }
        if &d[32..64] != authority.key.as_ref() {
            return Err(ProgramError::MissingRequiredSignature);
        }
        d[32..64].copy_from_slice(new_authority.key.as_ref());
        return Ok(());
    }

    Err(ProgramError::InvalidInstructionData)
}

entrypoint!(process);
