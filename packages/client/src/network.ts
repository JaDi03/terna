import poolDeployment from "../../../deployments/testnet/spp-deployments.json" with { type: "json" };
import rfqDeployment from "../../../deployments/testnet/rfq.json" with { type: "json" };

export interface Network {
  name: string;
  passphrase: string;
  rpcUrl: string;
  /** Nodes of other operators. Two of all the nodes have to agree before a price, a mark, a ruling or a payment leaves the device. */
  witnessUrls: string[];
  explorerUrl: string;
  /** Terna's server, which keeps the events those nodes forget after about 7 days. Empty for the page's own server. */
  archiveUrl?: string;
  rfqContract: string;
  poolContract: string;
  /** The contract that checks the award proofs. */
  awardVerifier: string;
  /** The pool SDK's own description of the deployment. */
  poolDeployment: object;
  usdc: { code: string; issuer: string };
  /** The contract that moves that USDC between accounts. */
  usdcContract: string;
  /** The auditor's public keys: the one that signs its rulings and the one bids are sealed to. */
  auditorIdentity: string;
  auditorEncryptionKey: string;
  /** Limits of the pool: no bond or payment goes outside them. */
  minAmount: bigint;
  maxAmount: bigint;
}

const usdc = poolDeployment.pools.find((pool) => pool.poolContractId === rfqDeployment.config.pool)?.asset;
if (!usdc) throw new Error("the pool of rfq.json is not in spp-deployments.json");

/** Contract ids come from the files the deploy scripts write. */
export const testnet: Network = {
  name: "Stellar Testnet",
  passphrase: "Test SDF Network ; September 2015",
  rpcUrl: "https://soroban-testnet.stellar.org",
  witnessUrls: ["https://soroban-rpc.testnet.stellar.gateway.fm", "https://rpc.ankr.com/stellar_testnet_soroban"],
  explorerUrl: "https://stellar.expert/explorer/testnet",
  rfqContract: rfqDeployment.contractId,
  poolContract: rfqDeployment.config.pool,
  awardVerifier: rfqDeployment.config.award_verifier,
  poolDeployment,
  usdc,
  usdcContract: rfqDeployment.config.token,
  auditorIdentity: rfqDeployment.config.auditor_identity,
  auditorEncryptionKey: rfqDeployment.config.auditor_enc_pk,
  minAmount: BigInt(rfqDeployment.config.min_amount),
  maxAmount: BigInt(rfqDeployment.config.max_amount),
};
