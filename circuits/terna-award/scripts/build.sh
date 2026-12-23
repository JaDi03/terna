#!/usr/bin/env bash
# Fetches the pinned circuit libraries and compiles the award circuit and its test helper to build/.
# Usage: scripts/build.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

die() { echo "build: $*" >&2; exit 1; }
for tool in circom git; do command -v "$tool" >/dev/null 2>&1 || die "missing '$tool' (see README, Award circuit)"; done
circom --version | grep -q ' 2\.2\.3$' || die "needs circom 2.2.3, found: $(circom --version)"

# fetch <name> <repo> <commit> <path>: one path of a repository at a pinned commit
fetch() {
  local dir="build/deps/$1"
  if [[ "$(cat "$dir/.pinned" 2>/dev/null || true)" != "$3" ]]; then
    git init -q "$dir"
    git -C "$dir" fetch -q --depth 1 --filter=blob:none "$2" "$3"
    git -C "$dir" -c advice.detachedHead=false checkout -q FETCH_HEAD -- "$4"
    echo "$3" > "$dir/.pinned"
  fi
}
# the same Poseidon2 the pool uses for its note commitments, at the commit of deployments/testnet/pool.json
fetch spp https://github.com/NethermindEth/stellar-private-payments.git \
  111c8d2fd35bcd1f5e5fec667903a66ea17cfd34 circuits/src/poseidon2
fetch circomlib https://github.com/iden3/circomlib.git \
  35e54ea21da3e8762557234298dbb553c175ea8d circuits

circom award.circom --r1cs --wasm -o build -l build/deps/spp/circuits/src -l build/deps/circomlib
circom test/hashes.circom --wasm -o build -l build/deps/spp/circuits/src -l build/deps/circomlib
