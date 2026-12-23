# Vendored contracts

## Pool interface

`pool_gvk.wasm` is the pool contract of
[Stellar Private Payments](https://github.com/NethermindEth/stellar-private-payments)
(Apache-2.0, Nethermind), exactly as deployed on Testnet. `terna-rfq` only reads its interface
(`contractimport!`) to call `transact`; the wasm is not part of the `terna-rfq` build output.

- Pool contract: `CDTSA5Z3EW7Y35OJ2HIJT4PU2M2ICKWQXYJEBQQQMJGCCGHHOFD7KOLB` (Testnet), see
  `deployments/testnet/spp-deployments.json`.
- SHA-256: `4e223a3f9011ca1c10a1cd19c2ce6163554178e278fc3ce6cf9ac8bff73c8e7a`

Check it against the chain:

```bash
stellar contract fetch --id CDTSA5Z3EW7Y35OJ2HIJT4PU2M2ICKWQXYJEBQQQMJGCCGHHOFD7KOLB --network testnet -o pool_gvk.wasm
sha256sum pool_gvk.wasm
```

## Award verifier

`award_verifier.wasm` is the `circom-groth16-verifier` contract of the same project (commit
`111c8d2fd35bcd1f5e5fec667903a66ea17cfd34`), built with the verification key in
`circuits/terna-award/keys/verification_key.json`. `scripts/deploy-rfq.sh` deploys it and the
`terna-rfq` tests run against it.

- SHA-256: `471c9765c3810a88e0f14d121c4a394b0ee856a9b0be15b5ec2f53eb350e1118`

Rebuild it with `circuits/terna-award/scripts/build-verifier.sh`.
