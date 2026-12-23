#!/usr/bin/env bash
# Tests for scripts/deploy-rfq.sh with a stand-in Stellar CLI: they check the script's own
# guards, not a real deployment.
# Usage: bash scripts/deploy-rfq.test.sh
# `cond && ok || ko` is safe here: ok always returns 0.
# shellcheck disable=SC2015

set -euo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/deploy-rfq.sh"
ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
PASS=0
FAIL=0

ok() { PASS=$((PASS + 1)); echo "ok   $1"; }
ko() { FAIL=$((FAIL + 1)); echo "FAIL $1"; [[ -z "${2:-}" ]] || echo "     $2"; }

ADMIN=GDEPLOYERXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
CID=CRFQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
VID=CVERIFIERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AID="$(printf 'a%.0s' {1..64})"
AENC="$(printf 'b%.0s' {1..64})"

# stand-in Stellar CLI: FAKE_DEPLOY_RC fails the contract deploy, FAKE_VERIFIER_RC the verifier's, FAKE_ONCHAIN overrides get_config
mkdir -p "$ROOT/bin"
cat > "$ROOT/bin/stellar" <<EOF
#!/usr/bin/env bash
case "\$1 \$2" in
  "keys address") [[ "\$3" == "known-deployer" ]] && echo $ADMIN && exit 0; exit 1 ;;
  "contract build")
    mkdir -p "\$CARGO_TARGET_DIR/wasm32v1-none/release"
    echo wasm > "\$CARGO_TARGET_DIR/wasm32v1-none/release/terna_rfq.wasm" ;;
  "contract deploy")
    if [[ "\$*" == *award_verifier.wasm* ]]; then
      [[ "\${FAKE_VERIFIER_RC:-0}" == 0 ]] || exit "\$FAKE_VERIFIER_RC"
      echo $VID; exit 0
    fi
    [[ "\${FAKE_DEPLOY_RC:-0}" == 0 ]] || exit "\$FAKE_DEPLOY_RC"
    while [[ \$# -gt 0 && "\$1" != "--config" ]]; do shift; done
    printf '%s' "\$2" > "\$CARGO_TARGET_DIR/constructor.json"
    echo "Deployed!" >&2; echo $CID ;;
  "contract invoke")
    if [[ -n "\${FAKE_ONCHAIN:-}" ]]; then echo "\$FAKE_ONCHAIN"; else cat "\$CARGO_TARGET_DIR/constructor.json"; fi ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$ROOT/bin/stellar"
export PATH="$ROOT/bin:$PATH"

# a fresh copy of this repository's script and pool settings for each case
new_repo() {
  REPO="$ROOT/repo-$1"
  mkdir -p "$REPO/scripts" "$REPO/deployments/testnet" "$REPO/contracts/terna-rfq/vendor"
  echo verifier > "$REPO/contracts/terna-rfq/vendor/award_verifier.wasm"
  cp "$SCRIPT" "$REPO/scripts/deploy-rfq.sh"
  echo '{"minDeposit":"10000000","maxDeposit":"100000000000"}' > "$REPO/deployments/testnet/pool.json"
  echo '{"pools":[{"poolContractId":"CPOOL","tokenContractId":"CTOKEN"}]}' \
    > "$REPO/deployments/testnet/spp-deployments.json"
  export CARGO_TARGET_DIR="$ROOT/target-$1"
}
run() { OUT="$("$REPO/scripts/deploy-rfq.sh" "$@" 2>&1)" && RC=0 || RC=$?; }
M() { echo "$REPO/deployments/testnet/rfq.json"; }

new_repo value
run testnet --deployer --auditor-identity "$AID" --auditor-enc-pk "$AENC"
[[ $RC -ne 0 && "$OUT" == *"--deployer needs a value"* ]] && ok "an option is not taken as a value" \
  || ko "an option is not taken as a value" "$OUT"

new_repo seed
run testnet --deployer "SA$(printf 'A%.0s' {1..54})" --auditor-identity "$AID" --auditor-enc-pk "$AENC"
[[ $RC -ne 0 && "$OUT" == *"not a secret key"* ]] && ok "a secret key as deployer is refused" \
  || ko "a secret key as deployer is refused" "$OUT"

new_repo hex
run testnet --deployer known-deployer --auditor-identity abc --auditor-enc-pk "$AENC"
[[ $RC -ne 0 && "$OUT" == *"64 hex characters"* ]] && ok "an auditor key that is not 32 bytes of hex is refused" \
  || ko "an auditor key that is not 32 bytes of hex is refused" "$OUT"

new_repo ident
run testnet --deployer nobody --auditor-identity "$AID" --auditor-enc-pk "$AENC"
[[ $RC -ne 0 && "$OUT" == *"unknown Stellar CLI identity"* && ! -d "$CARGO_TARGET_DIR" ]] \
  && ok "an unknown identity stops before building" \
  || ko "an unknown identity stops before building" "$OUT"

new_repo nopool
rm "$REPO/deployments/testnet/spp-deployments.json"
run testnet --deployer known-deployer --auditor-identity "$AID" --auditor-enc-pk "$AENC"
[[ $RC -ne 0 && "$OUT" == *"no pool deployed"* ]] && ok "a network without a pool is refused" \
  || ko "a network without a pool is refused" "$OUT"

new_repo twopools
echo '{"pools":[{"poolContractId":"C1","tokenContractId":"T1"},{"poolContractId":"C2","tokenContractId":"T2"}]}' \
  > "$REPO/deployments/testnet/spp-deployments.json"
run testnet --deployer known-deployer --auditor-identity "$AID" --auditor-enc-pk "$AENC"
[[ $RC -ne 0 && "$OUT" == *"exactly one pool"* ]] && ok "an ambiguous pool manifest is refused" \
  || ko "an ambiguous pool manifest is refused" "$OUT"

new_repo ok
run testnet --deployer known-deployer --auditor-identity "$(printf 'A%.0s' {1..64})" --auditor-enc-pk "$AENC"
[[ $RC -eq 0 && "$(jq -r .contractId "$(M)")" == "$CID" ]] \
  && [[ "$(jq -c .config "$(M)")" == "{\"admin\":\"$ADMIN\",\"pool\":\"CPOOL\",\"token\":\"CTOKEN\",\"award_verifier\":\"$VID\",\"auditor_identity\":\"$AID\",\"auditor_enc_pk\":\"$AENC\",\"min_amount\":\"10000000\",\"max_amount\":\"100000000000\"}" ]] \
  && ok "a first run deploys with the verifier and the pool, token and limits of the pool settings" \
  || ko "a first run deploys with the verifier and the pool, token and limits of the pool settings" "$OUT"

before="$(cat "$(M)")"
run testnet --deployer known-deployer --auditor-identity "$AID" --auditor-enc-pk "$AENC"
[[ $RC -ne 0 && "$OUT" == *"--replace"* && "$(cat "$(M)")" == "$before" ]] \
  && ok "a second run without --replace changes nothing" \
  || ko "a second run without --replace changes nothing" "$OUT"

new_repo deployfail
OUT="$(FAKE_DEPLOY_RC=1 "$REPO/scripts/deploy-rfq.sh" testnet --deployer known-deployer \
  --auditor-identity "$AID" --auditor-enc-pk "$AENC" 2>&1)" && RC=0 || RC=$?
[[ $RC -ne 0 && "$OUT" == *"nothing in this repository changed"* && ! -f "$(M)" ]] \
  && ok "a failed deploy leaves the repository unchanged" \
  || ko "a failed deploy leaves the repository unchanged" "$OUT"

new_repo verifierfail
OUT="$(FAKE_VERIFIER_RC=1 "$REPO/scripts/deploy-rfq.sh" testnet --deployer known-deployer \
  --auditor-identity "$AID" --auditor-enc-pk "$AENC" 2>&1)" && RC=0 || RC=$?
[[ $RC -ne 0 && "$OUT" == *"verifier deploy failed"* && ! -f "$(M)" && ! -f "$CARGO_TARGET_DIR/constructor.json" ]] \
  && ok "a failed verifier deploy stops before the contract" \
  || ko "a failed verifier deploy stops before the contract" "$OUT"

new_repo noverifier
rm "$REPO/contracts/terna-rfq/vendor/award_verifier.wasm"
run testnet --deployer known-deployer --auditor-identity "$AID" --auditor-enc-pk "$AENC"
[[ $RC -ne 0 && "$OUT" == *"award_verifier.wasm"* && ! -d "$CARGO_TARGET_DIR" ]] \
  && ok "a missing verifier stops before building" \
  || ko "a missing verifier stops before building" "$OUT"

new_repo drift
OUT="$(FAKE_ONCHAIN='{"admin":"GOTHER"}' "$REPO/scripts/deploy-rfq.sh" testnet --deployer known-deployer \
  --auditor-identity "$AID" --auditor-enc-pk "$AENC" 2>&1)" && RC=0 || RC=$?
[[ $RC -ne 0 && "$OUT" == *"configuration differs"* && -f "$(M)" ]] \
  && ok "an on-chain configuration that differs fails and keeps the manifest" \
  || ko "an on-chain configuration that differs fails and keeps the manifest" "$OUT"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
