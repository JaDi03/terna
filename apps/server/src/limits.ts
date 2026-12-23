const DAY_MS = 24 * 3600 * 1000;

/** Counts uses per key and day. In memory: a restart gives everyone a fresh day. */
export class DailyLimits {
  #day = -1;
  #used = new Map<string, number>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Takes one use from every key, or from none if any of them is spent. */
  take(caps: Record<string, number>): boolean {
    const day = Math.floor(this.#now() / DAY_MS);
    if (day !== this.#day) {
      this.#day = day;
      this.#used = new Map();
    }
    const keys = Object.entries(caps);
    if (keys.some(([key, cap]) => (this.#used.get(key) ?? 0) >= cap)) return false;
    for (const [key] of keys) this.#used.set(key, (this.#used.get(key) ?? 0) + 1);
    return true;
  }

  /** Returns a use that came to nothing. */
  giveBack(key: string): void {
    const used = this.#used.get(key);
    if (used) this.#used.set(key, used - 1);
  }
}
