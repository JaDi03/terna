# Deploy your own contracts

You only need this to run your own copy on Testnet, as its admin or its auditor. The app in this repository already
uses the contracts in `deployments/testnet`.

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

Terna's public server only keeps the history of the contracts in this repository. For yours, start [your own
server](server.md) within 7 days of deploying it: after that, the public nodes no longer have the beginning. Then put
its address and your pool's ID in `deployments/testnet/bootnode.json`, so that `pnpm dev` asks your server.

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

## Approve suppliers

The app uses the contract in `deployments/testnet/rfq.json`. A company that asks to be a supplier can
be invited once the contract admin approves it, with the ID and name the company shows on screen:

```bash
stellar contract invoke --id <contractId in rfq.json> --source <admin> --network testnet -- \
  add_supplier --identity <company ID> --name '<company name>'
```

Only the admin of the contract can do this. Holding a private balance needs no approval.

## Audit

To audit, load the `auditor.json` of the contract on the Auditor page. Only whoever deployed it has that file:
to get one, deploy your own.
