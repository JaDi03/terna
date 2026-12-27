import { askOne, auditFromChain, auditorEncryptionSeed, openRequest, readPrices, type AuditorKeys, type SigningKeys } from "@terna/client";
import { auditSigner, network, reader, server } from "../chain.ts";
import type { AuditorDesk } from "./auditor.ts";

/** The desk of an auditor that loaded its keys in this tab: they stay here. */
export function localDesk({ viewKey, identity }: AuditorKeys): AuditorDesk {
  const signed = async <T>(sign: (keys: SigningKeys) => Promise<T>): Promise<T> => {
    if (!identity) throw new Error("a view key alone cannot sign");
    return sign({ viewKey, identity });
  };
  return {
    canSign: identity !== null,
    latest: (limit) => reader.latest(limit),
    audit: (rfq) => askOne(reader.nodes, (node) => auditFromChain(node.network, node, viewKey, rfq)),
    request: async (hash) => {
      const body = await server.request(hash);
      return body && (await openRequest(body, hash, await auditorEncryptionSeed(viewKey)));
    },
    prices: (limit) => readPrices(network, reader, viewKey, limit),
    rule: (rfq, supplier, upheld) => signed((keys) => auditSigner.rule(keys, rfq, supplier, upheld)),
    anchor: (rfq, seen) => signed((keys) => auditSigner.anchor(keys, rfq, seen)),
    confirmStray: (rfq, supplier, stray) => signed((keys) => auditSigner.confirmStray(keys, rfq, supplier, stray)),
  };
}
