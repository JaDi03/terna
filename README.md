# Terna

Sealed-bid procurement for businesses on Stellar. A buyer asks approved suppliers for quotes, every
quote stays sealed until the deadline and private after it, the buyer pays the winner in USDC
without exposing the amount, and an auditor can check that the lowest valid quote won and was paid
in full.

## Status

Work in progress. The private USDC pool and the RFQ contract are deployed on Testnet (contract IDs in
`deployments/testnet/spp-deployments.json` and `deployments/testnet/rfq.json`), with the circuit that proves each
award. The client library (`packages/client`) holds what the app will do with them: a company's keys, sealed
quotes, awards, private payments and withdrawals, and the auditor's checks, verdicts and signatures. The server
(`apps/server`) opens the accounts and pays the network fees, so a company needs no wallet and no XLM. It
closes each RFQ after its deadline, expires it when the buyer decides nothing in 7 days, so deposits can go
back, and keeps the contract's events, which the public RPC forgets after about 7 days. The web app does not
exist yet. Each part is added with its own change, and this README is updated with it.

The price a supplier asks for is its **quote**. The code and the contract call it a `bid`, and the security
deposit a `bond`.

## How to run

Requirements: Node 24 and pnpm 11 (see `.nvmrc` and `packageManager` in `package.json`).

```bash
pnpm install
pnpm setup:testnet   # once: creates .env with a funded Testnet account and a free relayer key
pnpm dev             # the server on http://127.0.0.1:8787
```

There is no web app to open yet. To see that the server works, open http://127.0.0.1:8787/api/events: `until` is
the last Testnet ledger it has read, and it grows every minute. The server never receives a company's keys, a price or a
readable request. Its own two keys stay in `.env`, and what it keeps in `apps/server/data`. If Testnet was reset or
that account ran out of XLM, empty `SPONSOR_SECRET` in `.env` and run `pnpm setup:testnet` again.

To check a change:

```bash
pnpm lint
pnpm typecheck
pnpm test:client
pnpm test:server
```

The tests use simulated companies and a simulated chain. The library's seal quotes with the real drand network,
so they need internet, and they send no transactions.

`packages/client/src/generated` is the typed client of the RFQ contract. After deploying a contract
with a new interface, regenerate it with `packages/client/scripts/generate-contract.sh testnet`
(Bash, `jq` and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli)).

## Build and test the RFQ contract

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

No price is ever public. The contract cannot tell whether an envelope marked invalid really was; the
auditor opens the same envelopes. The quote of a supplier the operator removes from the list before the
award does not count either, and the award event names that supplier. A false mark never costs the supplier its deposit, but the award made
with it stands, and the auditor reports it.

Step 5 is one check, in `contracts/terna-rfq/src/committed_payment.rs`:

```rust
if proof.output_commitment0 != *c_pay {
    return Err(PaymentError::WrongNote);
}
```

A supplier's commitment, `c_pay`, is the fingerprint of the pool note that would pay its quote: its
price, to its key. The pool proves that the payment creates the note it declares, so comparing the
two fingerprints is enough to know the amount and the recipient are right without seeing either.
The module knows nothing about purchases, so other contracts can use it as it is.

