#!/usr/bin/env bash
# Deploys the award proof verifier, then builds and deploys the terna-rfq contract against the
# pool in deployments/<network>/spp-deployments.json, and writes deployments/<network>/rfq.json.
# Usage: scripts/deploy-rfq.sh <network> --deployer <identity> --auditor-identity <hex>
#        --auditor-enc-pk <hex> [--replace]

set -euo pipefail

die() { echo "deploy-rfq: $*" >&2; exit 1; }
step() { echo "==> $*" >&2; }
need() { command -v "$1" >/dev/null 2>&1 || die "missing '$1' (see README, Deploy the RFQ contract)"; }

usage() {
  cat >&2 <<'USAGE'
Usage: scripts/deploy-rfq.sh <network> --deployer <identity> --auditor-identity <hex>
                             --auditor-enc-pk <hex> [--replace]

  network             Stellar CLI network name with a deployments/<network>/spp-deployments.json
  --deployer          Stellar CLI identity (not a secret key) that pays for the deployment and
                      becomes the contract admin, who manages the supplier list
  --auditor-identity  Auditor's Ed25519 public key, 64 hex characters; it signs anchors and rulings
  --auditor-enc-pk    Auditor's encryption public key, 64 hex characters; apps seal the inner
                      envelope layer to it. It must come from the pool's Global View Key:
                      this script cannot check it, and with any other value the auditor
                      can never open a quote
  --replace           Deploy new contracts even if deployments/<network>/rfq.json exists.
                      The old ones keep running but this repository stops pointing to them.
USAGE
  exit 2
}

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

[[ $# -ge 1 && "$1" != -* ]] || usage
NETWORK="$1"; shift
DEPLOYER=""
AUDITOR_ID=""
AUDITOR_ENC=""
REPLACE=false
value() { [[ $# -ge 2 && -n "$2" && "$2" != -* ]] || die "$1 needs a value"; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --deployer) value "$@"; DEPLOYER="$2"; shift 2 ;;
    --auditor-identity) value "$@"; AUDITOR_ID="$2"; shift 2 ;;
    --auditor-enc-pk) value "$@"; AUDITOR_ENC="$2"; shift 2 ;;
    --replace) REPLACE=true; shift ;;
    -h|--help) usage ;;
    *) die "unknown option: $1" ;;
  esac
done
[[ "$NETWORK" =~ ^[A-Za-z0-9_-]+$ ]] || die "invalid network name: $NETWORK"
[[ -n "$DEPLOYER" ]] || die "--deployer is required"
# a secret key on the command line is visible to every process on the machine
if [[ "$DEPLOYER" =~ ^S[A-Z2-7]{55}$ ]]; then
  die "--deployer takes a Stellar CLI identity name, not a secret key (stellar keys add <name>)"
fi
[[ "$AUDITOR_ID" =~ ^[0-9a-fA-F]{64}$ ]] || die "--auditor-identity must be 64 hex characters"
[[ "$AUDITOR_ENC" =~ ^[0-9a-fA-F]{64}$ ]] || die "--auditor-enc-pk must be 64 hex characters"
AUDITOR_ID="$(printf '%s' "$AUDITOR_ID" | tr A-F a-f)"
AUDITOR_ENC="$(printf '%s' "$AUDITOR_ENC" | tr A-F a-f)"

for tool in stellar jq sha256sum; do need "$tool"; done

POOL_MANIFEST="$REPO_DIR/deployments/$NETWORK/spp-deployments.json"
POOL_CONFIG="$REPO_DIR/deployments/$NETWORK/pool.json"
[[ -f "$POOL_MANIFEST" ]] || die "no pool deployed on '$NETWORK': $POOL_MANIFEST (see README, Deploy the private USDC pool)"
[[ -f "$POOL_CONFIG" ]] || die "no pool settings for '$NETWORK': $POOL_CONFIG"
jq -e '.pools | length == 1' "$POOL_MANIFEST" >/dev/null \
  || die "$POOL_MANIFEST must list exactly one pool"
POOL_ID="$(jq -er '.pools[0].poolContractId' "$POOL_MANIFEST")" || die "no poolContractId in $POOL_MANIFEST"
TOKEN_ID="$(jq -er '.pools[0].tokenContractId' "$POOL_MANIFEST")" || die "no tokenContractId in $POOL_MANIFEST"
MIN_AMOUNT="$(jq -er '.minDeposit' "$POOL_CONFIG")" || die "no minDeposit in $POOL_CONFIG"
MAX_AMOUNT="$(jq -er '.maxDeposit' "$POOL_CONFIG")" || die "no maxDeposit in $POOL_CONFIG"

