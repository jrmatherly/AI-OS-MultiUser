/** Drops held keys when a session ends or a user's standing changes. */
export type KeyBus = {
  dropSession(sessionId: string): void;
  dropUser(userId: string): void;
};

/** Who asks for a key. A linked connection joins this union later. */
export type Caller = { kind: "session"; sessionId: string; userId: string };

export type UnlockStore = KeyBus & {
  set(caller: Caller, dek: Buffer): void;
  /** A copy of the key, which refreshes its idle time, or undefined when locked. */
  get(caller: Caller): Buffer | undefined;
  drop(caller: Caller): void;
  /** Stops the sweep and zero-fills every key. A later `set` throws. */
  stop(): void;
};

type Entry = { userId: string; key: Buffer; usedAt: number };

const SWEEP_MS = 60_000;

// Its own 32-byte allocation: Buffer.from would hand out a slice of Node's shared pool.
const copyOf = (key: Buffer) => {
  const out = Buffer.alloc(32);
  key.copy(out);
  return out;
};
const entriesOf = new WeakMap<UnlockStore, Map<string, Entry>>();

/**
 * Keys by session, in memory. Expiry is judged against `now` (milliseconds) on
 * every read, and a sweep each minute zero-fills keys nobody reads.
 */
export function createUnlockStore(opts: {
  idleSeconds: number;
  now?: () => number;
}): UnlockStore {
  const { now = Date.now } = opts;
  const idleMs = opts.idleSeconds * 1000;
  const entries = new Map<string, Entry>();
  const remove = (sessionId: string) => {
    entries.get(sessionId)?.key.fill(0);
    entries.delete(sessionId);
  };
  const sweep = () => {
    const t = now();
    for (const [id, e] of entries) if (t - e.usedAt > idleMs) remove(id);
  };
  const timer = setInterval(sweep, SWEEP_MS);
  timer.unref();
  let stopped = false;

  const store: UnlockStore = {
    set(caller, dek) {
      if (stopped) throw new Error("The unlock store is stopped");
      if (dek.length !== 32)
        throw new RangeError("A data key must be 32 bytes");
      remove(caller.sessionId);
      entries.set(caller.sessionId, {
        userId: caller.userId,
        key: copyOf(dek),
        usedAt: now(),
      });
    },
    get(caller) {
      const e = entries.get(caller.sessionId);
      if (e === undefined || e.userId !== caller.userId) return undefined;
      const t = now();
      if (t - e.usedAt > idleMs) {
        remove(caller.sessionId);
        return undefined;
      }
      e.usedAt = t;
      // A copy, so a drop during a request cannot leave it sealing under zeros.
      return copyOf(e.key);
    },
    drop(caller) {
      if (entries.get(caller.sessionId)?.userId === caller.userId) {
        remove(caller.sessionId);
      }
    },
    dropSession: remove,
    dropUser(userId) {
      for (const [id, e] of entries) if (e.userId === userId) remove(id);
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      for (const id of entries.keys()) remove(id);
    },
  };
  entriesOf.set(store, entries);
  return store;
}

/** Test hook: the store's own copy of a session's key. Not exported from the package entry. */
export function storedKeyForTest(
  store: UnlockStore,
  sessionId: string,
): Buffer | undefined {
  return entriesOf.get(store)?.get(sessionId)?.key;
}
