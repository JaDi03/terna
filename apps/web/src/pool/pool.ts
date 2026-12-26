import {
  companyId,
  liveNode,
  noteCommitment,
  noteInPool,
  notesToJoin,
  notesToPay,
  notesToSpend,
  notesToTidy,
  PoolError,
  randomElement,
  type AwardProver,
  type CompanyKeys,
  type EarlierProof,
  type Network,
  type Note,
  type Payment,
  type PoolProof,
  type PoolWallet,
} from "@terna/client";

/** The parts of the pool SDK Terna uses. It is served as it is: see vendor/spp-sdk/README.md. */
export interface Sdk {
  default(): Promise<unknown>;
  Storage: { open(options: { keyProvider: () => Uint8Array; createNew: boolean; directory: string }): Promise<SdkStorage> };
  Client: { new: (options: object) => Promise<SdkClient> };
  bootnodeRequired(rpcUrl: string, storage: SdkStorage, options: { contractConfig: object }): Promise<boolean>;
}
interface SdkStorage {
  close(): Promise<void>;
}
interface SdkClient {
  sync(): Promise<void>;
  prepareProvers(): Promise<void>;
  proveCircuit(circuit: object): Promise<{ proof: Uint8Array }>;
  account(options: { networkPassphrase: string; userAddress: string }, signer: object): Promise<SdkAccount>;
  dispose(): void;
}
interface SdkAccount {
  derivePrivacyKeys(): Promise<{ notePublicKey: string; encryptionPublicKey: string }>;
  deriveAspUserLeaf(): Promise<string>;
  pool(options: { poolContract: string }): Promise<SdkPool>;
}
interface SdkPool {
  balance(): Promise<bigint>;
  notes(): Promise<Note[]>;
  importNote(amount: bigint, blinding: string): Promise<boolean>;
  proveForContract(config: object): Promise<{ proofXdr: string; extDataXdr: string; outputCommitments: string[] }>;
}

const BASE = "/spp/";
/** Terna's copy of the pool's history, for what the public RPC no longer keeps. */
const BOOTNODE = "/bootnode/";
/** Built from circuits/terna-award with the key of the deployed verifier. */
const AWARD_FILES = ["/award/award.key.bin", "/award/award.graph.bin", "/award/award.r1cs"];
/** One local database per company; the SDK only accepts this prefix and length. */
const DIRECTORY = ".opfs-sahpool-encrypted-";
const DIRECTORY_ID = 36;
/** Notes a payment proof spends, kept so that another proof of the same payment spends them too. */
const PAYMENT_NOTES = "terna/payment-notes/";
const CHANGE_LABEL = "terna/payment-change/v1:";
const MESSAGE_PREFIX = "Stellar Signed Message:\n";

