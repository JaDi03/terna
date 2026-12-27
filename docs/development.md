# Development

## The web app and its server

The server's own two keys stay in `.env`, and what it keeps in `apps/server/data`. If Testnet was reset or that account
ran out of XLM, empty `SPONSOR_SECRET` in `.env` and run `pnpm setup:testnet` again.

To check the code, run these. Each one has to end without errors:

```bash
pnpm lint
pnpm typecheck
pnpm test:client
pnpm test:server
pnpm test:web
pnpm test:demo
pnpm build
```

The tests use simulated companies and a simulated chain. The library's seal quotes with the real drand network, so they
need internet, and they send no transactions.

`packages/client/src/generated` is the typed client of the RFQ contract. After deploying a contract
with a new interface, regenerate it with `packages/client/scripts/generate-contract.sh testnet`
(Bash, `jq` and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli)).

## The contracts

Requirements: Rust installed with [rustup](https://rustup.rs) (it fetches the toolchain pinned in
`rust-toolchain.toml`). Building the wasm also needs the
[Stellar CLI](https://developers.stellar.org/docs/tools/cli). It writes its version into the wasm: use 30.1.0
to get the hash in `deployments/testnet/rfq.json`.

```bash
pnpm test:contracts                             # cargo test --workspace --locked
stellar contract build --package terna-rfq      # writes target/wasm32v1-none/release/terna_rfq.wasm
```

The tests use a simulated pool that moves the token but does not check proofs, a real drand
beacon, and real award proofs checked by the real verifier contract. The pool interface
is in `contracts/committed-payment/vendor` and the verifier in `contracts/terna-rfq/vendor`, with their source and hash.

## Award circuit

Requirements: the ones in [How to run](../README.md#how-to-run), Bash with `git` (Linux, macOS or WSL) and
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
