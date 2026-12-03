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

/**
 * A request code, and the public half of the X25519 key derived from it and the
 * request id. The non-extractable private half is stored under the request id.
 */
export async function newRequestKey(
  requestId: string,
): Promise<{ publicKey: Bytes; code: string }> {
  const code = newCode();
  const { privateKey, publicKey } = await derive(requestId, code);
  await run("readwrite", (s) => s.put(privateKey, requestId));
  return { publicKey, code };
}

/**
 * The stored private half; failing that, the key derived from `code`; null with
 * neither. Throws MalformedRecoveryCodeError for a mistyped code.
 */
export async function requestKey(
  requestId: string,
  code?: string,
): Promise<CryptoKey | null> {
  const stored = await run<CryptoKey | undefined>("readonly", (s) =>
    s.get(requestId),
  );
  if (stored) return stored;
  if (code === undefined) return null;
  return (await derive(requestId, code)).privateKey;
}

export async function forgetRequestKey(requestId: string): Promise<void> {
  await run("readwrite", (s) => s.delete(requestId));
}
