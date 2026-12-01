/**
 * The cookies of the one upstream, kept in the main process so no page sees
 * them. Domain and Path are ignored: every request goes to that upstream.
 */
export class CookieJar {
  #cookies = new Map<string, string>();

  store(setCookie: string[]): void {
    for (const line of setCookie) {
      const [pair = "", ...attributes] = line.split(";");
      const eq = pair.indexOf("=");
      if (eq < 1) continue;
      const name = pair.slice(0, eq).trim();
      const attribute = (key: string) =>
        attributes
          .map((a) => a.trim())
          .find((a) => a.toLowerCase().startsWith(`${key}=`))
          ?.slice(key.length + 1);
      const maxAge = attribute("max-age");
      const expires = attribute("expires");
      // Max-Age wins over Expires when both are sent (RFC 6265 5.3).
      const gone =
        maxAge !== undefined
          ? Number(maxAge) <= 0
          : expires !== undefined && Date.parse(expires) <= Date.now();
      if (gone) this.#cookies.delete(name);
      else this.#cookies.set(name, pair.slice(eq + 1).trim());
    }
  }

  header(): string | undefined {
    if (this.#cookies.size === 0) return undefined;
    return [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  clear(): void {
    this.#cookies.clear();
  }

  /** Every cookie replaced by `saved`. */
  replace(saved: Record<string, string>): void {
    this.#cookies = new Map(Object.entries(saved));
  }

  toJSON(): Record<string, string> {
    return Object.fromEntries(this.#cookies);
  }

  static from(saved: Record<string, string>): CookieJar {
    const jar = new CookieJar();
    for (const [k, v] of Object.entries(saved)) jar.#cookies.set(k, v);
    return jar;
  }
}