const encoder = new TextEncoder();
const bytesOf = (hex: string) =>
  Uint8Array.from(hex.replace(/^0x/, "").match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
/** The SDK writes the note key as little-endian bytes, unlike its other field elements. */
const littleEndian = (bytes: Uint8Array) => bytes.reduceRight((total, byte) => (total << 8n) | BigInt(byte), 0n);
const hexOf = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const bigEndianHex = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}`;
const littleEndianHex = (value: bigint) => `0x${hexOf(bytesOf(bigEndianHex(value)).reverse())}`;
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** The SDK asks for a wallet to derive the company's pool keys; the company's own account answers it. */
function signerFor({ account }: CompanyKeys) {
  const refuse = () => Promise.reject(new Error("Terna signs pool transactions itself"));
  return {
    getPublicKey: () => Promise.resolve(account.publicKey()),
    signMessage: async (message: string) => {
      const digest = await crypto.subtle.digest("SHA-256", encoder.encode(MESSAGE_PREFIX + message));
      return { signedMessage: base64(account.sign(new Uint8Array(digest))), signerAddress: account.publicKey() };
    },
    signTransaction: refuse,
    signAuthEntry: refuse,
  };
}

async function download(path: string): Promise<Uint8Array> {
  const answer = await fetch(path);
  if (!answer.ok) throw new Error(`${path}: ${String(answer.status)}`);
  return new Uint8Array(await answer.arrayBuffer());
}

export interface OpenPool extends PoolWallet {
  sync(): Promise<void>;
  /** Unpacks what proofs need, once per browser. */
  prepare(): Promise<void>;
  proveAward: AwardProver;
  close(): Promise<void>;
}

/** A page just reloaded, or a company that just signed out, takes a moment to let go of the database. */
const BUSY_WAIT_MS = 500;
/** Few: the SDK already waits about two seconds in each. */
const BUSY_TRIES = 2;

const loadSdk = async () => (await import(/* @vite-ignore */ new URL(`${BASE}js/index.js`, location.href).href)) as Sdk;

export async function openPool(keys: CompanyKeys, network: Network, load: () => Promise<Sdk> = loadSdk): Promise<OpenPool> {
  const base = new URL(BASE, location.href);
  const sdk = await load();
  await sdk.default();
  const circuitsBaseUrl = new URL("dist/circuits/", base).href;
  const circuitLock: unknown = await (await fetch(new URL("circuits.json", circuitsBaseUrl))).json();

  /** Makes the change of each payment. */
  const changeKey = await crypto.subtle.importKey("raw", keys.encryptionSeed, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);

  const directory = DIRECTORY + companyId(keys).slice(0, DIRECTORY_ID);
  const store = (createNew: boolean) => sdk.Storage.open({ keyProvider: () => keys.storageKey, createNew, directory });
  const isBusy = (error: unknown) => error instanceof Error && error.message.startsWith("Another tab");
  const openStorage = async (triesLeft: number): Promise<SdkStorage> => {
    try {
      return await store(false).catch((error: unknown) => {
        if (isBusy(error)) throw error;
        return store(true);
      });
    } catch (error) {
      if (!isBusy(error)) throw error;
      if (triesLeft === 0) throw new PoolError("in-use");
      await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
      return openStorage(triesLeft - 1);
    }
  };
  const storage = await openStorage(BUSY_TRIES);
  let opened: SdkClient | undefined;
  const close = async () => {
    try {
      opened?.dispose();
    } finally {
      // The SDK cannot free a client that is still reading; the database has to be free all the same
      await storage.close();
    }
  };
  const connect = async () => {
    const rpcUrl = await liveNode(network);
    const old = await sdk.bootnodeRequired(rpcUrl, storage, { contractConfig: network.poolDeployment });
    const client = await sdk.Client.new({
      ...(old && { bootnodeUrl: new URL(BOOTNODE, location.href).href }),
      rpcUrl,
      contractConfig: network.poolDeployment,
      circuitLock,
      circuitsBaseUrl,
      storage,
    });
    opened = client;
    const options = { networkPassphrase: network.passphrase, userAddress: keys.account.publicKey() };
    const account = await client.account(options, signerFor(keys));
    const publicKeys = await account.derivePrivacyKeys();
    return { rpcUrl, client, publicKeys, pool: await account.pool({ poolContract: network.poolContract }) };
  };
  const { publicKeys, ...first } = await connect().catch(async (error: unknown) => {
    // Left open, the database would look in use when the company tries again
    await close().catch(() => undefined);
    throw error;
  });

  let { rpcUrl: node, client, pool } = first;

  let moving: Promise<void> | null = null;
  const reading = new Set<Promise<void>>();
  const read = () => {
    const one = client.sync();
    reading.add(one);
    return one.finally(() => reading.delete(one));
  };
  /** Leaves a node that went down for one that is up. The pool SDK only takes one. */
  const move = async (error: unknown) => {
    if ((await liveNode(network)) === node) throw error;
    const before = client;
    try {
      ({ rpcUrl: node, client, pool } = await connect());
    } catch (failure) {
      if (opened !== before) opened?.dispose();
      opened = before;
      throw failure;
    }
    // The SDK cannot free a client that is still reading
    void Promise.allSettled(reading).then(() => {
      before.dispose();
    });
    await read();
  };
  const sync = async () => {
    try {
      await (moving ?? read());
    } catch (error) {
      moving ??= move(error).finally(() => {
        moving = null;
      });
      await moving;
    }
  };

  const noteKey = littleEndian(bytesOf(publicKeys.notePublicKey));

  const own = (amount: bigint): Payment => ({ amount, noteKey, blinding: randomElement() });

  /** The blinding comes from the payment, so finding this note proves the payment was made. */
  const changeBlinding = async (paid: bigint) => {
    const mac = await crypto.subtle.sign("HMAC", changeKey, encoder.encode(CHANGE_LABEL + bigEndianHex(paid)));
    // Below 2^248 it is always a field element
    return BigInt(`0x${hexOf(new Uint8Array(mac).subarray(1))}`);
  };
  const commitmentOf = ({ amount, noteKey: key, blinding }: Payment) => noteCommitment(amount, key, blinding);
  /** Whether `payment` is in the pool, given notes read just before. */
  const isPaid = async (payment: Payment, notes: Note[]) => {
    const paid = commitmentOf(payment);
    const blinding = await changeBlinding(paid);
    if (notes.some(({ id, amount }) => BigInt(id) === noteCommitment(amount, noteKey, blinding))) return true;
    // A payment that left no change is only in the pool's events
    return noteInPool(network, paid);
  };

  /** Spends `notes` and creates two: `first` and `second`. */
  const prove = async (
    recipient: string,
    amount: bigint,
    notes: Note[],
    first: Payment,
    second = own(0n),
    noticeKey?: Uint8Array,
  ): Promise<PoolProof> => {
    const transact = {
      extRecipient: recipient,
      extAmount: amount,
      inputNoteIds: notes.map((note) => note.id),
      outputAmounts: [first.amount, second.amount],
      outRecipientNoteKeysHex: [noticeKey ? littleEndianHex(first.noteKey) : null, littleEndianHex(second.noteKey)],
      outRecipientEncKeysHex: [noticeKey ? `0x${hexOf(noticeKey)}` : null, publicKeys.encryptionPublicKey],
      outputBlindings: [bigEndianHex(first.blinding), bigEndianHex(second.blinding)],
    };
    const { proofXdr, extDataXdr, outputCommitments } = await pool.proveForContract(transact);
    // Money goes to notes computed here: if the pool computes them differently, stop before sending
    if ([first, second].some((note, i) => BigInt(outputCommitments[i] ?? 0) !== commitmentOf(note))) {
      throw new Error("the pool and Terna disagree about a note");
    }
    return { proof: proofXdr, extData: extDataXdr };
  };
  const freshNotes = async () => {
    await sync();
    return pool.notes();
  };
  /** Whether this company's notes, read from one node, show the one that a proof creates. */
  const shows = async (created: Payment) => (await freshNotes()).some(({ id }) => BigInt(id) === commitmentOf(created));
  const totalOf = (notes: Note[]) => notes.reduce((sum, note) => sum + note.amount, 0n);
  let last: Promise<unknown> = Promise.resolve();

  return {
    noteKey,
    noteEncryptionKey: bytesOf(publicKeys.encryptionPublicKey),
    alone: (move) => {
      // The next one waits for this one to end, well or badly
      const next = last.then(move);
      last = next.catch(() => undefined);
      return next;
    },
    sync,
    prepare: () => client.prepareProvers(),
    proveAward: async (inputs) => {
      const [provingKey, graph, r1cs] = await Promise.all(AWARD_FILES.map(download));
      const { proof } = await client.proveCircuit({ provingKey, graph, r1cs, inputs });
      return Uint8Array.from(proof);
    },
    balance: () => pool.balance(),
    notes: freshNotes,
    proveDeposit: async (amount) => {
      await sync();
      return prove(network.poolContract, amount, [], own(amount));
    },
    proveSpend: async (recipient, amount, tag) => {
      const notes = notesToSpend(await freshNotes(), amount);
      const change = own(totalOf(notes) - amount);
      const proof = await prove(recipient, -amount, notes, change, tag);
      // One node may not know yet that the proof went in, and then money would leave twice
      return { ...proof, spent: async () => (await shows(change)) || noteInPool(network, commitmentOf(change)) };
    },
    wasPaid: async (payment) => isPaid(payment, await freshNotes()),
    provePayment: async (payment, noticeKey) => {
      const all = await freshNotes();
      if (await isPaid(payment, all)) return null;
      const paid = commitmentOf(payment);
      const key = PAYMENT_NOTES + bigEndianHex(paid);
      const notes = notesToPay(all, payment.amount, JSON.parse(localStorage.getItem(key) ?? "null") as EarlierProof | null);
      localStorage.setItem(key, JSON.stringify({ notes: notes.map((note) => note.id), madeAt: Date.now() } satisfies EarlierProof));
      const change = { amount: totalOf(notes) - payment.amount, noteKey, blinding: await changeBlinding(paid) };
      return prove(network.poolContract, 0n, notes, payment, change, noticeKey);
    },
    proveJoin: async (amount) => {
      const all = await freshNotes();
      const notes = amount === undefined ? notesToTidy(all, network.minAmount) : notesToJoin(all, amount);
      if (!notes) return null;
      const joined = own(totalOf(notes));
      const proof = await prove(network.poolContract, 0n, notes, joined);
      return { ...proof, notes: notes.map((note) => note.id), spent: () => shows(joined) };
    },
    addNote: async (amount, blinding) => {
      const add = () => pool.importNote(amount, bigEndianHex(blinding));
      if (await add()) return true;
      // The payment may be newer than the last look at the pool
      await sync();
      return add();
    },
    close,
  };
}
