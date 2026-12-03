// The spike behind src/crypto/escrow.ts and request-key.ts, run by
// escrow-crypto.spec.ts here and in apps/desktop/e2e. A page cannot import a
// source module, so flow.mjs's steps are written out here.

/** Installs the steps on the page as `globalThis.spike`. Runs in the page. */
export function install() {
  const X = { name: "X25519" };
  const { subtle } = crypto;
  const enc = new TextEncoder();
  const kdf = async (
    z: ArrayBuffer,
    salt: Uint8Array<ArrayBuffer>,
    info: string,
    use: KeyUsage,
  ) =>
    subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) },
      await subtle.importKey("raw", z, "HKDF", false, ["deriveKey"]),
      { name: "AES-GCM", length: 256 },
      false,
      [use],
    );
  const REQUEST_INFO = "aios request v1";
  const raw = async (pub: CryptoKey) =>
    Array.from(new Uint8Array(await subtle.exportKey("raw", pub)));
  const spike = {
    /** An X25519 key pair from 32 bytes, its public half read from the JWK. */
    async fromBytes(seed: number[]) {
      const pkcs8 = new Uint8Array([
        0x30,
        0x2e,
        0x02,
        0x01,
        0x00,
        0x30,
        0x05,
        0x06,
        0x03,
        0x2b,
        0x65,
        0x6e,
        0x04,
        0x22,
        0x04,
        0x20,
        ...seed,
      ]);
      const readable = await subtle.importKey("pkcs8", pkcs8, X, true, [
        "deriveBits",
      ]);
      const { x } = await subtle.exportKey("jwk", readable);
      const pub = await subtle.importKey(
        "jwk",
        { kty: "OKP", crv: "X25519", x },
        X,
        true,
        [],
      );
      const priv = await subtle.importKey("pkcs8", pkcs8, X, false, [
        "deriveBits",
      ]);
      return { priv, pub: await raw(pub) };
    },
    async seal(pub: number[], plain: number[], info: string) {
      const to = await subtle.importKey(
        "raw",
        new Uint8Array(pub),
        X,
        false,
        [],
      );
      const eph = (await subtle.generateKey(X, false, [
        "deriveBits",
      ])) as CryptoKeyPair;
      const ephPub = new Uint8Array(
        await subtle.exportKey("raw", eph.publicKey),
      );
      const k = await kdf(
        await subtle.deriveBits({ ...X, public: to }, eph.privateKey, 256),
        ephPub,
        info,
        "encrypt",
      );
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: enc.encode(info) },
        k,
        new Uint8Array(plain),
      );
      return [...ephPub, ...iv, ...new Uint8Array(ct)];
    },
    async open(priv: CryptoKey, sealed: number[], info: string) {
      const bytes = new Uint8Array(sealed);
      const ephPub = bytes.slice(0, 32);
      const from = await subtle.importKey("raw", ephPub, X, false, []);
      const k = await kdf(
        await subtle.deriveBits({ ...X, public: from }, priv, 256),
        ephPub,
        info,
        "decrypt",
      );
      const plain = await subtle.decrypt(
        {
          name: "AES-GCM",
          iv: bytes.slice(32, 44),
          additionalData: enc.encode(info),
        },
        k,
        bytes.slice(44),
      );
      return Array.from(new Uint8Array(plain));
    },
    /** One request on the "keys" store of the database "escrow-spike". */
    idb<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        const req = indexedDB.open("escrow-spike", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("keys");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const tx = req.result.transaction("keys", mode);
          const r = op(tx.objectStore("keys"));
          tx.oncomplete = () => resolve(r.result);
          tx.onabort = () => reject(tx.error);
          req.result.close();
        };
      });
    },
  };
  /** The key pair `fromBytes` makes of HKDF-SHA-256 over `code`, as request-key.ts derives one. */
  const fromCode = async (code: string, salt: string, info: string) => {
    const base = await subtle.importKey(
      "raw",
      enc.encode(code),
      "HKDF",
      false,
      ["deriveBits"],
    );
    const seed = await subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: enc.encode(salt),
        info: enc.encode(info),
      },
      base,
      256,
    );
    return spike.fromBytes(Array.from(new Uint8Array(seed)));
  };
  const steps = {
    ...spike,
    /** A key pair from random bytes seals `share` and opens it. */
    async derived(share: number[], info: string) {
      const seed = Array.from(crypto.getRandomValues(new Uint8Array(32)));
      const { priv, pub } = await spike.fromBytes(seed);
      const sealed = await spike.seal(pub, share, info);
      return {
        length: sealed.length,
        plain: await spike.open(priv, sealed, info),
      };
    },
    /** The key derived from `code` for "request-1", stored under that id, and `share` sealed to it. */
    async sealToStored(share: number[], info: string, code: string) {
      const { priv, pub } = await fromCode(code, "request-1", REQUEST_INFO);
      await spike.idb("readwrite", (s) => s.put(priv, "request-1"));
      return spike.seal(pub, share, info);
    },
    /** What the stored key opens. With `forget`, the database is then deleted. */
    async openStored(sealed: number[], info: string, forget: boolean) {
      const priv = await spike.idb<CryptoKey>("readonly", (s) =>
        s.get("request-1"),
      );
      const opened = {
        extractable: priv.extractable,
        plain: await spike.open(priv, sealed, info),
      };
      if (forget) {
        await new Promise((resolve, reject) => {
          const del = indexedDB.deleteDatabase("escrow-spike");
          del.onsuccess = resolve;
          del.onerror = () => reject(del.error);
        });
      }
      return opened;
    },
    /** Whether a key is stored for "request-1", and what the key derived again from `code` opens. */
    async openFromCode(sealed: number[], info: string, code: string) {
      const stored = await spike.idb<CryptoKey | undefined>("readonly", (s) =>
        s.get("request-1"),
      );
      const { priv } = await fromCode(code, "request-1", REQUEST_INFO);
      return {
        stored: stored !== undefined,
        plain: await spike.open(priv, sealed, info),
      };
    },
  };
  (globalThis as unknown as { spike: typeof steps }).spike = steps;
  return steps;
}
export type Spike = { spike: ReturnType<typeof install> };

export const SHARE = Array.from({ length: 33 }, (_, i) => i);
export const INFO = "aios escrow share v1\nuser-1\ncustodian-a";
export const CODE = "0123456789ABCDEFGHJKMNPQRS";
