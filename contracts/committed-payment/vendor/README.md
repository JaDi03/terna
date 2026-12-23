# Vendored contracts

## Pool interface

`pool_gvk.wasm` is the pool contract of
[Stellar Private Payments](https://github.com/NethermindEth/stellar-private-payments)
(Apache-2.0, Nethermind), exactly as deployed on Testnet. `committed-payment` only reads its
interface (`contractimport!`) to call `transact`; the wasm is not part of the build output.

- Pool contract: `CDTSA5Z3EW7Y35OJ2HIJT4PU2M2ICKWQXYJEBQQQMJGCCGHHOFD7KOLB` (Testnet), see
  `deployments/testnet/spp-deployments.json`.
- SHA-256: `4e223a3f9011ca1c10a1cd19c2ce6163554178e278fc3ce6cf9ac8bff73c8e7a`

Check it against the chain:

```bash
stellar contract fetch --id CDTSA5Z3EW7Y35OJ2HIJT4PU2M2ICKWQXYJEBQQQMJGCCGHHOFD7KOLB --network testnet -o pool_gvk.wasm
sha256sum pool_gvk.wasm
```
