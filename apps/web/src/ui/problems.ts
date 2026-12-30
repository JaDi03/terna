import {
  AwardError,
  BidError,
  CreateError,
  PoolError,
  ReceiptError,
  ServerError,
  SettleError,
  WitnessError,
  WithdrawError,
  type AwardProblem,
  type BidProblem,
  type CreateProblem,
  type PoolProblem,
  type ReceiptProblem,
  type ServerProblem,
  type SettleProblem,
  type WithdrawProblem,
} from "@terna/client";

const SERVER: Record<ServerProblem, string> = {
  limit: "Today's limit was reached, for this connection or for everyone together. Try again tomorrow.",
  refused: "Terna's server did not accept this. Reload the page, sign in and try again.",
  conflict: "This company already asked with another name. The first name stays.",
  unavailable: "Terna's server did not answer. Try again in a moment.",
};

const CREATE: Record<CreateProblem, string> = {
  "closes-too-soon": "The quote deadline is too close. Choose one at least two minutes from now.",
  "supplier-removed": "One of the suppliers is no longer approved. Reload the page to see the current list.",
  refused: "The contract did not accept the RFQ. Nothing was created.",
  unconfirmed:
    "Stellar has not confirmed the RFQ yet. Check the list of RFQs in two minutes before you create it again.",
};

const BID: Record<BidProblem, string> = {
  "bad-price": "The price must be between 1 and 10,000 USDC.",
  closed: "This RFQ no longer takes quotes.",
  "too-late": "There is not enough time left before the deadline to seal and send a quote.",
  "not-invited": "This company is not invited to this RFQ.",
  "already-bid": "This company has already sent a quote for this RFQ. A quote cannot be changed.",
  refused: "The contract did not accept the quote. Your deposit is still in your private balance. Try again.",
  "deposit-alone":
    "Your deposit left your balance, but your quote did not go in with it. Reload this page: you can get the deposit back here once the auditor confirms it is yours.",
  unconfirmed: "Stellar has not confirmed the quote yet. Reload this page in two minutes to see if it is in.",
};

const AWARD: Record<AwardProblem, string> = {
  "already-decided": "This RFQ was already decided. The page shows the result.",
  "bids-changed": "The list of approved suppliers changed, and with it the winner. Check the quotes again.",
  "too-late-to-cancel":
    "The deadline is less than a minute away or has passed. Cancelling now could count as done after seeing the prices, so nothing was sent. Reload the page to see where the RFQ stands.",
  "window-over": "The 7 days to award this RFQ are over. It ends without a winner.",
  refused: "The contract did not accept the award. Nothing changed. Try again.",
  unconfirmed: "Stellar has not confirmed it yet. Reload this page in two minutes to see if it went through.",
};

const SETTLE: Record<SettleProblem, string> = {
  "not-payable": "This was already settled, or cannot be settled yet. Reload the page to see where it stands.",
  "cannot-open": "The winning quote could not be opened on this device. No money moved.",
  refused: "The contract did not accept it. No money moved. Try again.",
  unconfirmed: "Stellar has not confirmed it yet. Reload this page in two minutes to see if it went through.",
};

const POOL: Record<PoolProblem, string> = {
  "in-use": "Terna is open in another tab. Close that one and try again.",
  "not-enough": "Your private balance is not enough.",
  "too-many-notes": "Your private balance is split into too many small deposits to pay this in one go.",
  "maybe-paid":
    "Terna cannot tell whether an earlier payment for this RFQ reached the supplier, so it did not pay again. Ask the supplier or the auditor to check.",
  refused: "The private pool did not accept it. No money moved. Try again.",
  unconfirmed: "Stellar has not confirmed it yet. Reload this page in two minutes to see if it went through.",
};

const WITHDRAW: Record<WithdrawProblem, string> = {
  "bad-address": "That is not a Stellar account address. It starts with G and has 56 characters.",
  "cannot-receive": "That account does not exist on Stellar or does not accept USDC yet. No money moved.",
  "own-address": "That is your own deposit address. Write the address where you want the money.",
  refused: "Stellar did not accept the withdrawal. No money moved. Try again.",
  unconfirmed: "Stellar has not confirmed the withdrawal yet. Reload this page in two minutes, before you try again.",
};

const RECEIPT: Record<ReceiptProblem, string> = {
  "not-paid": "The contract has no payment to your company for this RFQ, so there is no receipt to give.",
  "cannot-open": "Your quote could not be opened on this device, so its receipt cannot be made here.",
  rejected: "The receipt did not pass its own check, so it was not saved. Try again.",
};

export function explain(error: unknown): string {
  if (error instanceof CreateError) return CREATE[error.problem];
  if (error instanceof BidError) return BID[error.problem];
  if (error instanceof AwardError) return AWARD[error.problem];
  if (error instanceof SettleError) return SETTLE[error.problem];
  if (error instanceof WithdrawError) return WITHDRAW[error.problem];
  if (error instanceof PoolError) return POOL[error.problem];
  if (error instanceof ReceiptError) return RECEIPT[error.problem];
  if (error instanceof ServerError) return SERVER[error.problem];
  if (error instanceof WitnessError) {
    return "Terna checks this with two Stellar nodes, and they did not agree or the second one did not answer. Nothing was sent. Reload the page and try again.";
  }
  return "This did not finish, and Terna cannot tell why. Reload the page to see what went through before you try again.";
}
