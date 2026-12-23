# committed-payment

Lets a Soroban contract demand a private payment of an exact amount to an exact recipient. The contract enforces it on
chain without the public learning the amount or the recipient. It works with a
[Stellar Private Payments](https://github.com/NethermindEth/stellar-private-payments) pool as it is, with no change to
the pool.

```toml
committed-payment = { git = "https://github.com/JaDi03/terna" }
```

For code that moves money, add `rev = "<commit>"`: without it, Cargo can take a newer version.

## How it works

1. The payee publishes `c_pay = Poseidon2(amount, payee note key, blinding; domain 1)`. That is the commitment of the
   pool note that would pay it. With a random blinding that stays secret, it reveals nothing about the amount or the
   payee.
2. The payer builds a pool transfer whose first output is that note.
3. Your contract calls `settle`, which passes the transfer on to the pool only if it creates exactly that note and moves
   no public tokens. The pool checks the proof.

## Example

An invoice that can be paid once, only with the note its payee asked for:

```rust
#![no_std]
use committed_payment::{is_canonical, settle, spp};
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, U256};

#[contracttype]
pub struct Invoice {
    pub payer: Address,
    pub c_pay: U256,
    pub paid: bool,
}

#[contract]
pub struct Invoices;

#[contractimpl]
impl Invoices {
    pub fn __constructor(env: Env, pool: Address, payer: Address, c_pay: U256) {
        assert!(is_canonical(&c_pay));
        env.storage().instance().set(&0u32, &pool);
        let invoice = Invoice { payer, c_pay, paid: false };
        env.storage().instance().set(&1u32, &invoice);
    }

    pub fn pay(env: Env, proof: spp::Proof, ext_data: spp::ExtData) {
        let pool: Address = env.storage().instance().get(&0u32).unwrap();
        let mut invoice: Invoice = env.storage().instance().get(&1u32).unwrap();
        invoice.payer.require_auth();
        assert!(!invoice.paid);
        invoice.paid = true;
        env.storage().instance().set(&1u32, &invoice);
        assert!(settle(&env, &pool, &invoice.c_pay, &proof, &ext_data).is_ok());
    }
}
```

`contracts/terna-rfq` uses it to pay the winner of a purchase.

## What your contract has to do

- Authorize the payer. `settle` does not know who it is.
- Settle each commitment once, and refuse a `c_pay` that is already in use.
- Check `is_canonical` when it stores a `c_pay`.
- Take the pool address from its own storage, never from the caller.

## Limits

- It is private for the public, not for everyone. If the pool has a view key, whoever holds it can read every payment.
- The blinding has to be random and new for each commitment. With one that can be guessed, anyone can try amounts until
  one fits.
- The contract cannot read the amount inside `c_pay`. It knows that the payment matches what the payee published, not
  that the payee published the agreed price. If that matters, prove it: Terna does it with a zero-knowledge proof over
  the same commitments.
- The pool accepts a valid proof from anyone. Whoever holds the payer's proof can send it straight to the pool: the
  payee is paid, but your contract does not find out and still shows the payment as pending. Paying again would pay
  twice, so decide beforehand how your contract gets out of that state.
- The payee has to keep the amount, its note key and the blinding. Without them it cannot spend the note.
- This crate only checks. The proof is built with the SDK of the pool, and `c_pay` off chain, as
  `noteCommitment` does in `packages/client/src/poseidon2.ts`.
- `spp` is the interface of one pool version, the wasm in `vendor`. A pool with another `transact` needs another
  interface.
- It needs `soroban-sdk` 30.1 or a later 30.x, the same one as your contract.
- It has had no external audit. Do not use it with real money before one.

## Tests

`cargo test -p committed-payment`. They use a simulated pool that does not check proofs.

MIT. The pool wasm in `vendor` is from Nethermind, Apache-2.0.
