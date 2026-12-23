#!/usr/bin/env bash
# Regenerates src/generated/terna-rfq.ts from the interface of the deployed RFQ contract.
# Usage: scripts/generate-contract.sh <network>
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

die() { echo "generate-contract: $*" >&2; exit 1; }
for tool in stellar jq; do command -v "$tool" >/dev/null 2>&1 || die "missing '$tool'"; done
deployment="../../deployments/${1:?usage: scripts/generate-contract.sh <network>}/rfq.json"
[[ -f "$deployment" ]] || die "no deployment at $deployment"

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
stellar contract bindings typescript --network "$1" --overwrite --output-dir "$out/terna-rfq" \
  --contract-id "$(jq -re .contractId "$deployment")"

# Fits the output to strict TypeScript that Node runs as it is; the contract id stays in the deployment file only
sed -E \
  -e 's/^  (Client(Options)? as ContractClientOptions|MethodOptions|Result),$/  type \1,/' \
  -e 's/^  static async deploy/  static override async deploy/' \
  -e 's/constructor\(public readonly options:/constructor(options:/' \
  -e '/^export \* (as [a-z]+ )?from /d' \
  -e '/^export const networks = \{$/,/^\} as const$/d' \
  "$out/terna-rfq/src/index.ts" > src/generated/terna-rfq.ts
