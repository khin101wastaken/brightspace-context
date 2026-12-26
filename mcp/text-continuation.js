// One bounded continuation per library. Stored only in memory, never on disk.
export class TextContinuation {
  #entry;
  #timer;
  constructor(ttlMs = 60000) { this.ttlMs = ttlMs; }

  clear() {
    clearTimeout(this.#timer);
    this.#entry = undefined;
  }

  get(key) {
    if (Date.now() >= this.#entry?.expires) this.clear();
    if (this.#entry?.key === key) return this.#entry.value;
  }

  remember(key, value) {
    this.clear();
    if (value.text.length > 2 * 1024 * 1024) return;
    this.#entry = {key, value, expires: Date.now() + this.ttlMs};
    this.#timer = setTimeout(() => this.clear(), this.ttlMs);
    this.#timer.unref();
  }
}
