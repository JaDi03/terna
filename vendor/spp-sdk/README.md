# Stellar Private Payments SDK, with Terna's changes

The web app serves this build from `apps/web/public/spp`, without bundling it: its prover starts its
own threads and needs its files as they are.

- Source: https://github.com/NethermindEth/stellar-private-payments, commit
  `95f1e4590b3ef0bec5d836d2f51d2b47b42e290e`, version 0.5.0, Apache-2.0.
- Changes: `terna.patch`. A note can be created with a chosen blinding, a pool transaction can be
  proven without sending it, a note can be added from its amount and blinding, and the prover accepts
  an application's own circuit and has 120 seconds for each proof instead of 30.
- Two circuits are included: the one of Terna's pool (`policy_tx_2_2_gvk_T`) and `keyOwnership`, which
  the SDK always prepares. Compiled circuits contain
  circomlib (LGPL-3.0): the licenses are in `dist/licenses`, and their source is
  `dist/circuits/source-bundle.tar.gz`.

To rebuild it, on Linux with clang 18 and wasm-bindgen 0.2.128:

```bash
git clone https://github.com/NethermindEth/stellar-private-payments.git && cd stellar-private-payments
git checkout 95f1e4590b3ef0bec5d836d2f51d2b47b42e290e
git apply <terna>/vendor/spp-sdk/terna.patch
make circuits GRAPHS=1
bash sdk/web/scripts/build.sh
```

The local build path was replaced in the compiled files.
