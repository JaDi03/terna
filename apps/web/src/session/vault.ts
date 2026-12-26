/** Keeps the signed-in company through a reload of its tab, not once the tab is closed. The key cannot be read out of the browser, not even by this page. */
const DATABASE = "terna-session";
const STORE = "keys";
const SESSION = "terna/session/v1";
const DRAFT = "terna/draft/";
const LASTS_MS = 12 * 3600_000;
/** When the page was left. A reload is back at once; a closed tab that somebody opens again is not. */
const LEFT = "terna/left";
const AWAY_MS = 2 * 60_000;

type Bytes = Uint8Array<ArrayBuffer>;

interface Kept {
  /** Of its key, one per sign-in. A duplicated tab shares it, and signing out in one ends both. */
  id: string;
  until: number;
  secret: string;
}

const encoder = new TextEncoder();
const base64 = (bytes: Bytes) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string): Bytes => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("the browser database failed"));
    };
  });

async function withKeys<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const opening = indexedDB.open(DATABASE, 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore(STORE);
  };
  const database = await done(opening);
  try {
    return await done(use(database.transaction(STORE, mode).objectStore(STORE)));
  } finally {
    database.close();
  }
}

export function markLeft(): void {
  sessionStorage.setItem(LEFT, String(Date.now()));
}

export function markBack(): void {
  sessionStorage.removeItem(LEFT);
}

function kept(): Kept | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(SESSION) ?? "null") as Kept | null;
    const left = Number(sessionStorage.getItem(LEFT) ?? Infinity);
    return value && Date.now() < value.until && Date.now() - left < AWAY_MS ? value : null;
  } catch {
    return null;
  }
}

/** `about` ties what is sealed to its place, so one draft cannot be passed off as another. */
async function seal(key: CryptoKey, about: string, plain: Bytes): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(about) }, key, plain);
  return `${base64(iv)}.${base64(new Uint8Array(sealed))}`;
}

async function open(key: CryptoKey, about: string, text: string): Promise<Bytes> {
  const [iv = "", sealed = ""] = text.split(".");
  const algorithm = { name: "AES-GCM", iv: fromBase64(iv), additionalData: encoder.encode(about) };
  return new Uint8Array(await crypto.subtle.decrypt(algorithm, key, fromBase64(sealed)));
}

const keyOf = async ({ id }: Kept): Promise<CryptoKey | null> => (await withKeys<unknown>("readonly", (store) => store.get(id)) as CryptoKey | undefined) ?? null;

export async function keepSession(secret: Bytes): Promise<void> {
  await forgetSession();
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const id = crypto.randomUUID();
  await withKeys("readwrite", (store) => store.put(key, id));
  const session: Kept = { id, until: Date.now() + LASTS_MS, secret: await seal(key, SESSION, secret) };
  sessionStorage.setItem(SESSION, JSON.stringify(session));
}

/** Whether something is kept, also when it ran out: `restoreSession` has to clear that. */
export const isKept = (): boolean => sessionStorage.getItem(SESSION) !== null;

export const isCurrent = (): boolean => kept() !== null;

/** The secret of the company that was signed in, or null when there is none, it ran out or it no longer opens. */
export async function restoreSession(): Promise<Bytes | null> {
  const session = kept();
  try {
    const key = session && (await keyOf(session));
    if (session && key) {
      const secret = await open(key, SESSION, session.secret);
      markBack();
      return secret;
    }
  } catch (error) {
    console.error("session:", error);
  }
  await forgetSession();
  return null;
}

/** Also what the company had typed and not sent. */
export async function forgetSession(): Promise<void> {
  let id: string | undefined;
  try {
    id = (JSON.parse(sessionStorage.getItem(SESSION) ?? "null") as Kept | null)?.id;
  } catch {
    // Unreadable: there is no key to look for
  }
  for (const name of Object.keys(sessionStorage)) if (name === SESSION || name === LEFT || name.startsWith(DRAFT)) sessionStorage.removeItem(name);
  if (id !== undefined) await withKeys("readwrite", (store) => store.delete(id)).catch(() => undefined);
}

/** What a form holds, by field name. */
export type Draft = Record<string, string[]>;

export async function saveDraft(name: string, draft: Draft): Promise<void> {
  const session = kept();
  if (!session) return;
  const key = await keyOf(session);
  if (!key) return;
  const sealed = await seal(key, DRAFT + name, encoder.encode(JSON.stringify(draft)));
  // The company may have signed out meanwhile
  if (kept()?.id === session.id) sessionStorage.setItem(DRAFT + name, sealed);
}

export async function readDraft(name: string): Promise<Draft> {
  const session = kept();
  const sealed = sessionStorage.getItem(DRAFT + name);
  if (!session || sealed === null) return {};
  try {
    const key = await keyOf(session);
    if (key) return JSON.parse(new TextDecoder().decode(await open(key, DRAFT + name, sealed))) as Draft;
  } catch (error) {
    console.error("draft:", error);
  }
  return {};
}

export function dropDraft(name: string): void {
  sessionStorage.removeItem(DRAFT + name);
}
