# Terna

Sealed-bid procurement for businesses on Stellar. A buyer asks approved suppliers for quotes, every
quote stays sealed until the deadline and private after it, the buyer pays the winner in USDC
without exposing the amount, and an auditor can check that the lowest valid quote won and was paid
in full.

## Status

Work in progress. This repository holds the project tooling only: no contract, app or deployment
exists yet. Each part is added with its own change, and this README is updated with it.

## How to run

Requirements: Node 24 and pnpm 11 (see `.nvmrc` and `packageManager` in `package.json`).

```bash
pnpm install
pnpm lint
pnpm typecheck
```

There is no demo to start yet.

## License

[MIT](LICENSE)
