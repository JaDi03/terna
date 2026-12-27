import { DatabaseSync } from "node:sqlite";

export interface SupplierEntry {
  identity: string;
  name: string;
  encryptionKey: string;
  signature: string;
}

/** The auditor's word on whose a deposit without a bid is. */
export interface StrayEntry {
  supplier: string;
  changeNote: string;
  amount: string;
  signature: string;
}

/** Something the contract said, as the network encodes it. */
export interface EventEntry {
  id: string;
  ledger: number;
  closedAt: string;
  transaction: string;
  topics: string[];
  value: string;
}

/** How much of a contract's history is kept: all of it from `since` to the ledger `until`. */
export interface ArchiveState {
  since: string;
  until: number;
  /** Where the copy goes on. */
  cursor: string;
}

/** Only public or already encrypted data is kept here; prices and keys never reach the server. */
export class Store {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS suppliers (
        identity TEXT PRIMARY KEY, name TEXT NOT NULL, encryption_key TEXT NOT NULL, signature TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS documents (hash TEXT PRIMARY KEY, body BLOB NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS strays (
        change_note TEXT PRIMARY KEY, supplier TEXT NOT NULL, amount TEXT NOT NULL, signature TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS archives (
        contract TEXT PRIMARY KEY, since TEXT NOT NULL, until INTEGER NOT NULL, cursor TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events (
        contract TEXT NOT NULL, id TEXT NOT NULL, ledger INTEGER NOT NULL, closed_at TEXT NOT NULL,
        tx TEXT NOT NULL, topics TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (contract, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS events_about ON events (contract, json_extract(topics, '$[1]'), id);
    `);
  }

  close(): void {
    this.#db.close();
  }

  /** The first name and key of a company stand; asking again renews its signature, which names the contract in use. */
  addSupplier(entry: SupplierEntry): boolean {
    this.#db
      .prepare(
        `INSERT INTO suppliers VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET signature = excluded.signature
         WHERE name = excluded.name AND encryption_key = excluded.encryption_key`,
      )
      .run(entry.identity, entry.name, entry.encryptionKey, entry.signature);
    const saved = this.#db.prepare("SELECT name, encryption_key FROM suppliers WHERE identity = ?").get(entry.identity);
    return saved?.name === entry.name && saved.encryption_key === entry.encryptionKey;
  }

  /** The `first` companies and then the newest, up to `limit`. Listed by ID, which does not tell who asked when. */
  suppliers(limit: number, first: string[]): SupplierEntry[] {
    return this.#db
      .prepare("SELECT * FROM suppliers ORDER BY identity IN (SELECT value FROM json_each(?)) DESC, rowid DESC LIMIT ?")
      .all(JSON.stringify(first), limit)
      .map((row) => ({
        identity: String(row.identity),
        name: String(row.name),
        encryptionKey: String(row.encryption_key),
        signature: String(row.signature),
      }))
      .sort((a, b) => (a.identity < b.identity ? -1 : 1));
  }

  putDocument(hash: string, body: Uint8Array): void {
    this.#db.prepare("INSERT INTO documents VALUES (?, ?) ON CONFLICT DO NOTHING").run(hash, body);
  }

  document(hash: string): Uint8Array<ArrayBuffer> | null {
    const body = this.#db.prepare("SELECT body FROM documents WHERE hash = ?").get(hash)?.body;
    return body instanceof Uint8Array ? new Uint8Array(body) : null;
  }

  putStray({ supplier, changeNote, amount, signature }: StrayEntry): void {
    this.#db.prepare("INSERT OR REPLACE INTO strays VALUES (?, ?, ?, ?)").run(changeNote, supplier, amount, signature);
  }

  strays(supplier: string, limit: number): Omit<StrayEntry, "supplier">[] {
    return this.#db
      .prepare("SELECT * FROM strays WHERE supplier = ? ORDER BY rowid DESC LIMIT ?")
      .all(supplier, limit)
      .map((row) => ({ changeNote: String(row.change_note), amount: String(row.amount), signature: String(row.signature) }));
  }
  archive(contract: string): ArchiveState | null {
    const row = this.#db.prepare("SELECT since, until, cursor FROM archives WHERE contract = ?").get(contract);
    return row ? { since: String(row.since), until: Number(row.until), cursor: String(row.cursor) } : null;
  }

  /** Saves the events and how far they reach together, so a crash never leaves a gap that looks complete. */
  saveEvents(contract: string, { since, until, cursor }: ArchiveState, events: EventEntry[]): void {
    this.#db.exec("BEGIN");
    try {
      const insert = this.#db.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING");
      for (const { id, ledger, closedAt, transaction, topics, value } of events) {
        insert.run(contract, id, ledger, closedAt, transaction, JSON.stringify(topics), value);
      }
      this.#db.prepare("INSERT OR REPLACE INTO archives VALUES (?, ?, ?, ?)").run(contract, since, until, cursor);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The oldest events after the one with id `after`. With `about`, only those whose second topic it is. */
  events(contract: string, after: string, limit: number, about?: string): EventEntry[] {
    const [only, values] = about === undefined ? ["", []] : ["AND json_extract(topics, '$[1]') = ?", [about]];
    return this.#db
      .prepare(`SELECT * FROM events WHERE contract = ? AND id > ? ${only} ORDER BY id LIMIT ?`)
      .all(contract, after, ...values, limit)
      .map((row) => ({
        id: String(row.id),
        ledger: Number(row.ledger),
        closedAt: String(row.closed_at),
        transaction: String(row.tx),
        topics: JSON.parse(String(row.topics)) as string[],
        value: String(row.value),
      }));
  }
}
