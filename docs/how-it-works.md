# How Terna works

The short version is in the [README](../README.md). This page has the detail, and where each part is in the code.

## What each person does

- **Anyone** sees the RFQs on the Testnet contract, and what the public can know of each one. A signed-in company sees
  first those it created or is invited to.
- **A company** signs in with a passkey, moves USDC to a private balance and withdraws it to any Stellar account that
  accepts USDC. What is still at its deposit address can also be sent from there, in public, without going through the
  private balance. If it loses the passkey, its [recovery key](recovery.md) opens the same balance.
- **A buyer** creates RFQs. After the deadline it opens the quotes, awards the RFQ with a zero-knowledge proof and pays
  the winner in private.
- **A supplier** sends a sealed quote with a security deposit, and takes the deposit back once the RFQ is decided.
- **The auditor** opens the quotes of a closed RFQ and its document with its own key, reads the real payment from the pool, sees the
  verdict and rules on each quote marked invalid. Once the verdict is final it downloads a confidential report with every
  price and a public record without prices or amounts, and signs the hashes of both, which the contract stores. When the
  decision needed an award proof, both files say what it proves, among which quotes, and the contract and transaction that checked it. The page
  also compares the prices of the latest RFQs and points out patterns that can mean collusion.

The price a supplier asks for is its **quote**. The code and the contract call it a `bid`, and the security
deposit a `bond`.

## The server

The server (`apps/server`) opens the accounts and pays the network fees, so a company needs no wallet and no XLM. It
closes each RFQ after its deadline, expires it when the buyer decides nothing in 7 days, so deposits can go
back, and keeps the events of the contract and of its pool, which the public RPC forgets after about 7 days. It never
receives a company's keys, a price or a readable request.

An app always asks the network first, and the server's copy only for what the network no longer has. An audit that needs
the copy says so on its page, because for those events it relies on whoever runs the server. A decision that the
contract could not have taken does not count, and when a gap in the copy leaves the verdict open, the audit is not
certified.

## Checking an audit record

Anyone with a public record, or the confidential report, can choose it on the **Verify a record or a receipt** page. The browser
computes the file's SHA-256 and compares it with the one the contract keeps, which two nodes have to agree on. The contract
only accepts that hash with the auditor's signature, so the same hash means the same file, byte for byte. The file is not
uploaded. The contract keeps the last pair of hashes, so a record the auditor replaced no longer matches.

## Payment receipts

The winner of a paid RFQ can download a receipt from its page and give it to a bank, an accountant or an auditor. It is a JSON
file with the RFQ, the supplier's ID, the amount, a proof and a signature. The same **Verify a record or a receipt** page checks
it, without an account:

