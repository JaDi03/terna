import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

/** Without news from the tour for this long, its companies are free again. */
export const IDLE_MS = 3 * 60_000;
export const MOST_MS = 30 * 60_000;

export interface Loan {
  token: string;
  until: Date;
}

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** Lends the one set of companies to one tour at a time: two at once would spend the same private notes. */
export class Lending {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(path: string, now: () => number = Date.now) {
    this.#db = new DatabaseSync(path);
    this.#now = now;
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS loan (
        id INTEGER PRIMARY KEY CHECK (id = 1), token_hash TEXT NOT NULL, started INTEGER NOT NULL, seen INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS top_ups (token_hash TEXT NOT NULL, company TEXT NOT NULL, PRIMARY KEY (token_hash, company)) STRICT;
    `);
  }

  close(): void {
    this.#db.close();
  }

  /** Null while someone else has them. */
  lend(): Loan | null {
    if (this.#current()) return null;
    const token = randomBytes(32).toString("hex");
    const now = this.#now();
    this.#db.exec("DELETE FROM top_ups");
    this.#db.prepare("INSERT OR REPLACE INTO loan VALUES (1, ?, ?, ?)").run(hashOf(token), now, now);
    return { token, until: new Date(now + IDLE_MS) };
  }

  /** When they are free again if the tour that has them says nothing more, or null when they already are. */
  freeAt(): Date | null {
    const loan = this.#current();
    return loan && new Date(loan.until);
  }

  holds(token: string): boolean {
    return this.#current()?.tokenHash === hashOf(token);
  }

  renew(token: string): Date | null {
    if (!this.holds(token)) return null;
    this.#db.prepare("UPDATE loan SET seen = ?").run(this.#now());
    return this.freeAt();
  }

  end(token: string): boolean {
    if (!this.holds(token)) return false;
    this.#db.exec("DELETE FROM loan");
    return true;
  }

  /** Notes that a company gets USDC in this loan, before any is sent. False when it already did. */
  topUp(token: string, company: string): boolean {
    if (!this.holds(token)) return false;
    return this.#db.prepare("INSERT INTO top_ups VALUES (?, ?) ON CONFLICT DO NOTHING").run(hashOf(token), company).changes === 1;
  }

  /** Lets a company ask again in this loan, when nothing was sent to it. */
  forgetTopUp(token: string, company: string): void {
    this.#db.prepare("DELETE FROM top_ups WHERE token_hash = ? AND company = ?").run(hashOf(token), company);
  }

  #current(): { tokenHash: string; until: number } | null {
    const row = this.#db.prepare("SELECT token_hash, started, seen FROM loan").get();
    if (!row) return null;
    const until = Math.min(Number(row.seen) + IDLE_MS, Number(row.started) + MOST_MS);
    return this.#now() < until ? { tokenHash: String(row.token_hash), until } : null;
  }
}
