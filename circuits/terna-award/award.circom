pragma circom 2.2.2;

// ZK Award Proof: proves, without revealing any price, that `winner` holds the lowest valid bid
// within the optional ceiling (mode 0), or that no valid bid fits under the ceiling (mode 1).
// A bid's public fingerprint is the commitment of the pool note that would pay it:
// cPay = Poseidon2(price, notePk, blinding; domain 1), as in Stellar Private Payments.
// The terna-rfq contract builds every public input from its own storage.

include "poseidon2/poseidon2_hash.circom";
include "circuits/bitify.circom";
include "circuits/comparators.circom";

template Award(N) {
    signal input cPay[N];
    signal input valid[N];
    signal input hasCeiling;
    signal input ceilingCommitment;
    signal input winner;
    signal input minAmount;
    signal input maxAmount;
    signal input mode;

    signal input price[N];
    signal input notePk[N];
    signal input blinding[N];
    signal input ceiling;
    signal input ceilingSalt;

    hasCeiling * (hasCeiling - 1) === 0;
    mode * (mode - 1) === 0;
    mode * (1 - hasCeiling) === 0;

    // Every amount fits in 64 bits before any comparison, so none can wrap around the field.
    component minBits = Num2Bits(64);
    minBits.in <== minAmount;
    component maxBits = Num2Bits(64);
    maxBits.in <== maxAmount;
    component ceilBits = Num2Bits(64);
    ceilBits.in <== ceiling;

    component ceilHash = Poseidon2(2);
    ceilHash.inputs[0] <== ceiling;
    ceilHash.inputs[1] <== ceilingSalt;
    ceilHash.domainSeparation <== 0x54;
    hasCeiling * (ceilHash.out - ceilingCommitment) === 0;

    component bits[N];
    component hash[N];
    component geMin[N];
    component leMax[N];
    component isWinner[N];
    signal selPrice[N];
    signal selValid[N];
    var sumSel = 0;
    var priceW = 0;
    var validW = 0;
    for (var i = 0; i < N; i++) {
        valid[i] * (valid[i] - 1) === 0;

        bits[i] = Num2Bits(64);
        bits[i].in <== price[i];

        hash[i] = Poseidon2(3);
        hash[i].inputs[0] <== price[i];
        hash[i].inputs[1] <== notePk[i];
        hash[i].inputs[2] <== blinding[i];
        hash[i].domainSeparation <== 0x01;
        // A slot that does not count proves nothing about its price.
        valid[i] * (hash[i].out - cPay[i]) === 0;

        geMin[i] = LessEqThan(64);
        geMin[i].in[0] <== minAmount;
        geMin[i].in[1] <== price[i];
        valid[i] * (1 - geMin[i].out) === 0;

        leMax[i] = LessEqThan(64);
        leMax[i].in[0] <== price[i];
        leMax[i].in[1] <== maxAmount;
        valid[i] * (1 - leMax[i].out) === 0;

        isWinner[i] = IsEqual();
        isWinner[i].in[0] <== i;
        isWinner[i].in[1] <== winner;
        selPrice[i] <== isWinner[i].out * price[i];
        selValid[i] <== isWinner[i].out * valid[i];
        sumSel += isWinner[i].out;
        priceW += selPrice[i];
        validW += selValid[i];
    }
    sumSel === 1;

    signal award;
    award <== 1 - mode;
    award * (1 - validW) === 0;

    // Award: the winner's price is at most every valid price. Void: every valid price is above
    // the ceiling.
    component wLeI[N];
    component ceilLtI[N];
    signal awardValid[N];
    signal voidValid[N];
    for (var i = 0; i < N; i++) {
        wLeI[i] = LessEqThan(64);
        wLeI[i].in[0] <== priceW;
        wLeI[i].in[1] <== price[i];
        awardValid[i] <== award * valid[i];
        awardValid[i] * (1 - wLeI[i].out) === 0;

        ceilLtI[i] = LessThan(64);
        ceilLtI[i].in[0] <== ceiling;
        ceilLtI[i].in[1] <== price[i];
        voidValid[i] <== mode * valid[i];
        voidValid[i] * (1 - ceilLtI[i].out) === 0;
    }

    component wLeCeil = LessEqThan(64);
    wLeCeil.in[0] <== priceW;
    wLeCeil.in[1] <== ceiling;
    signal awardCeil;
    awardCeil <== award * hasCeiling;
    awardCeil * (1 - wLeCeil.out) === 0;
}

component main {public [cPay, valid, hasCeiling, ceilingCommitment, winner, minAmount, maxAmount, mode]} = Award(10);
