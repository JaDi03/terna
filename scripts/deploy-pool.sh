#!/usr/bin/env bash
# Deploys Terna's private USDC pool (Stellar Private Payments) with the settings in
# deployments/<network>/pool.json, and writes the resulting manifest next to them.
# Usage: scripts/deploy-pool.sh <network> --deployer <identity> --gvk-dir <dir> [--replace]

set -euo pipefail

die() { echo "deploy-pool: $*" >&2; exit 1; }
step() { echo "==> $*" >&2; }
need() { command -v "$1" >/dev/null 2>&1 || die "missing '$1' (see README, Deploy the private USDC pool)"; }

usage() {
  cat >&2 <<'USAGE'
Usage: scripts/deploy-pool.sh <network> --deployer <identity> --gvk-dir <dir> [--replace]

  network        Stellar CLI network name with a deployments/<network>/pool.json (e.g. testnet)
  --deployer     Stellar CLI identity (not a secret key) that pays for the deployment and
                 becomes the pool admin
  --gvk-dir      Directory outside any git repository for the auditor's Global View Key.
                 A key already there is reused; otherwise a new one is generated.
  --spp-dir      Optional. Existing empty directory to clone Stellar Private Payments into.
  --replace      Deploy a new pool even if deployments/<network>/spp-deployments.json exists.
                 The old pool keeps running but this repository stops pointing to it.
USAGE
  exit 2
}

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

[[ $# -ge 1 && "$1" != -* ]] || usage
NETWORK="$1"; shift
DEPLOYER=""
GVK_DIR=""
SPP_DIR=""
REPLACE=false
value() { [[ $# -ge 2 && -n "$2" && "$2" != -* ]] || die "$1 needs a value"; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --deployer) value "$@"; DEPLOYER="$2"; shift 2 ;;
    --gvk-dir) value "$@"; GVK_DIR="$2"; shift 2 ;;
    --spp-dir) value "$@"; SPP_DIR="$2"; shift 2 ;;
    --replace) REPLACE=true; shift ;;
    -h|--help) usage ;;
    *) die "unknown option: $1" ;;
  esac
done
[[ "$NETWORK" =~ ^[A-Za-z0-9_-]+$ ]] || die "invalid network name: $NETWORK"
[[ -n "$DEPLOYER" ]] || die "--deployer is required"
[[ -n "$GVK_DIR" ]] || die "--gvk-dir is required"
# a secret key on the command line is visible to every process on the machine
if [[ "$DEPLOYER" =~ ^S[A-Z2-7]{55}$ ]]; then
  die "--deployer takes a Stellar CLI identity name, not a secret key (stellar keys add <name>)"
fi

for tool in git stellar jq bc cargo; do need "$tool"; done

CONFIG="$REPO_DIR/deployments/$NETWORK/pool.json"
[[ -f "$CONFIG" ]] || die "no settings for '$NETWORK': $CONFIG"
cfg() { jq -er "$1" "$CONFIG" || die "missing $1 in $CONFIG"; }
SPP_REPO="$(cfg .spp.repo)"
SPP_COMMIT="$(cfg .spp.commit)"
ASSET_CODE="$(cfg .asset.code)"
ASSET_ISSUER="$(cfg .asset.issuer)"
POLICY="$(cfg .policy)"
GVK_MODE="$(cfg .gvkMode)"
FEE="$(cfg .fee)"
MIN_DEPOSIT="$(cfg .minDeposit)"
MAX_DEPOSIT="$(cfg .maxDeposit)"
ASP_LEVELS="$(cfg .aspLevels)"
POOL_LEVELS="$(cfg .poolLevels)"
KDF_DOMAIN="$(cfg .kdfDomain)"
ASSET="$ASSET_CODE:$ASSET_ISSUER"

MANIFEST="$REPO_DIR/deployments/$NETWORK/spp-deployments.json"
if [[ -f "$MANIFEST" && "$REPLACE" != true ]]; then
  die "$MANIFEST already exists; a new run deploys a new pool. Pass --replace to do that on purpose"
fi

stellar keys address "$DEPLOYER" >/dev/null || die "unknown Stellar CLI identity: $DEPLOYER"
TOKEN_ID="$(stellar contract id asset --asset "$ASSET" --network "$NETWORK")" \
  || die "cannot resolve the token contract of $ASSET on $NETWORK"

