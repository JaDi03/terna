pragma circom 2.2.2;

// Test helper: computes cPay for 3 bids and the ceiling commitment with the same
// Poseidon2 templates and domains as award.circom.
include "poseidon2/poseidon2_hash.circom";

template Hashes(N) {
    signal input price[N];
    signal input notePk[N];
    signal input blinding[N];
    signal input ceiling;
    signal input ceilingSalt;
    signal output cPay[N];
    signal output ceilingCommitment;
    component h[N];
    for (var i = 0; i < N; i++) {
        h[i] = Poseidon2(3);
        h[i].inputs[0] <== price[i];
        h[i].inputs[1] <== notePk[i];
        h[i].inputs[2] <== blinding[i];
        h[i].domainSeparation <== 0x01;
        cPay[i] <== h[i].out;
    }
    component c = Poseidon2(2);
    c.inputs[0] <== ceiling;
    c.inputs[1] <== ceilingSalt;
    c.domainSeparation <== 0x54;
    ceilingCommitment <== c.out;
}

component main = Hashes(3);
