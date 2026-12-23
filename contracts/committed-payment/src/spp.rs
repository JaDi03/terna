//! Interface of the Stellar Private Payments pool, taken from the exact wasm deployed on Testnet
//! (see `vendor/README.md`).

#[allow(clippy::too_many_arguments)]
mod wasm {
    soroban_sdk::contractimport!(file = "vendor/pool_gvk.wasm");
}

pub use wasm::{Client, ExtData, Groth16Proof, Proof};