# the auditor's private key must never land in a git working tree
GVK_CREATED=false
[[ -d "$GVK_DIR" ]] || { mkdir -p "$GVK_DIR"; GVK_CREATED=true; }
GVK_DIR="$(cd "$GVK_DIR" && pwd)"
if git_out="$(LC_ALL=C git -C "$GVK_DIR" rev-parse --is-inside-work-tree 2>&1)"; then
  [[ "$GVK_CREATED" != true ]] || rmdir "$GVK_DIR"
  die "--gvk-dir is inside a git repository; choose a directory outside any repository"
elif [[ "$git_out" != *"not a git repository"* ]]; then
  [[ "$GVK_CREATED" != true ]] || rmdir "$GVK_DIR"
  die "cannot tell whether --gvk-dir is inside a git repository: $git_out"
fi
GVK_PRIVATE="$GVK_DIR/gvk-private.json"
GVK_PUBLIC="$GVK_DIR/gvk-public.json"

# the public key always comes from the keypair file, so it cannot drift from the private key
write_gvk_public() {
  jq -e '(.privateKey | type) == "string" and (.publicKey.x | type) == "string"
    and (.publicKey.y | type) == "string"' "$GVK_PRIVATE" >/dev/null \
    || die "$GVK_PRIVATE is not a Global View Key pair written by gvkey-gen"
  jq '.publicKey' "$GVK_PRIVATE" > "$GVK_PUBLIC"
}
if [[ -f "$GVK_PRIVATE" ]]; then
  step "reuse the Global View Key in $GVK_DIR"
  write_gvk_public
fi

SPP_TMP=false
if [[ -z "$SPP_DIR" ]]; then
  SPP_DIR="$(mktemp -d)"
  SPP_TMP=true
fi
[[ -d "$SPP_DIR" ]] || die "--spp-dir does not exist: $SPP_DIR"
[[ -z "$(ls -A "$SPP_DIR")" ]] || die "--spp-dir must be empty: $SPP_DIR"
cleanup() { [[ "$SPP_TMP" != true ]] || rm -rf "$SPP_DIR"; }
trap cleanup EXIT

export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"

step "clone Stellar Private Payments at $SPP_COMMIT"
git clone --quiet "$SPP_REPO" "$SPP_DIR" || die "cannot clone $SPP_REPO"
git -C "$SPP_DIR" -c advice.detachedHead=false checkout --quiet "$SPP_COMMIT" \
  || die "commit $SPP_COMMIT not found in $SPP_REPO"
[[ "$(git -C "$SPP_DIR" rev-parse HEAD)" == "$SPP_COMMIT" ]] || die "checkout is not $SPP_COMMIT"

if [[ ! -f "$GVK_PRIVATE" ]]; then
  step "generate the auditor's Global View Key in $GVK_DIR"
  (umask 077 && cargo run --quiet --manifest-path "$SPP_DIR/Cargo.toml" -p gvkey-gen -- \
    generate --out-file "$GVK_PRIVATE" >/dev/null)
  write_gvk_public
  step "back up $GVK_PRIVATE now, somewhere private: it cannot be recovered or rotated"
fi

POOL_SPEC="$POLICY:$GVK_MODE:classic:$ASSET:$TOKEN_ID"
step "deploy the pool ($POOL_SPEC)"
SPP_MANIFEST="deployments/$NETWORK/deployments.json"
deploy_rc=0
"$SPP_DIR/deployments/scripts/deploy.sh" "$NETWORK" \
  --deployer "$DEPLOYER" \
  --asp-levels "$ASP_LEVELS" \
  --pool-levels "$POOL_LEVELS" \
  --fee "$FEE" \
  --min-deposit "$MIN_DEPOSIT" \
  --max-deposit "$MAX_DEPOSIT" \
  --kdf-domain "$KDF_DOMAIN" \
  --gvk-authority-pubkey-file "$GVK_PUBLIC" \
  --pool "$POOL_SPEC" || deploy_rc=$?

# deploy.sh writes its manifest before its own verification, so keep it even when that fails
if [[ -f "$SPP_DIR/$SPP_MANIFEST" && -n "$(git -C "$SPP_DIR" status --porcelain -- "$SPP_MANIFEST")" ]]; then
  cp "$SPP_DIR/$SPP_MANIFEST" "$MANIFEST"
  cp "$GVK_PUBLIC" "$REPO_DIR/deployments/$NETWORK/gvk-public.json"
  step "manifest written to $MANIFEST"
  if [[ "$deploy_rc" -ne 0 ]]; then
    die "the pool is deployed but its verification failed (exit $deploy_rc); check it with \
Stellar Private Payments' deployments/scripts/verify-deployment.sh before using it"
  fi
else
  die "deploy.sh failed (exit $deploy_rc) before writing a manifest; contracts it deployed \
before the failure are not recorded and nothing in this repository changed"
fi
