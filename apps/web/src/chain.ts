import { AuditSigner, Awarder, BidSubmitter, ContractCaller, RfqCreator, RfqReader, Settler, TernaServer, testnet, Withdrawer } from "@terna/client";
import { Withdrawals } from "./session/withdrawals.ts";

/** This page's own server keeps the events the network forgets. */
export const network = { ...testnet, archiveUrl: "" };
export const reader = new RfqReader(network);
export const server = new TernaServer(network);
export const auditSigner = new AuditSigner(network, reader, server);
export const creator = new RfqCreator(network, server, reader);
export const caller = new ContractCaller(network, server);
export const bidder = new BidSubmitter(network, server, caller, reader);
export const awarder = new Awarder(network, reader, caller);
export const withdrawer = new Withdrawer(network, server, caller, () => localStorage);
export const withdrawals = new Withdrawals();
export const settler = new Settler(network, reader, caller, server);
export const transactionUrl = (hash: string): string => `${network.explorerUrl}/tx/${hash}`;
export const contractUrl = `${network.explorerUrl}/contract/${network.rfqContract}`;
