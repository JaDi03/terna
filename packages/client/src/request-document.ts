import { toHex } from "./hex.ts";
import { MAX_DOCUMENT_BYTES } from "./messages.ts";
import { open, seal } from "./sealed-box.ts";

/** What the buyer wants, readable only by the buyer, the invited suppliers and the auditor. */
export interface RequestDocument {
  title: string;
  quantity: string;
  specifications: string;
  delivery: string;
}

const FIELDS = ["title", "quantity", "specifications", "delivery"] as const;
const CONTEXT = "terna/request/v1";

export interface SealedRequest {
  body: Uint8Array<ArrayBuffer>;
  /** SHA-256 of the encrypted body; the contract stores it, so the request cannot change later. */
  hash: string;
}

export async function hashOf(body: Uint8Array<ArrayBuffer>): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", body)));
}

export async function sealRequest(document: RequestDocument, readers: string[]): Promise<SealedRequest> {
  const body = await seal(new TextEncoder().encode(JSON.stringify(document)), readers, CONTEXT);
  if (body.length > MAX_DOCUMENT_BYTES) throw new RangeError("the request is too long");
  return { body, hash: await hashOf(body) };
}

/** Null when this company was not invited to read it. */
export async function openRequest(
  body: Uint8Array<ArrayBuffer>,
  hash: string,
  seed: Uint8Array<ArrayBuffer>,
): Promise<RequestDocument | null> {
  if ((await hashOf(body)) !== hash) throw new Error("this is not the request the contract names");
  const message = await open(body, seed, CONTEXT);
  if (!message) return null;
  const parsed: unknown = JSON.parse(new TextDecoder().decode(message));
  if (typeof parsed !== "object" || parsed === null) throw new Error("unreadable request");
  const record = parsed as Record<string, unknown>;
  const [title, quantity, specifications, delivery] = FIELDS.map((field) => {
    const value = record[field];
    if (typeof value !== "string") throw new Error("unreadable request");
    return value;
  }) as [string, string, string, string];
  return { title, quantity, specifications, delivery };
}