- The contract has to say that the RFQ is paid, and that this supplier won it.
- The signature has to be the winner's. The buyer and the auditor know the price too, so without it they could make a receipt.
- The proof has to show that the winning quote is for exactly that amount. It is a proof of the award circuit with that quote
  alone and the amount as both its minimum and its maximum, and it is checked with the key of the
  [award verifier](#the-award-proof).

Two nodes have to agree on what the contract says. The browser checks the signature and the proof itself, so no node learns the
amount. A file with one digit changed, or with anything added to it, does not verify.

The receipt leaves out the winner's key in the pool and the blinding of its quote, so it does not help to find its other
payments. It does show the exact amount, which is also what the buyer paid. Whoever gets the file can pass it on, and there is
no way to withdraw it. A withdrawal from the pool is public, so one of that same amount could be matched with the receipt.

## Why two nodes

Before a price is sealed, a quote is marked invalid, the winner is paid or the auditor signs, the browser reads the RFQ from two Stellar
nodes of different operators and stops if they do not agree, so no single node can get a price early, make a good
quote look invalid or change who gets paid. The nodes are in `packages/client/src/network.ts`. Each one sees the address of whoever asks and which
RFQ it asks for.

When a node is down or falls behind, the next one takes its place, and the two that have to agree are always different ones. With
only one left, Terna shows what it can read, but seals no price, marks no quote, signs no ruling and pays nobody, and it may not be able
to tell whether anything else it sent went through. drand's signature, which opens the envelopes, comes from any of its four public servers and is
checked before it is used. If the service that sends the transactions is down, Terna's own account sends them, one at a time and up to a daily limit.

## The contract

`contracts/terna-rfq` is a Soroban contract that runs one purchase from request to payment:

1. The buyer invites suppliers from the contract's list and can seal a maximum price.
2. Until the close time, each supplier posts a sealed envelope, a commitment that hides its price,
   and a fixed security deposit paid from the private pool.
3. After the close time, anyone can submit the drand quicknet signature that opens the envelopes.
   The contract checks it on chain.
4. The buyer marks the envelopes that do not open and awards with a zero-knowledge proof that the
   winner holds the lowest of the other quotes within the maximum price. Without a valid proof the
   contract refuses the award.
5. The buyer pays inside the pool. The contract lets the payment through only if it is the exact
   amount the winner offered, to the winner.
6. Valid deposits go back to their supplier. The deposit of an envelope marked invalid waits for the
   auditor's signed ruling: the buyer gets it if the mark was right, the supplier if it was false or
   if there is no ruling 14 days after the close time.

No price is public unless the winner shares its own. The contract cannot tell whether an envelope marked invalid really was; the
auditor opens the same envelopes. The quote of a supplier the operator removes from the list before the
award does not count either, and the award event names that supplier. A false mark never costs the supplier its deposit, but the award made
with it stands, and the auditor reports it.

Each deposit is tied to its quote. The pool's withdrawal proof says who receives the money and how much, but not what it
is for, so on its own it could back any quote. Terna makes that withdrawal also create a note of zero, whose Poseidon2
fingerprint carries this contract, the RFQ and the supplier. The contract computes the fingerprint itself and refuses a
proof that brings another one (`contracts/terna-rfq/src/bond.rs`). If the proof is sent straight to the pool, the money
reaches the contract without a quote, and it goes back to the supplier once the auditor signs whose it is.

Step 5 is one check, in `contracts/committed-payment/src/lib.rs`:

```rust
if proof.output_commitment0 != *c_pay {
    return Err(PaymentError::WrongNote);
}
```

A supplier's commitment, `c_pay`, is the fingerprint of the pool note that would pay its quote: its
price, to its key. The pool proves that the payment creates the note it declares, so comparing the
two fingerprints is enough to know the amount and the recipient are right without seeing either.

## The award proof

`circuits/terna-award/award.circom` proves that an award is right without showing any price: every
valid quote matches its commitment, every valid quote is inside the pool's limits, and the winner's price
is the lowest and within the buyer's maximum. It can also prove that no quote fits. It handles up to
10 quotes and uses the same hash as the pool, so a quote's commitment is also the note that pays it.

It is a Groth16 proof over the BN254 curve, with Poseidon2 as the hash. The buyer's browser makes it with WebAssembly, so
the prices stay on that device. The buyer sends the proof, the winner and the quotes it marks invalid. The purchase contract
takes the fingerprints, the sealed maximum and the limits from its own storage, and asks a second contract to check the
proof against them. That one is [Nethermind's Groth16 verifier](../contracts/terna-rfq/vendor/README.md), built with the key
of our circuit.

## Who signs as the auditor

An independent auditor, a person or an organization, with its own key, and never Terna. The exception is our deployment on
Testnet, where we hold the auditor's keys: the server of the [guided demo](server.md#add-the-guided-demo) signs the audits
of the demo's RFQs with them, and refuses any other RFQ. In the app, the auditor loads one
file on the Auditor page, `auditor.json`, with the view key that reads quotes and payments and the key that
signs. Both stay in that page: the browser reads the RFQ from the chain again, signs only if the answer is
still the one on screen, and sends Terna's server the signature, which pays the network fee
(`packages/client/src/audit-signer.ts`). The server checks the signature and never receives a key. With the
view key alone the page reads everything and signs nothing.

The auditor also confirms whose a security deposit is when it reached the contract without its quote, so that
its supplier can take it back. The contract fixes the auditor's public key when it is deployed. It cannot tell
who holds the private one: keeping it away from Terna is up to whoever deploys.
