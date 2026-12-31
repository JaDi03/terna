# Terna

**Honest tenders, with proof.**

**Reviewing with an AI agent?** Start with [llms.txt](https://terna.wipdev.xyz/llms.txt) ([in this repo](apps/web/public/llms.txt)): the
deployed contracts, what to try and where each part is in the code.

Terna runs purchases between companies on Stellar. Suppliers send sealed quotes that nobody can open before the deadline,
not even the buyer. The contract only lets the lowest quote win, among those the buyer did not mark as invalid, and an
auditor checks every mark. The winner is paid from one private USDC balance to another, and the contract only accepts the
exact amount. No price is public unless the winner shares its own.

Two building blocks we created make this possible: a [private payment that a contract can demand](#committed-shielded-payment)
and a [proof that the lowest quote won](#zk-award-proof).

[![CI](https://github.com/JaDi03/terna/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/JaDi03/terna/actions/workflows/ci.yml)
*Running on Stellar Testnet.* [Demo video](https://youtu.be/FvZurjRlPBY) · [Guided demo](https://demo.terna.wipdev.xyz) · [Live app](https://terna.wipdev.xyz) · [How to run](#how-to-run) · [Private balances](#private-balances) · [Who sees what](#who-sees-what) ·
[What happens if someone cheats](#what-happens-if-someone-cheats) · [Limits](#limits)

## Who it is for

Terna is for those who buy from approved suppliers, can pay them in USDC and have to show afterwards that the purchase was
fair: a contractor with its subcontractors, a private company that answers to its partners or to an outside auditor, a team
funded by grants or donors that already pays its suppliers in USDC. When quotes arrive by email, as PDFs or in a system the
buyer runs, somebody on the buyer's side can read them early, and a supplier that loses has only the buyer's word. In one
case in the United States, a project manager gave a bidder its rivals' prices, so it could
[bid as high as possible and still win](https://www.justice.gov/sites/default/files/atr/legacy/2014/03/03/304133.pdf).

With Terna nobody can read a price before the deadline, the contract checks who won, and anyone who is given the auditor's
record can verify it. The winner is paid in USDC without showing its price to its competitors.

## A real purchase

Say a clinic needs ten laptops and invites three suppliers, who quote 7,900, 8,200 and 8,500 USDC. The 7,900 quote has to
win and be paid in full, no supplier can learn a rival's price, and the public never sees any of them.

In Terna each purchase is a request for quote (RFQ). RFQ 8 went through those same steps on Testnet on December 26, 2026,
with two quotes. We played every part ourselves, with test USDC. This is [its public page](https://terna.wipdev.xyz/rfqs/8),
which shows who quoted and who won, with every price sealed:

![The public page of RFQ 8: paid, won by Demo Supplier East, with the maximum budget, the amount paid and both prices sealed](docs/images/rfq-8.png)

| Step | On Stellar |
|---|---|
| The buyer creates it, with a sealed maximum price | [Created](https://stellar.expert/explorer/testnet/tx/c0ff17a7667e9b7d5e53ce56aad3fa5fb0cb74726fec9439874571aafa6177a7) |
| Two suppliers send sealed quotes. Nobody can read them before the deadline, so no price can leak to a rival | [West](https://stellar.expert/explorer/testnet/tx/7d2a24d658abc1659cd8a4320ff10b05c694df93cb6b9f60bb30c6b09a5ac03e), [East](https://stellar.expert/explorer/testnet/tx/f2d97483805274ba013cb78dfdd8298a6fed01c14a73108ce2c047048f56daa7) |
| The deadline passes and all the quotes open at once, for the buyer and the auditor only | [Closed](https://stellar.expert/explorer/testnet/tx/8eed7ca057379a36f6e401cc19fed7a8f1a002ec3da95c3b6ffed8e8a1f775f4) |
| The buyer's browser proves that East is the lowest without showing any price, and the contract checks that proof before it accepts the award | [Awarded](https://stellar.expert/explorer/testnet/tx/47b3d99e72cd938f0ec05fb56b11a1f5301e27f90f1855667c81fdb4db2fd4c9) |
| East is paid exactly what it quoted, from the buyer's private balance to its own. The contract refuses any other amount or recipient | [Paid](https://stellar.expert/explorer/testnet/tx/47792da5c8abb86135af481f67b99d521d23783b29d3e95c3141fd3019634a93) |
| Both suppliers get their security deposit back | [East](https://stellar.expert/explorer/testnet/tx/75805484749fa00874696c4302fe4ad4b002bf6c63d14c70eff81880ade6c7ab), [West](https://stellar.expert/explorer/testnet/tx/47b24aee396601e1f9530bb2e367ce728c24721550af6a1af6a4351929e60b1d) |
| The auditor opens the same quotes and signs its verdict: `PASS` here, or `FRAUD DETECTED`. The hash of its record stays on Stellar | [Audited](https://stellar.expert/explorer/testnet/tx/702076f0953517ab2b1f76f553bade6beb778736e733b5a927886ff8d26c3ad8) |

Open **Paid** and you see no public USDC move, no amount and no deposit address: only a one-time account of the buyer, and
the ones that pay the fee. Open **Awarded** and you see the call to the contract that checks the Groth16 proof.

Contracts:

- [Purchase contract](https://stellar.expert/explorer/testnet/contract/CB7S2GK5ARHMCRCGTEHWT5Q7LBDQG37PBYTUDQOBMZWZQMQZSRDPUGBD), `unverified/terna-rfq` 0.1.0 in Stellar Registry
- [Award proof verifier](https://stellar.expert/explorer/testnet/contract/CBUL2JGJDHWJU4LDZWM5TVR65QC75TYIKFF47UXZ2V5CDEBEIKTEMLZT)
- [Private USDC pool](https://stellar.expert/explorer/testnet/contract/CDTSA5Z3EW7Y35OJ2HIJT4PU2M2ICKWQXYJEBQQQMJGCCGHHOFD7KOLB), by Nethermind

To check it yourself, open [the audit record of RFQ 8](https://terna.wipdev.xyz/verify?rfq=8): the page compares the file
with the hash the auditor signed, and says if one letter changed. Or run `pnpm verify` in a clone of this repository. It
checks the contract's code, its settings and each transaction above against Stellar, without any key.

To see one happen, open the [guided demo](https://demo.terna.wipdev.xyz) and choose **Run live demo**. It runs a new purchase in
about five minutes, with no wallet to install, and tries to cheat three times. The real contract on Testnet refuses each
attempt with its own error: `TooEarly`, `InvalidAwardProof` and `WrongPaymentNote`. A Stellar node runs the attempts against
the contract without sending them, so they leave no transaction. The demo uses test companies, and its own server signs as
the auditor. It runs one purchase at a time: while someone else is using it, it offers RFQ 8 to look at instead.

## Private balances

A company signs in with a passkey (fingerprint, face or PIN). There is no wallet to install, and it pays no network fees.

On Stellar, a normal USDC payment shows everyone who paid, who received it and how much. That would give away the winning
price. So in Terna the money moves inside a private pool:

1. A company sends USDC to its deposit address and moves it from there into its private balance.
2. Its security deposits and its payments come out of that balance, and what it is paid goes into it.
3. It withdraws to any Stellar account that accepts USDC, whenever it wants.

The first and the last step are public, with the account and the amount. The security deposit has the same amount for every
supplier, which is public too, but not whose balance it came from. The pool is
[Stellar Private Payments](https://github.com/NethermindEth/stellar-private-payments), by Nethermind. We use its contracts
as they are. Its web client we did have to change, so that an app can prepare a payment for another contract to check:
[what changed, and how to rebuild it](vendor/spp-sdk/README.md).

## Who sees what

| | Public | Buyer | Auditor |
|---|---|---|---|
| Prices, before the deadline | Sealed | Sealed | Sealed |
| Prices, after the deadline | Sealed | Readable | Readable |
| What is being bought | Sealed | Readable | Readable |
| Amount paid | Sealed | Readable | Readable |
| Which suppliers quoted, and who won | Readable | Readable | Readable |

Invited suppliers can read what is being bought, and each one knows its own price. They never see the others.

Each quote is sealed twice: a drand time lock outside, and inside it, encryption that only the buyer, the auditor and the
supplier that sent it can open. So the public still cannot read a price once drand publishes its signature.

## What we created

### Committed Shielded Payment

A private payment hides the amount from the public, and also from the contract that is waiting for it. So a contract could
not tell a full payment from a payment of one cent. With this piece it can: it demands an exact amount to an exact recipient, and
still never learns the amount. It comes down to one check:

```rust
if proof.output_commitment0 != *c_pay {
    return Err(PaymentError::WrongNote);
}
```

`contracts/committed-payment/src/lib.rs`: `c_pay` is the fingerprint of the only payment that would settle that quote. A
payment with any other amount or recipient has another fingerprint, so the contract stops it.

It is not tied to purchases. An invoice, a salary or a rent contract could use it the same way. Any Soroban contract can
import it as a crate, and [its guide](contracts/committed-payment/README.md) has an example and its limits:

```toml
committed-payment = { git = "https://github.com/JaDi03/terna" }
```

### ZK Award Proof

The buyer's browser proves that the winner has the lowest price of all the quotes that count, and shows none of them. The
contract checks the proof and refuses the award without it. The proof uses the same fingerprints as the payment, so the
price that won is the price that has to be paid.

It is a Groth16 proof over BN254 with Poseidon2 hashes, for up to 10 quotes. The circuit,
[`award.circom`](circuits/terna-award/award.circom), is ours. The contract that verifies it on Stellar is Nethermind's, built
with our circuit's key: [how the proof works](docs/how-it-works.md#the-award-proof).

### And a crate, drand-quicknet

It checks drand's public signature with Soroban's native BLS12-381 pairing. Terna uses it to open the quotes on time, and
any Soroban contract can use it to open something at a set hour and not before: [its guide](contracts/drand-quicknet/README.md).

```toml
drand-quicknet = { git = "https://github.com/JaDi03/terna" }
```

## What happens if someone cheats

| Someone tries to | What happens |
|---|---|
| Read a quote early | It cannot be opened: the key is a public signature that does not exist until the deadline has passed |
| Quote late, or change a quote | The contract refuses it |
| Award to a higher quote | The contract refuses it: there is no valid proof |
| Pay less, or pay someone else | The contract refuses it |
| Mark a good quote as invalid to leave it out | The contract cannot tell, so the award stands and can be paid. The auditor reports it as `FRAUD DETECTED`. The contract holds that supplier's deposit until the auditor signs a ruling: after a false mark it goes back to the supplier, as it does with no ruling 14 days after the deadline |
| Take a supplier off the approved list after it quoted | Only the admin of the contract can, which on Testnet is us, even after the prices open to the buyer. If it happens before the award, that quote no longer counts, even if it was the lowest. The award names that supplier on Stellar, and it can take its deposit back |
| Back a quote with the deposit proof of another | The contract refuses it: each proof is [tied to one contract, one purchase and one supplier](docs/how-it-works.md#the-contract) |
| See the prices and then cancel | The cancellation stays on Stellar and the auditor reports `FRAUD DETECTED` |

## How to run

You need Node 24 and pnpm 11.

```bash
git clone https://github.com/JaDi03/terna.git
cd terna
pnpm install
pnpm setup:testnet   # once: creates .env with a funded Testnet account and a free relayer key
pnpm dev             # the web app on http://localhost:5173 and its server on port 8787
```

The server needs two environment variables, and `pnpm setup:testnet` writes both in `.env`: `SPONSOR_SECRET`, the Testnet
account that opens the accounts of the companies, and `CHANNELS_API_KEY`, for the relayer that pays the fees.
[`.env.example`](.env.example) also has the optional ones (`HOST`, `PORT`, `DATA_DIR`, `TRUST_PROXY`) and those of
[a server with its own domain](docs/server.md), such as `TERNA_DOMAIN`.

Open http://localhost:5173. Signing in needs a browser whose passkeys can keep a secret (WebAuthn PRF); it was tested in
Chrome on Windows 10. To see that it works:

1. Open **RFQs**. The list comes from the contract on Testnet, and the page says so when no RFQ has been created yet.
2. Choose **Sign in**, write your company's name, then choose **Create a passkey**. The page shows your company's ID, which
   is the same every time you sign in with that passkey.
3. Under it you see **Apply as a supplier**. It only appears when both the server and the contract answer.

To check our deployment without a browser, run `pnpm verify` after `pnpm install`. It needs no account and ends with
`All 14 checks passed.`

The quick tests need no account either: `pnpm test:client`, `pnpm test:server`, `pnpm test:web` and `pnpm test:demo` take
about a minute in all, with internet. `cargo test --workspace --locked` needs [Rust](docs/development.md#the-contracts) and took
5 minutes the first time. [Development](docs/development.md#check-the-code) has the tests of the circuit and the scripts.

To run the guided demo instead, stop `pnpm dev`, run `pnpm demo` and open http://localhost:5174. It borrows our test
companies, so it needs no passkey.

A new supplier has to be approved by the admin of the contract, and only the auditor can open an audit. To do both
yourself, [deploy your own contracts](docs/deploy.md).

## What works today

The whole purchase is built: create it, quote, open, award, pay, return the deposits and audit. The [contracts](#a-real-purchase) are on
Testnet, and [`rfq.json`](deployments/testnet/rfq.json) and [`spp-deployments.json`](deployments/testnet/spp-deployments.json)
have their IDs. The Stellar Registry entry of the purchase contract
([published](https://stellar.expert/explorer/testnet/tx/5368dc4a956a8f66cc361eac2082671789a6bbd1094e8c56b8c41204af0298ef),
[registered](https://stellar.expert/explorer/testnet/tx/404aa298e73c1f6a6be3b01f9f2f0a324251c06e697d3a3900db0ab76441448f))
is in the channel with no reviewer, and the build is not attested. You can still check it: `stellar contract build --package terna-rfq`,
with [Stellar CLI 30.1.0](docs/development.md#the-contracts), gives the deployed Wasm byte for byte (SHA-256 `c8500535…`).

The buyer can also seal a maximum price that suppliers never see, or cancel the purchase. Less visible, but also working:

- **Two Stellar RPC nodes have to agree** before a price is sealed, a quote is marked invalid, the winner is paid or the auditor signs.
  They belong to [different operators](docs/how-it-works.md#why-two-nodes).
- **One-time accounts.** A company acts in each purchase from a new account with 0 XLM. Terna opens it and pays its fees.
- **A recovery key** opens the same balance if the passkey is lost, also from a copy of Terna on your computer. Once the pool
  is more than about 7 days old, that copy needs its older history, which today [comes from our server](docs/recovery.md).
- **A payment receipt.** The winner can give a bank or an accountant a file that proves what it was paid for one RFQ, and
  anyone can [check it](https://terna.wipdev.xyz/verify?receipt=28). It does not show its balance: [how it works](docs/how-it-works.md#payment-receipts).

  ![The receipt of RFQ 28, a purchase of the guided demo, verified: 3.00 USDC paid to Tour Supplier 1, with a link to the payment](docs/images/payment-receipt.png)

- **Signs of collusion.** The auditor's page points out patterns in the latest purchases, such as two equal prices or
  suppliers that take turns to win. They are reasons to ask, not proof.
- **The demo stays apart.** Nothing in `apps/` or `packages/` loads `demo/`, and a test checks it.

## Limits

- Testnet only. There has been no external audit, and the proof keys come from a small ceremony of ours.
- For testing: the USDC is Testnet USDC, the companies of RFQ 8 and of the guided demo are ours, and we hold the auditor's keys
  of this deployment. With [your own contracts](docs/deploy.md), you choose the auditor.
- Not built: a screen to approve suppliers, which the admin does [with the Stellar CLI](docs/deploy.md#approve-suppliers), and
  a way to bring USDC from other networks.
- The auditor can read every payment in the pool, so choosing who holds that key matters.
- The contract makes the payment exact, but it cannot force the buyer to pay. An unpaid award stays visible on Stellar.
- A browser that opens a private balance for the first time, or after a week or more, needs the pool's old history, and so
  does the audit of a purchase older than that. The public network nodes keep it for about 7 days. [On a server](docs/server.md)
  Terna keeps its own copy, already in use on our public server, and the audit page says when it relies on it. On your
  computer, `pnpm dev` asks that server for it.
- A payment receipt shows the exact amount to anyone who gets the file, and it cannot be taken back.
- Up to 10 suppliers per purchase, the size of the award circuit today. From 1 to 10,000 USDC per quote: the smallest and the
  largest deposit that our Testnet pool accepts, which the purchase contract copies.

## Built with

- **[Stellar](https://stellar.org) smart contracts (Soroban)**: the rules of every purchase. They use the native
  BLS12-381 pairing and Poseidon2 over BN254 of `soroban-sdk` 30.1, with the constants of the `soroban-poseidon` crate.
- **[Stellar Private Payments](https://github.com/NethermindEth/stellar-private-payments)**: the pool that keeps USDC
  balances and payments private, used without changes to its contracts.
- **[drand](https://drand.love)**: the public signature that opens the quotes on time. The contract checks it with our
  `drand-quicknet` crate.
- **[Circom](https://github.com/iden3/circom)**: the circuit of the award proof.
- **[OpenZeppelin Relayer](https://docs.openzeppelin.com/relayer)**: pays the network fees.

```
apps/web         the web app
apps/server      opens accounts, pays fees, closes purchases on time
packages/client  reads and writes purchases on Stellar
demo             the guided demo, apart from the app
contracts        the purchase contract and the two crates
circuits         the award proof
```

## Read more

- [How Terna works](docs/how-it-works.md): each role, the contract step by step, and who signs as the auditor.
- [If a passkey is lost, or Terna closes](docs/recovery.md): how a company gets its money back.
- [Run it on a server](docs/server.md): with your own domain, HTTPS and the pool's history.
- [Development](docs/development.md): tests, contracts and [Award circuit](docs/development.md#award-circuit).
- [Deploy the private USDC pool](docs/deploy.md#deploy-the-private-usdc-pool-testnet) and
  [Deploy the RFQ contract](docs/deploy.md#deploy-the-rfq-contract-testnet).

## License

- Terna's own code is [MIT](LICENSE). The Stellar Private Payments components (Nethermind), including the client patch in
  `vendor/spp-sdk/`, are under Apache-2.0.
- The circuits compiled with circomlib include LGPL-3.0 code. Their licenses and sources are in
  `apps/web/public/spp/dist/`, and the source of the award circuit in `circuits/terna-award/`.
- The app serves both with their notices: [`spp/NOTICE.txt`](apps/web/public/spp/NOTICE.txt), which says what we changed,
  and [`award/NOTICE.txt`](apps/web/public/award/NOTICE.txt).
