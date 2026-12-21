# Terna

Sealed-bid procurement for businesses on Stellar. A buyer asks approved suppliers for quotes, every
quote stays sealed until the deadline and private after it, the buyer pays the winner in USDC
without exposing the amount, and an auditor can check that the lowest valid quote won and was paid
in full.

## Status

Work in progress. The private USDC pool is deployed on Testnet (contract IDs in
`deployments/testnet/spp-deployments.json`); the RFQ contract and the app do not exist yet. Each
part is added with its own change, and this README is updated with it.

## How to run

Requirements: Node 24 and pnpm 11 (see `.nvmrc` and `packageManager` in `package.json`).

```bash
pnpm install
pnpm lint
pnpm typecheck
```

There is no demo to start yet.

## Deploy the private USDC pool (Testnet)

Payments run inside a USDC pool of
[Stellar Private Payments](https://github.com/NethermindEth/stellar-private-payments). Its settings
live in `deployments/testnet/pool.json`: only notes whose key is on the pool's allowlist can be
deposited, transferred or withdrawn, the auditor's Global View Key can read every payment, and the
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

## License

[MIT](LICENSE)
