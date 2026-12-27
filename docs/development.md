# Development

## The web app and its server

The server's own two keys stay in `.env`, and what it keeps in `apps/server/data`. If Testnet was reset or that account
ran out of XLM, empty `SPONSOR_SECRET` in `.env` and run `pnpm setup:testnet` again.

## The guided demo

`pnpm demo` opens the app with the guided demo on http://localhost:5174, next to Terna's server on port 8787. Stop `pnpm dev`
first: both use that server. The demo's code is in `demo/`, and nothing in `apps/` or `packages/` loads it. Its test
companies and the auditor's signature come from our public demo, which lends them to one visitor at a time.

A contract of your own needs its own demo server. Fill in `demo/.env` with `pnpm setup:demo`,
[approve both suppliers](deploy.md#approve-suppliers), and set `DEMO_MODE=1` and the path of your `auditor.json` in
`AUDITOR_FILE`. Then leave this running in another terminal:

```bash
pnpm --filter @terna/demo-server start
```

`pnpm demo` looks for it on port 8788. To use one at another address, set the variable `DEMO_URL` in the terminal first.

## Check the code

These run right after `pnpm install`, with no `.env` and no Testnet account. Each one has to end without errors:

```bash
pnpm verify        # checks our contracts and RFQ 8 on Testnet, so it fails in a copy with contracts of its own
pnpm lint
pnpm typecheck
pnpm test:client
pnpm test:server
pnpm test:web
pnpm test:demo
pnpm build
pnpm build:demo
```

The tests use simulated companies and a simulated chain, and send no transactions. Those of the client and of the demo use the
real drand network, so they need internet.

The rest need no `.env` or account either, but they do need other tools: `pnpm test:scripts` needs Bash, `jq` and `bc`,
`pnpm test:contracts` needs [Rust](#the-contracts), and `pnpm test:circuits` needs [circom](#award-circuit) and a build first.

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
