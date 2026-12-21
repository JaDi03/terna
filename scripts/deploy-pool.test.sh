#!/usr/bin/env bash
# Tests for scripts/deploy-pool.sh with stand-ins for the Stellar CLI, cargo and the upstream
# repository: they check the script's own guards, not a real deployment.
# Usage: bash scripts/deploy-pool.test.sh
# `cond && ok || ko` is safe here: ok always returns 0.
# shellcheck disable=SC2015

set -euo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/deploy-pool.sh"
ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
PASS=0
FAIL=0

ok() { PASS=$((PASS + 1)); echo "ok   $1"; }
ko() { FAIL=$((FAIL + 1)); echo "FAIL $1"; [[ -z "${2:-}" ]] || echo "     $2"; }

# stand-in Stellar CLI and cargo
mkdir -p "$ROOT/bin"
cat > "$ROOT/bin/stellar" <<'EOF'
#!/usr/bin/env bash
case "$1 $2" in
  "keys address") [[ "$3" == "known-deployer" ]] && echo GDEPLOYERXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX && exit 0; exit 1 ;;
  "contract id") echo CTOKENXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX ;;
  *) exit 1 ;;
esac
EOF
cat > "$ROOT/bin/cargo" <<'EOF'
#!/usr/bin/env bash
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "--out-file" ]]; then
    printf '{"privateKey":"0xgenerated","publicKey":{"x":"0xg1","y":"0xg2"}}\n' > "$2"
  fi
  shift
done
echo '{"x":"0xg1","y":"0xg2"}'
EOF
chmod +x "$ROOT/bin/stellar" "$ROOT/bin/cargo"
export PATH="$ROOT/bin:$PATH"

