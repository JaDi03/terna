import { receiptFile } from "@terna/client";
import example from "../../../../deployments/testnet/example.json" with { type: "json" };
import { network } from "../chain.ts";

/** A finished purchase anyone can check, only when it belongs to the contract this app reads. */
export const purchase = example.contract === network.rfqContract ? example : null;

/** Its public record, as the auditor signed it. */
export const recordFile = `terna-rfq-${String(example.rfq)}-record.json`;
export const recordUrl = `/records/${recordFile}`;

/** The receipt of another finished purchase, whose winner shares what it was paid. */
export const sampleReceipt = receiptFile(example.receipt);
export const sampleReceiptUrl = `/records/${sampleReceipt}`;
