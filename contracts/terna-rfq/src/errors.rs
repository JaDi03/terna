use soroban_sdk::contracterror;

use crate::committed_payment::PaymentError;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidConfig = 1,
    NotListed = 2,
    NameTooLong = 3,
    TooManySuppliers = 4,
    InvalidAmount = 5,
    CloseTooSoon = 6,
    InvitedCount = 7,
    DuplicateInvited = 8,
    BuyerInvited = 9,
    RfqNotFound = 10,
    WrongStatus = 11,
    BidsClosed = 12,
    NotInvited = 13,
    AlreadyBid = 14,
    EnvelopeSize = 15,
    WrongRecipient = 16,
    AmountMismatch = 17,
    TooEarly = 18,
    BadDrandSignature = 19,
    BidNotFound = 20,
    WinnerInvalid = 21,
    DuplicateInvalid = 22,
    AwardWindowOver = 23,
    NonCanonicalCommitment = 24,
    DuplicateCommitment = 25,
    WrongPaymentNote = 26,
    WrongBondState = 27,
    PaymentTouchesPublicTokens = 28,
    InvalidAwardProof = 29,
    NoCeiling = 30,
    WinnerNotListed = 31,
    CloseTooFar = 32,
    WrongBondTag = 33,
    RulingWindowOver = 34,
    AlreadyReturned = 35,
    NothingToReturn = 36,
}

impl From<PaymentError> for Error {
    fn from(e: PaymentError) -> Self {
        match e {
            PaymentError::TouchesPublicTokens => Error::PaymentTouchesPublicTokens,
            PaymentError::WrongNote => Error::WrongPaymentNote,
        }
    }
}