# stand-in upstream repository whose deploy.sh writes a manifest unless told not to
SPP_SRC="$ROOT/spp-src"
mkdir -p "$SPP_SRC/deployments/scripts" "$SPP_SRC/deployments/testnet"
cat > "$SPP_SRC/deployments/scripts/deploy.sh" <<'EOF'
#!/usr/bin/env bash
dir="$(cd "$(dirname "$0")/.." && pwd)/$1"
if [[ "${FAKE_WRITE:-1}" == 1 ]]; then
  key=""
  while [[ $# -gt 0 ]]; do
    [[ "$1" == "--gvk-authority-pubkey-file" ]] && key="$(cat "$2")"
    shift
  done
  printf '{"pools":[{"poolContractId":"CNEWPOOL"}],"gvk":%s}\n' "$key" > "$dir/deployments.json"
fi
exit "${FAKE_RC:-0}"
EOF
chmod +x "$SPP_SRC/deployments/scripts/deploy.sh"
echo '{"pools":[]}' > "$SPP_SRC/deployments/testnet/deployments.json"
git -C "$SPP_SRC" init --quiet
git -C "$SPP_SRC" add -A
git -C "$SPP_SRC" -c user.name=t -c user.email=t@example.com commit --quiet -m init
SPP_SHA="$(git -C "$SPP_SRC" rev-parse HEAD)"

# a fresh copy of this repository's script and settings for each case
new_repo() {
  REPO="$ROOT/repo-$1"
  mkdir -p "$REPO/scripts" "$REPO/deployments/testnet"
  cp "$SCRIPT" "$REPO/scripts/deploy-pool.sh"
  cat > "$REPO/deployments/testnet/pool.json" <<EOF
{"spp":{"repo":"$SPP_SRC","commit":"$SPP_SHA"},
 "asset":{"code":"USDC","issuer":"GISSUER"},
 "policy":"allowlist","gvkMode":"gvk-traceable","fee":"0","minDeposit":"10000000",
 "maxDeposit":"100000000000","aspLevels":10,"poolLevels":20,"kdfDomain":"Terna"}
EOF
  GVK="$ROOT/gvk-$1"
}
run() { OUT="$("$REPO/scripts/deploy-pool.sh" "$@" 2>&1)" && RC=0 || RC=$?; }

new_repo value
run testnet --deployer
[[ $RC -ne 0 && "$OUT" == *"--deployer needs a value"* ]] && ok "option without a value is named" \
  || ko "option without a value is named" "$OUT"

new_repo value2
run testnet --deployer --gvk-dir /x
[[ $RC -ne 0 && "$OUT" == *"--deployer needs a value"* ]] && ok "an option is not taken as a value" \
  || ko "an option is not taken as a value" "$OUT"

new_repo seed
run testnet --deployer "SA$(printf 'A%.0s' {1..54})" --gvk-dir "$GVK"
[[ $RC -ne 0 && "$OUT" == *"not a secret key"* ]] && ok "a secret key as deployer is refused" \
  || ko "a secret key as deployer is refused" "$OUT"

new_repo ident
run testnet --deployer nobody --gvk-dir "$GVK"
[[ $RC -ne 0 && "$OUT" == *"unknown Stellar CLI identity"* && ! -d "$GVK" ]] \
  && ok "an unknown identity stops before any file is written" \
  || ko "an unknown identity stops before any file is written" "$OUT"

new_repo inrepo
git -C "$REPO" init --quiet
run testnet --deployer known-deployer --gvk-dir "$REPO/keys"
[[ $RC -ne 0 && "$OUT" == *"inside a git repository"* && ! -e "$REPO/keys" ]] \
  && ok "a key directory inside a repository is refused and not left behind" \
  || ko "a key directory inside a repository is refused and not left behind" "$OUT"

new_repo spp
mkdir -p "$ROOT/full" && touch "$ROOT/full/x"
run testnet --deployer known-deployer --gvk-dir "$GVK" --spp-dir "$ROOT/full"
[[ $RC -ne 0 && "$OUT" == *"must be empty"* ]] && ok "a non-empty clone directory is refused" \
  || ko "a non-empty clone directory is refused" "$OUT"
run testnet --deployer known-deployer --gvk-dir "$GVK" --spp-dir "$ROOT/missing"
[[ $RC -ne 0 && "$OUT" == *"does not exist"* ]] && ok "a missing clone directory is refused" \
  || ko "a missing clone directory is refused" "$OUT"

new_repo ok
run testnet --deployer known-deployer --gvk-dir "$GVK"
M="$REPO/deployments/testnet/spp-deployments.json"
[[ $RC -eq 0 && -f "$M" && -f "$GVK/gvk-private.json" ]] \
  && [[ "$(jq -c .gvk "$M")" == '{"x":"0xg1","y":"0xg2"}' ]] \
  && cmp -s "$GVK/gvk-public.json" "$REPO/deployments/testnet/gvk-public.json" \
  && ok "a first run writes the manifest with the generated key" \
  || ko "a first run writes the manifest with the generated key" "$OUT"

before="$(cat "$M")"
run testnet --deployer known-deployer --gvk-dir "$GVK"
[[ $RC -ne 0 && "$OUT" == *"--replace"* && "$(cat "$M")" == "$before" ]] \
  && ok "a second run without --replace changes nothing" \
  || ko "a second run without --replace changes nothing" "$OUT"

new_repo mismatch
mkdir -p "$GVK"
printf '{"privateKey":"0xd","publicKey":{"x":"0xa1","y":"0xa2"}}\n' > "$GVK/gvk-private.json"
printf '{"x":"0xOTHER","y":"0xOTHER"}\n' > "$GVK/gvk-public.json"
run testnet --deployer known-deployer --gvk-dir "$GVK"
[[ $RC -eq 0 && "$(jq -c .gvk "$REPO/deployments/testnet/spp-deployments.json")" == '{"x":"0xa1","y":"0xa2"}' ]] \
  && ok "a reused key deploys the public key of its own pair" \
  || ko "a reused key deploys the public key of its own pair" "$OUT"

new_repo broken
mkdir -p "$GVK"
printf '{"publicKey":{"x":"0xa1","y":"0xa2"}}\n' > "$GVK/gvk-private.json"
run testnet --deployer known-deployer --gvk-dir "$GVK"
[[ $RC -ne 0 && "$OUT" == *"not a Global View Key pair"* ]] \
  && ok "a key file without a private key is refused" \
  || ko "a key file without a private key is refused" "$OUT"

new_repo verifyfail
OUT="$(FAKE_RC=1 "$REPO/scripts/deploy-pool.sh" testnet --deployer known-deployer --gvk-dir "$GVK" 2>&1)" && RC=0 || RC=$?
[[ $RC -ne 0 && "$OUT" == *"verification failed"* && -f "$REPO/deployments/testnet/spp-deployments.json" ]] \
  && ok "a failed verification after deploying keeps the manifest" \
  || ko "a failed verification after deploying keeps the manifest" "$OUT"

new_repo nowrite
OUT="$(FAKE_WRITE=0 FAKE_RC=1 "$REPO/scripts/deploy-pool.sh" testnet --deployer known-deployer --gvk-dir "$GVK" 2>&1)" && RC=0 || RC=$?
[[ $RC -ne 0 && "$OUT" == *"before writing a manifest"* && ! -f "$REPO/deployments/testnet/spp-deployments.json" ]] \
  && ok "a deploy that fails before its manifest leaves the repository unchanged" \
  || ko "a deploy that fails before its manifest leaves the repository unchanged" "$OUT"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