VERIFIER_WASM="$REPO_DIR/contracts/terna-rfq/vendor/award_verifier.wasm"
[[ -f "$VERIFIER_WASM" ]] || die "missing $VERIFIER_WASM (see README, Award circuit)"
VERIFIER_HASH="$(sha256sum "$VERIFIER_WASM" | cut -d' ' -f1)"

OUT="$REPO_DIR/deployments/$NETWORK/rfq.json"
if [[ -f "$OUT" && "$REPLACE" != true ]]; then
  die "$OUT already exists; a new run deploys new contracts. Pass --replace to do that on purpose"
fi

ADMIN="$(stellar keys address "$DEPLOYER")" || die "unknown Stellar CLI identity: $DEPLOYER"

export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
step "build terna-rfq"
(cd "$REPO_DIR" && stellar contract build --package terna-rfq >&2) || die "build failed"
WASM="${CARGO_TARGET_DIR:-$REPO_DIR/target}/wasm32v1-none/release/terna_rfq.wasm"
[[ -f "$WASM" ]] || die "build did not produce $WASM"
WASM_HASH="$(sha256sum "$WASM" | cut -d' ' -f1)"

contract_id() {
  local id
  id="$(printf '%s' "$1" | tail -n 1 | tr -d '[:space:]')"
  [[ "$id" =~ ^C[A-Z2-7]{55}$ ]] || die "deploy returned no contract id: $1"
  echo "$id"
}

step "deploy the award verifier (wasm $VERIFIER_HASH) on $NETWORK"
VERIFIER_OUT="$(stellar contract deploy --wasm "$VERIFIER_WASM" --source "$DEPLOYER" --network "$NETWORK")" \
  || die "verifier deploy failed; nothing in this repository changed"
VERIFIER_ID="$(contract_id "$VERIFIER_OUT")" || exit 1
step "award verifier: $VERIFIER_ID"

CONFIG_JSON="$(jq -cn \
  --arg admin "$ADMIN" --arg pool "$POOL_ID" --arg token "$TOKEN_ID" --arg verifier "$VERIFIER_ID" \
  --arg aid "$AUDITOR_ID" --arg aenc "$AUDITOR_ENC" \
  --arg min "$MIN_AMOUNT" --arg max "$MAX_AMOUNT" \
  '{admin:$admin, pool:$pool, token:$token, award_verifier:$verifier, auditor_identity:$aid, auditor_enc_pk:$aenc,
    min_amount:$min, max_amount:$max}')"

step "deploy terna-rfq (wasm $WASM_HASH) on $NETWORK"
CONTRACT_OUT="$(stellar contract deploy --wasm "$WASM" --source "$DEPLOYER" --network "$NETWORK" \
  -- --config "$CONFIG_JSON")" || die "deploy failed; nothing in this repository changed"
CONTRACT_ID="$(contract_id "$CONTRACT_OUT")" || exit 1

jq -n --arg network "$NETWORK" --arg id "$CONTRACT_ID" --arg wasm "$WASM_HASH" \
  --arg vwasm "$VERIFIER_HASH" \
  --argjson config "$CONFIG_JSON" \
  '{network:$network, contractId:$id, wasmSha256:$wasm, verifierWasmSha256:$vwasm, config:$config}' > "$OUT"
step "manifest written to $OUT"

# the contract exists from here on, so the manifest stays even if this check fails
step "read the configuration back from the chain"
ONCHAIN="$(stellar contract invoke --id "$CONTRACT_ID" --source "$DEPLOYER" --network "$NETWORK" \
  --send no -- get_config)" || die "deployed $CONTRACT_ID but cannot read its configuration back"
if ! jq -e --argjson want "$CONFIG_JSON" \
  '.admin == $want.admin and .pool == $want.pool and .token == $want.token
   and .award_verifier == $want.award_verifier
   and .auditor_identity == $want.auditor_identity and .auditor_enc_pk == $want.auditor_enc_pk
   and (.min_amount | tostring) == $want.min_amount and (.max_amount | tostring) == $want.max_amount' \
  <<<"$ONCHAIN" >/dev/null; then
  die "deployed $CONTRACT_ID but its on-chain configuration differs: $ONCHAIN"
fi
step "deployed $CONTRACT_ID"
