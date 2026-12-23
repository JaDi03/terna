const encoder = new TextEncoder();

/** Lengths before each field: two different requests never sign the same bytes. */
function message(domain: string, fields: string[]): Uint8Array {
  return encoder.encode([domain, ...fields].map((field) => `${String(encoder.encode(field).length)}:${field}`).join(""));
}

/** What a company signs to have Terna open a throwaway account for it. */
export const accountMessage = (contract: string, account: string): Uint8Array =>
  message("terna/server/account/v1", [contract, account]);

/** What a company signs to ask to be a supplier, with the key others encrypt requests to. */
export const supplierMessage = (contract: string, name: string, encryptionKey: string): Uint8Array =>
  message("terna/server/supplier/v1", [contract, name, encryptionKey]);

/** What the auditor signs to have Terna pay the network fee of a ruling or an anchor. */
export const auditMessage = (contract: string, func: string): Uint8Array =>
  message("terna/server/audit/v1", [contract, func]);

export const MAX_NAME_BYTES = 64;
export const MAX_DOCUMENT_BYTES = 64 * 1024;

/** A name the contract accepts and a person can read: no blanks around it, no control or invisible characters. */
export const isCompanyName = (name: string): boolean =>
  name.length > 0 && name === name.trim() && !/\p{C}/u.test(name) && encoder.encode(name).length <= MAX_NAME_BYTES;
