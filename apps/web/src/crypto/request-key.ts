import { x25519FromCode } from "./escrow";
import { type Bytes, newCode } from "./keys";

/** The IndexedDB database that holds this browser's request keys, by request id. */
export const REQUEST_KEY_DB = "aios-request-keys";
const STORE = "keys";

// The desktop window's storage lasts only while the app runs, so the request
// code can derive the key again after a restart.
const derive = (requestId: string, code: string) =>
  x25519FromCode(code, requestId, "aios request v1");

/** One request on the key store, resolved when its transaction commits. */
function run<T>(
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  // Node has no IndexedDB: nothing is stored there, and the code alone gives the key.
  if (typeof indexedDB === "undefined") return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(REQUEST_KEY_DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const request = op(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
      // Closes once the transaction ends, so a test can delete the database.
      db.close();
    };
  });
}

type Stored = { privateKey: CryptoKey; publicKey: Bytes };

/**
 * A request code, and the public half of the X25519 key derived from it and the
 * request id. Both halves are stored under the request id, the private one not
 * extractable.
 */
export async function newRequestKey(
  requestId: string,
): Promise<{ publicKey: Bytes; code: string }> {
  const code = newCode();
  const pair = await derive(requestId, code);
  await run("readwrite", (s) => s.put(pair, requestId));
  return { publicKey: pair.publicKey, code };
}

/** The stored pair; failing that, the pair derived from `code`; null with neither. */
async function pairOf(
  requestId: string,
  code?: string,
): Promise<Stored | null> {
  const stored = await run<Stored | undefined>("readonly", (s) =>
    s.get(requestId),
  );
  if (stored) return stored;
  if (code === undefined) return null;
  return derive(requestId, code);
}

/**
 * The stored private half; failing that, the key derived from `code`; null with
 * neither. Throws MalformedRecoveryCodeError for a mistyped code.
 */
export const requestKey = async (requestId: string, code?: string) =>
  (await pairOf(requestId, code))?.privateKey ?? null;

/**
 * The public half this browser made for the request, or derives again from
 * `code`: the only source of the fingerprint the person reads out, since the
 * server's copy may have been swapped. Null with neither.
 */
export const requestPublicKey = async (requestId: string, code?: string) =>
  (await pairOf(requestId, code))?.publicKey ?? null;

export async function forgetRequestKey(requestId: string): Promise<void> {
  await run("readwrite", (s) => s.delete(requestId));
}
