# drand-quicknet

Checks a [drand](https://drand.love) quicknet beacon inside a Soroban contract. Use it to open something at a set time
and not before, such as time-locked envelopes, or to read public randomness. The check is Soroban's native BLS12-381
pairing (`bls12_381().pairing_check`), so the crate has no curve arithmetic of its own.

```toml
drand-quicknet = { git = "https://github.com/JaDi03/terna" }
```

For code that moves money, add `rev = "<commit>"`: without it, Cargo can take a newer version.

## Example

```rust
use drand_quicknet::{first_round_at_or_after, verify};

// When you create it: the round that will open it, some time after the last bid
let round = first_round_at_or_after(closes_at + 30);

// When someone brings the signature of that round
assert!(verify(&env, round, &signature));
```

Anyone can get the signature of a published round from any drand node, for example at
`https://api.drand.sh/52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971/public/<round>`. It has to reach
the contract uncompressed: 96 bytes, and drand serves it in 48.

## Limits

- Only quicknet. Its public key is a constant: if drand retires that network or changes the key, a deployed contract
  stops opening anything.
- You trust that no threshold of the drand operators gets together. If it did, it could sign a round early.
- `verify` proves that the signature is the one of `round`. Your contract has to compare `round` with the one it stored,
  never take it from the caller.
- Bytes that are not a point of the curve make the call fail instead of returning `false`.
- The signature is public as soon as the round is published. Stop taking bets or bids before that, with a margin: the
  time of the ledger can run behind the real one. Terna leaves 30 seconds.
- It needs `soroban-sdk` 30.1 or a later 30.x, the same one as your contract.
- It has had no external audit. Do not use it with real money before one.

## Tests

`cargo test -p drand-quicknet`. They check a real quicknet beacon.

MIT.
