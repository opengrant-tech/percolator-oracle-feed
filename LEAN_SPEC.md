# Percolator — Lean module for our custom feed oracle (FeedOracle)

Goal: port `percolator-oracle-feed` (already live on devnet: program `6fYw9WYLK76Z9gmwam835F5cUCkqsQG2GZM5gJK9ZMPf`,
feed `5vzoTwSeH6Mqj9nvd5bj8Xzk6MTWyhMTd18YfLcvBGiQ`) into `percolator-lean` in the same style as
`Percolator/EwmaOracle.lean` + `Percolator/OracleAdapter.lean`, with promises a human can read.

## Files to add (mirroring EwmaOracle)

```
Percolator/FeedOracle.lean                     -- compiled entries: dispatch, initFeed, writeFeed, setAuthority
Percolator/Oracle/Impl/FeedInit.lean           -- handler: tag 0
Percolator/Oracle/Impl/FeedWrite.lean          -- handler: tag 1
Percolator/Oracle/Impl/FeedAuthority.lean      -- handler: tag 2
Percolator/Oracles/Audit/FeedInit.lean         -- promises + proof
Percolator/Oracles/Audit/FeedWrite.lean        -- promises + proof
Percolator/Oracles/Audit/FeedAuthority.lean    -- promises + proof
Percolator/Oracles/Audit/FeedOracle.lean       -- EveryCallIsDescribed / SettingsStay / SomeHistory
Percolator/Proofs/ChecksInsideFeedOracle.lean  -- no check reads past the account end
```

## Account layout (same constants as Oracle/Impl/Formats.lean)

| offset | size | type | value |
|---|---|---|---|
| 0 | 4 | u32 LE | `MAGIC_FEED` ("FEED"), 0x44454546 |
| 4 | 4 | — | 0 (reserved) |
| 8 | 16 | u64 LE | price E6, `0 < price ≤ MAX_PRICE` (1e12) |
| 16 | 8 | u64 LE | conf E6, `conf ≤ price` |
| 24 | 8 | u64 LE | publishSlot = Clock.slot at write |
| 32 | 32 | Pubkey | authority (only signer allowed to write/rotate) |

Size = 64 (`FeedOff.size = 32` stays the minimum Percolator reads).

## Instructions (dispatch rows)

| op | name | accounts | data | checks |
|---|---|---|---|---|
| 0 | Init | `[authority(signer), feed(writable)]` | `[0]` | owner = program, len ≥ 64, signer; writes magic + authority |
| 1 | Write | `[authority(signer), feed(writable), clock]` | `[1, price u64, conf u64]` | signer = stored authority; magic ok; bounds; slot from clock; writes 8..32 |
| 2 | SetAuthority | `[authority(signer), feed(writable), new(signer)]` | `[2]` | signer = stored authority; both sign; writes 32..64 |

## Promises (the human-readable list, Audit/FeedOracle.lean)

1. `EveryCallIsDescribed` — every successful call of the program is an Init, a Write or a
   SetAuthority; anything else is refused before any write.
2. `InitWrites` — after Init: `data[0..4] = MAGIC_FEED`, `data[32..64] = authority`, the rest 0.
3. `WriteIsSound` — after a successful Write by authority `a`:
   `data[0..4]=FEED`, `data[8..16]=price`, `0 < price ≤ MAX_PRICE`, `data[16..24]=conf`,
   `conf ≤ price`, `data[24..32]=Clock.slot` (the slot of this transaction),
   `data[32..64]=a` (authority unchanged).
4. `OnlyAuthorityWrites` — any successful Write has a signer equal to `data[32..64]`
   before the instruction; no other account can change price/conf/slot.
5. `AuthorityMoves` — the authority changes only by SetAuthority, signed by the old and the
   new authority.
6. `SettingsStay` — Init/Write never change the authority; SetAuthority only changes 32..64.
7. `SomeHistory` — Init → Write by the authority succeeds (against the feed account the
   program owns, `now = Clock`), so a real market can be fed.
8. `ChecksInside` — every account read is within the account's data length
   (`accountDataTooSmall` before any out-of-bounds read).

## Fit with Percolator itself

- `OracleAdapter` already reads this format via `seeCustom` (`Oracles/Audit/AdapterRead.lean`,
  `Custom` promise) — offsets identical (0/8/16/24), `priced` bound `(0, MAX_PRICE]`.
- Adapter `Init` records `liveFeedOwner`; our feed account is owned by this program.
- Cadence: `Record` (`[2, 0]` base, `[2, 4]` quote) from `OracleAdapter`, then EWMA `Crank`.
- Freshness: the adapter refuses stale feeds (`OErr.feedStale = 300`), so the crank must
  Write at least every `maxFeedAge` slots — the crank script (`oracle_feed.ts`) does this
  from Jupiter SOL/USD.

## Status

- ✅ Rust/SBF program built + deployed on devnet; Init tx CU 699, Write tx CU 785
  (see README.md).
- ⬜ Lean toolchain on Mac: not installed (`lake`/`lean` missing). Next: `curl https://elan.lean-lang.org/...`
  install elan → `git clone percolator-lean` → `lake build --wfail Percolator` baseline
  (large: ~190k proof lines; needs the lean-svm pin) → add the files above → `lake env lean`
  the three Audit files → PR.
