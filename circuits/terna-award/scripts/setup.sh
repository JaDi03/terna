#!/usr/bin/env bash
# Runs the trusted setup of the award circuit and writes its proving and verification keys to
# keys/. Testnet only: one contribution, closed with a public drand beacon. Whoever ran it could
# forge proofs if they kept the discarded randomness, so real money needs a ceremony with
# independent contributors.
# Usage: scripts/setup.sh [--replace]
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

die() { echo "setup: $*" >&2; exit 1; }
for tool in node curl b2sum sha256sum jq; do command -v "$tool" >/dev/null 2>&1 || die "missing '$tool'"; done
[[ ! -f keys/award.zkey || "${1:-}" == --replace ]] \
  || die "keys/award.zkey exists; new keys need a new verifier contract. Pass --replace to do that on purpose"

# the keys must belong to the circuit as it is now
scripts/build.sh

snarkjs() { node node_modules/snarkjs/build/cli.cjs "$@"; }

# public Powers of Tau of the Hermez ceremony; hash from the snarkjs 0.8.1 README
PTAU=build/powersOfTau28_hez_final_14.ptau
PTAU_HASH=eeefbcf7c3803b523c94112023c7ff89558f9b8e0cf5d6cdcba3ade60f168af4a181c9c21774b94fbae6c90411995f7d854d02ebd93fb66043dbb06f17a831c1
ptau_ok() { [[ -f "$PTAU" && "$(b2sum "$PTAU" | cut -c1-128)" == "$PTAU_HASH" ]]; }
# an interrupted download is fetched again
ptau_ok || curl -sSfLo "$PTAU" "https://circom.info/$(basename "$PTAU")"
ptau_ok || die "wrong hash for $PTAU"

snarkjs groth16 setup build/award.r1cs "$PTAU" build/award_0.zkey
snarkjs zkey contribute build/award_0.zkey build/award_1.zkey --name=terna \
  -e="$(head -c 48 /dev/urandom | base64 | tr -d '\n')"

# a drand quicknet round published after the contribution, so nobody could choose it
DRAND=https://api.drand.sh/52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971
ROUND=$(( $(curl -sSf "$DRAND/public/latest" | jq -er .round) + 5 ))
sleep 20
BEACON="$(curl -sSf "$DRAND/public/$ROUND" | jq -er .randomness)"
snarkjs zkey beacon build/award_1.zkey build/award.zkey "$BEACON" 10 --name="drand quicknet $ROUND"

snarkjs zkey verify build/award.r1cs "$PTAU" build/award.zkey | grep -q 'ZKey Ok!' || die "the new key does not verify"
snarkjs zkey export verificationkey build/award.zkey build/verification_key.json
rm build/award_0.zkey build/award_1.zkey
mv build/award.zkey build/verification_key.json keys/
jq -n --argjson round "$ROUND" --arg beacon "$BEACON" --arg zkey "$(sha256sum keys/award.zkey | cut -d' ' -f1)" \
  '{drandRound:$round, beacon:$beacon, beaconIterationsExp:10, zkeySha256:$zkey}' > keys/ceremony.json
echo "keys written to keys/; rebuild the verifier with scripts/build-verifier.sh" >&2