Requirements: Rust installed with [rustup](https://rustup.rs) (it fetches the toolchain pinned in
`rust-toolchain.toml`). Building the wasm also needs the
[Stellar CLI](https://developers.stellar.org/docs/tools/cli). It writes its version into the wasm: use 30.1.0
to get the hash in `deployments/testnet/rfq.json`.

```bash
pnpm test:contracts                             # cargo test -p terna-rfq --locked
stellar contract build --package terna-rfq      # writes target/wasm32v1-none/release/terna_rfq.wasm
```

The tests use a simulated pool that moves the token but does not check proofs, a real drand
beacon, and real award proofs checked by the real verifier contract. The pool interface and the
verifier are in `contracts/terna-rfq/vendor` with their source and hash.

## Award circuit

`circuits/terna-award/award.circom` proves that an award is right without showing any price: every
valid quote matches its commitment, every valid quote is inside the pool's limits, and the winner's price
is the lowest and within the buyer's maximum. It can also prove that no quote fits. It handles up to
10 quotes and uses the same hash as the pool, so a quote's commitment is also the note that pays it.

Requirements: the ones in "How to run", Bash with `git` (Linux, macOS or WSL) and
[circom 2.2.3](https://github.com/iden3/circom/releases/tag/v2.2.3) on the `PATH`.

```bash
pnpm --filter @terna/award-circuit build   # fetches the pinned circuit libraries and compiles
pnpm test:circuits                         # real proofs, honest and dishonest
```

The proving and verification keys are in `circuits/terna-award/keys`. They come from the public
Hermez Powers of Tau, one contribution of ours and a public drand beacon (`keys/ceremony.json`).
That is enough for Testnet only: real money needs a setup with independent contributors. A change
to the circuit needs new keys, verifier and test proofs, in this order:

```bash
cd circuits/terna-award
scripts/setup.sh --replace     # compiles the circuit first; also needs curl, jq, b2sum and sha256sum
scripts/build-verifier.sh      # also needs Rust and the Stellar CLI
pnpm vectors
```

## Deploy the private USDC pool (Testnet)

Payments run inside a USDC pool of
[Stellar Private Payments](https://github.com/NethermindEth/stellar-private-payments). Its settings
live in `deployments/testnet/pool.json`: anyone can deposit, transfer and withdraw without asking,
the auditor's Global View Key can read every payment, and the
pool charges no fee. The fee and the deposit limits cannot change after deployment.

Requirements: Bash on Linux, macOS or WSL (Git Bash on Windows lacks `jq` and `bc`), `git`, `jq`,
`bc`, a C compiler (`cc`, `ar`), the [Stellar CLI](https://developers.stellar.org/docs/tools/cli)
and Rust installed with [rustup](https://rustup.rs) (it fetches the toolchain and the
`wasm32v1-none` target that Stellar Private Payments pins). On Ubuntu or WSL:
`sudo apt install git jq bc build-essential`. The script builds the pool contracts from the pinned
commit of Stellar Private Payments, which publishes no contracts release yet, with two parallel
jobs (set `CARGO_BUILD_JOBS` to change it).

```bash
stellar keys generate terna-deployer --network testnet --fund
scripts/deploy-pool.sh testnet --deployer terna-deployer --gvk-dir ~/.config/terna/testnet-gvk
```

The deployer becomes the pool admin. `--gvk-dir` must be outside any git repository: the script
writes the auditor's private key `gvk-private.json` there, or reuses the one it finds. Back it up
somewhere private: it cannot be recovered or rotated, and anyone who gets it can read the whole
history of the pool. The script writes the contract IDs to
`deployments/testnet/spp-deployments.json` and the auditor's public key to
`deployments/testnet/gvk-public.json`.

Once that manifest exists the script refuses to run again, because each run deploys a new pool.
Pass `--replace` to deploy a new one on purpose. If the deployment's final check fails, the script
still writes the manifest: check the pool with Stellar Private Payments'
`deployments/scripts/verify-deployment.sh` before using it. Tests for the script's own checks:
`pnpm test:scripts`.

## Deploy the RFQ contract (Testnet)

The RFQ contract works against the pool deployed in the previous section: the script takes the
pool and its token from `deployments/testnet/spp-deployments.json`, and the smallest and largest
amount from `deployments/testnet/pool.json`. No deposit or awarded price can go outside those limits.
It deploys two contracts: the award verifier in `contracts/terna-rfq/vendor`, then the RFQ
contract, which only accepts awards that verifier approves.

Requirements: Bash on Linux, macOS or WSL, `jq`, `sha256sum`, the Stellar CLI and Rust as above.

The repository already holds the contract IDs of our own Testnet deployment, so in a clone both deploy scripts
stop unless you pass `--replace`. The RFQ contract keeps its pool for life: after deploying a new pool, deploy
a new RFQ contract too.

First make the auditor's file. This writes `auditor.json` next to `gvk-private.json` and prints the two public
values of the next command. `gvk-private.json` is on the machine that deployed the pool: give it to whoever audits
in private and keep no copy. They run this on their own machine, back the file up and send you only the two
public values:

```bash
pnpm auditor-keys ~/.config/terna/testnet-gvk
```

```bash
scripts/deploy-rfq.sh testnet --deployer terna-deployer \
  --auditor-identity <64 hex characters> --auditor-enc-pk <64 hex characters>
```

The deployer becomes the contract admin, which can only add and remove suppliers.
`--auditor-identity` is the auditor's Ed25519 public key, the only key that can anchor audit
reports, rule on invalid marks and sign whose deposit reached the contract without a quote;
`--auditor-enc-pk` is the public key the apps seal the inner layer of each envelope to. It comes from
the pool's Global View Key: with any other value the auditor can never open a quote, and the script cannot
tell. Use the two values `pnpm auditor-keys` prints, as they are.
Both are fixed for the life of the contract. The script builds the contract, deploys it, writes
`deployments/testnet/rfq.json` and reads the configuration back from the chain. Like the pool
script, it refuses to run again once that file exists unless you pass `--replace`.

Contract data stays live for 30 days after it was last written and the contract itself for 7 after its last use; after
that the network archives it and the next call restores it. `stellar contract extend` keeps it
live for longer.

## License

[MIT](LICENSE)
