#!/usr/bin/env bash
# Builds the Groth16 verifier contract of Stellar Private Payments with the award circuit's key
# built in, and writes it to contracts/terna-rfq/vendor/award_verifier.wasm.
# Usage: scripts/build-verifier.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

die() { echo "build-verifier: $*" >&2; exit 1; }
for tool in git cargo stellar; do command -v "$tool" >/dev/null 2>&1 || die "missing '$tool'"; done
VK="$PWD/keys/verification_key.json"
OUT="$PWD/../../contracts/terna-rfq/vendor/award_verifier.wasm"
COMMIT=111c8d2fd35bcd1f5e5fec667903a66ea17cfd34

SRC=build/deps/spp-contracts
if [[ "$(git -C "$SRC" rev-parse HEAD 2>/dev/null || true)" != "$COMMIT" || ! -f "$SRC/Cargo.toml" ]]; then
  git init -q "$SRC"
  git -C "$SRC" fetch -q --depth 1 https://github.com/NethermindEth/stellar-private-payments.git "$COMMIT"
  git -C "$SRC" -c advice.detachedHead=false checkout -q "$COMMIT"
fi
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/build/verifier-target}"
(cd "$SRC" && VERIFIER_VK_JSON="$VK" stellar contract build --package circom-groth16-verifier --optimize \
  --out-dir "$CARGO_TARGET_DIR/out")
cp "$CARGO_TARGET_DIR/out/circom_groth16_verifier.wasm" "$OUT"
sha256sum "$OUT"
