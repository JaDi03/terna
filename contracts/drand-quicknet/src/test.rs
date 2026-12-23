use soroban_sdk::{contract, contractimpl, BytesN, Env};

use crate::{first_round_at_or_after, round_time, verify, GENESIS_TIME, PERIOD};

/// Real quicknet beacon, round 35011678 (api.drand.sh).
const REAL_ROUND: u64 = 35_011_678;
const REAL_SIG: [u8; 96] = [
    0x11, 0x4a, 0x4e, 0x54, 0xbb, 0xb6, 0x57, 0x82, 0x89, 0xc1, 0x3f, 0x95, 0xe6, 0x45, 0xe1, 0x4b,
    0xc0, 0x92, 0xa7, 0xb6, 0x2c, 0xcd, 0xd6, 0xc6, 0xab, 0x50, 0x23, 0x88, 0x76, 0xf6, 0x31, 0xa5,
    0x64, 0x1c, 0x6c, 0x14, 0x53, 0xa4, 0xd2, 0x34, 0x53, 0x26, 0x02, 0xd7, 0x07, 0x78, 0x98, 0x00,
    0x0c, 0x0b, 0x95, 0x5d, 0x10, 0xf2, 0xfe, 0x5e, 0xd0, 0xc6, 0x31, 0x77, 0xc3, 0xdc, 0x13, 0x48,
    0x8a, 0x34, 0xc4, 0xf8, 0xcf, 0x7a, 0xb5, 0xca, 0xee, 0x8f, 0x01, 0xb4, 0xaa, 0xbb, 0xeb, 0x5e,
    0x6b, 0x52, 0xab, 0x0f, 0x8c, 0x6b, 0x89, 0x0f, 0x0e, 0xd5, 0x0a, 0x5f, 0x08, 0xc0, 0x31, 0x39,
];

#[contract]
struct Lock;

#[contractimpl]
impl Lock {
    pub fn open(env: Env, round: u64, sig: BytesN<96>) -> bool {
        verify(&env, round, &sig)
    }
}

fn lock(env: &Env) -> LockClient<'_> {
    LockClient::new(env, &env.register(Lock, ()))
}

#[test]
fn real_beacon_opens_only_its_round() {
    let env = Env::default();
    let sig = BytesN::from_array(&env, &REAL_SIG);
    assert!(lock(&env).open(&REAL_ROUND, &sig));
    for round in [0, REAL_ROUND - 1, REAL_ROUND + 1, u64::MAX] {
        assert!(!lock(&env).open(&round, &sig));
    }
}

#[test]
fn bytes_that_are_not_a_signature_fail_the_call() {
    let env = Env::default();
    let mut tampered = REAL_SIG;
    tampered[95] ^= 1;
    for sig in [tampered, [0; 96], [0xff; 96]] {
        let sig = BytesN::from_array(&env, &sig);
        assert!(lock(&env).try_open(&REAL_ROUND, &sig).is_err());
    }
}

#[test]
fn round_is_the_first_one_published_at_or_after_the_time() {
    assert_eq!(first_round_at_or_after(0), 1);
    assert_eq!(first_round_at_or_after(GENESIS_TIME), 1);
    for ts in GENESIS_TIME + 1..GENESIS_TIME + 4 * PERIOD {
        let round = first_round_at_or_after(ts);
        assert!(round_time(round) >= ts);
        assert!(round_time(round - 1) < ts);
    }
}
