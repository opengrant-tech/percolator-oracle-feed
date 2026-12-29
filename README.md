# percolator-oracle-feed

A custom (`FEED_CUSTOM`, format 0) oracle feed writer for [Percolator](https://github.com/aeyakovenko/percolator-lean) — the Lean 4 cross-margin perp DEX on Solana.

Percolator's `OracleAdapter` reads four feed formats: `FEED_CUSTOM` (0), `FEED_PYTH_V2` (1),
`FEED_CHAINLINK` (2), `FEED_SWITCHBOARD` (3). The custom format is an ordinary 32-byte account:

| offset | size | field |
|---|---|---|
| 0 | u32 LE | magic `0x44454546` ("FEED") — `FeedOff.magic` / `MAGIC_FEED` |
| 8 | u64 LE | price in E6 (1 USD = 1,000,000), `0 < price ≤ 1e12` (`MAX_PRICE`) |
| 16 | u64 LE | confidence in E6, `conf ≤ price` |
| 24 | u64 LE | publish slot (`≤ now.slot`; the adapter checks `maxFeedAge`) |

This repo is a minimal on-chain **oracle module** that produces that account: a small SBF program
that owns a 64-byte feed account (the first 32 bytes are the Percolator feed; bytes 32..64 hold
the authority allowed to write) plus a crank script that pulls a live SOL/USD price (Jupiter) and
writes it.

## Live on devnet

- **Program ID:** `6fYw9WYLK76Z9gmwam835F5cUCkqsQG2GZM5gJK9ZMPf` (`target/deploy/percolator_oracle_feed.so`, 11,872 bytes)
- **Feed account:** `5vzoTwSeH6Mqj9nvd5bj8Xzk6MTWyhMTd18YfLcvBGiQ` (64 bytes, owner = program, authority = builder wallet)

| action | signature | CU | slot |
|---|---|---|---|
| create account + init | `5TfnYg3NqvJxUzmMwNpF9TwH7SBuZdw73mL8UcyaFoTN8ZD7RuhiEtLsnM6U2tArZf9Wy9j2mMCftjvyHYn4gpho` | 699 | 538386997 |
| write price | `4RMuWf1oD9KFG8Y48skC2tSuyST3GUCJmyTc7QonScSTwZVeEawY46Kxy5g24tZvymPUywRafiLSFLxmRtqzdXpt` | 785 | 538387051 |

Read-back after the write:

```
len 64  magic FEED  price 59387639 (E6 → $59.387639)  conf 59387 (E6 → $0.059387)
publishSlot 538387051  owner 6fYw9WYLK76Z9gmwam835F5cUCkqsQG2GZM5gJK9ZMPf  lamports 494400
```

## Instructions

| tag | name | accounts | data |
|---|---|---|---|
| `0` | init | `[authority(signer), feed(writable)]` | `[0]` — writes magic + stores authority at 32..64 |
| `1` | write | `[authority(signer), feed(writable), clock sysvar]` | `[1]` + `price: u64 LE` + `conf: u64 LE` — also writes `publishSlot` from the Clock sysvar |
| `2` | set_authority | `[authority(signer), feed(writable), new_authority(signer)]` | `[2]` |

Guards: signer must be the stored authority; `0 < price ≤ 1e12`; `conf ≤ price`; account owner must
be the program; magic must be `FEED`.

## Build

```bash
cargo-build-sbf                     # Solana SBF toolchain
solana program deploy target/deploy/percolator_oracle_feed.so --program-id program.json -u devnet
```

## Crank

```bash
# needs @solana/kit >= 8.6 and three keypair JSON files (authority, feed, program)
RPC_URL=https://api.devnet.solana.com node client/oracle_feed.ts
```

`client/oracle_feed.ts` creates + inits the feed account if missing (rent for 64 bytes), fetches
SOL/USD from the Jupiter Price API (`lite-api.jup.ag/price/v3`), converts to E6, sends instruction
`1`, and reads the account back.

## Plugging it into Percolator

1. `Init` the `OracleAdapter` with `feedKind = FEED_CUSTOM (0)` and this feed account as the feed.
2. Every `maxFeedAge` slots run the crank, then `recordCustom` (`[2, 0]` base, `[2, 4]` quote)
   records the reading into the adapter's oracle record (`OErr.feedStale = 300` for stale feeds).
3. Crank the EWMA oracle / market as usual — the mark follows the recorded feed.

## Lean spec

`LEAN_SPEC.md` is the plan to port this module into `percolator-lean` with Lean 4 proofs
(`Percolator/FeedOracle.lean`, `Oracle/Impl/Feed*.lean`, `Oracles/Audit/Feed*.lean`,
`Proofs/ChecksInsideFeedOracle.lean`) and the eight promises a human reads:
`EveryCallIsDescribed`, `InitWrites`, `WriteIsSound`, `OnlyAuthorityWrites`, `AuthorityMoves`,
`SettingsStay`, `SomeHistory`, `ChecksInside`.

## Files

- `src/lib.rs` — the program (init / write / set_authority)
- `Cargo.toml`
- `client/oracle_feed.ts` — crank + account creation
- `LEAN_SPEC.md` — Lean module plan + promises

MIT.
