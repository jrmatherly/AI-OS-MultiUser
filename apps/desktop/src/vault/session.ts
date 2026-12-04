import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { checkPassphrase } from "@aios/core/kdf-params";
import type { Keychain } from "../secrets.js";
import {
  bindOf,
  checkValueOf,
  keyOfRecovery,
  MistypedRecoveryKeyError,
  newVaultKey,
  recoveryKeyOf,
  unwrapKey,
  WrongRecoveryKeyError,
  wrapKey,
} from "./key.js";
import {
  keyFilePath,
  readKeyFile,
  retireKeyFile,
  writeKeyFile,
} from "./keyfile.js";
import { type Remote, RemoteError } from "./remote.js";
import { openStore, type Store, VaultLockedError } from "./store.js";

export type VaultState =
  | { kind: "signed-out" }
  /** No vault on the server, no key file here. */
  | { kind: "none"; enabled: boolean }
  /** A vault on the server, no key file here. */
  | { kind: "needs-recovery" }
  /** A key file here, and the server says there is no vault. */
  | { kind: "orphan-key" }
  | { kind: "locked" }
  | { kind: "unlocked"; notes: number; unopened: number; writable: boolean };

type LockReason = "asked" | "session-changed" | "system";

/** The key opens, and the server's check value does not match it. */
export class KeyNotThisVaultError extends Error {
  constructor() {
    super(
      "The vault key on this computer does not match this account's vault. It is kept as it is. Type the vault recovery key to open the vault.",
    );
  }
}

/** Its message is the sentence checkPassphrase returned, which holds nothing typed. */
export class PassphraseRuleError extends Error {}

export type VaultSession = {
  state(): Promise<VaultState>;
  /** Makes a key in memory only. */
  begin(passphrase: string): Promise<{ recoveryKey: string }>;
  /** Posts the check value, then writes the key file. */
  confirm(recoveryKey: string): Promise<void>;
  unlock(passphrase: string): Promise<void>;
  recover(recoveryKey: string, passphrase: string): Promise<void>;
  /** Unlocked only; the passphrase is checked against the key file. */
  recoveryKey(passphrase: string): Promise<string>;
  changePassphrase(current: string, next: string): Promise<void>;
  exportZip(passphrase: string): Promise<Uint8Array>;
  /** orphan-key: moves the key file aside. */
  retireKey(): void;
  /** The server's delete, then the key file moved aside. */
  deleteVault(): Promise<void>;
  store(): Store;
  /** Zero-fills the key, drops a pending begin, closes the store. */
  lock(reason?: LockReason): void;
  locked(listener: (reason: LockReason) => void): void;
};

type Who = { origin: string; userId: string; email: string };
type Opened = Who & { key: Buffer; remote: Remote; store?: Store };

const same = (a: Buffer, b: Buffer) =>
  a.length === b.length && timingSafeEqual(a, b);

const METHODS = [
  "whoAmI",
  "state",
  "create",
  "deleteVault",
  "heads",
  "deleted",
  "insert",
  "append",
  "remove",
  "revisions",
  "revision",
] as const satisfies readonly (keyof Remote)[];

export function createVaultSession(deps: {
  remote: Remote;
  keychain: Keychain;
  userData: string;
  origin: () => string | undefined;
  newKey?: () => Buffer;
}): VaultSession {
  let opened: Opened | undefined;
  let pending: (Who & { key: Buffer; passphrase: string }) | undefined;
  // Moves at every lock, so a call that awaited across one stops.
  let generation = 0;
  // Who the last state() found an orphaned key file for.
  let orphan: string | undefined;
  const listeners: ((reason: LockReason) => void)[] = [];

  const fileOf = (w: Pick<Who, "origin" | "userId">) =>
    keyFilePath(deps.userData, w.origin, w.userId);
  const bind = (w: Pick<Who, "origin" | "userId">) =>
    bindOf(w.origin, w.userId);

  function lock(reason: LockReason = "asked"): void {
    generation++;
    pending?.key.fill(0);
    pending = undefined;
    if (opened !== undefined) {
      opened.key.fill(0);
      opened.store?.close();
      opened = undefined;
    }
    for (const l of listeners) l(reason);
  }

  /** The remote for one opened vault: refused once the vault locked, and locking it when the session changed. */
  function boundRemote(o: Opened): Remote {
    const guarded = async <T>(fn: () => Promise<T>): Promise<T> => {
      if (opened !== o) throw new VaultLockedError();
      if (deps.origin() !== o.origin) {
        lock("session-changed");
        throw new VaultLockedError();
      }
      try {
        return await fn();
      } catch (e) {
        if (
          opened === o &&
          e instanceof RemoteError &&
          (e.code === "SIGNED_OUT" || e.code === "NOT_A_MEMBER")
        ) {
          lock("session-changed");
        }
        throw e;
      }
    };
    const r = deps.remote as unknown as Record<
      (typeof METHODS)[number],
      (...a: unknown[]) => Promise<unknown>
    >;
    return Object.fromEntries(
      METHODS.map((m) => [m, (...a: unknown[]) => guarded(() => r[m](...a))]),
    ) as Remote;
  }

  const remote = () => opened?.remote ?? deps.remote;

  /** The signed-in person at the current origin, or SIGNED_OUT. A different person or origin locks an open vault. */
  async function who(): Promise<Who> {
    if (opened !== undefined && deps.origin() !== opened.origin)
      lock("session-changed");
    const me = await remote().whoAmI();
    const origin = deps.origin();
    if (
      opened !== undefined &&
      (me?.userId !== opened.userId || origin !== opened.origin)
    ) {
      lock("session-changed");
    }
    if (me === null || origin === undefined)
      throw new RemoteError("SIGNED_OUT");
    return { origin, ...me };
  }

  function requireRule(passphrase: string, email: string): void {
    const why = checkPassphrase(passphrase, email);
    if (why !== null) throw new PassphraseRuleError(why);
  }

  /** Wraps a copy, since a lock zero-fills the key while Argon2id runs. */
  async function wrapCopy(key: Buffer, passphrase: string, w: Who) {
    const copy = Buffer.from(key);
    try {
      return await wrapKey(copy, passphrase, bind(w));
    } finally {
      copy.fill(0);
    }
  }

  function requireOpen(): Opened & { store: Store } {
    const o = opened;
    if (o?.store === undefined) throw new VaultLockedError();
    return o as Opened & { store: Store };
  }

  /** Checks the passphrase against the key file of the open vault. */
  async function requirePassphrase(
    o: Opened,
    passphrase: string,
  ): Promise<void> {
    const w = readKeyFile(fileOf(o), deps.keychain);
    if (w === null) throw new VaultLockedError();
    const g = generation;
    (await unwrapKey(w, passphrase, bind(o))).fill(0);
    if (g !== generation) throw new VaultLockedError();
  }

  /** Opens the store with `key`, unless a lock came after `g`. */
  async function openWith(w: Who, key: Buffer, g: number): Promise<void> {
    if (g !== generation) {
      key.fill(0);
      throw new VaultLockedError();
    }
    if (opened !== undefined) {
      opened.key.fill(0);
      opened.store?.close();
    }
    const o: Opened = { ...w, key, remote: deps.remote };
    o.remote = boundRemote(o);
    opened = o;
    const store = await openStore(o.remote, key, w.userId);
    if (opened !== o) {
      store.close();
      throw new VaultLockedError();
    }
    o.store = store;
  }

  return {
    async state() {
      let w: Who;
      try {
        w = await who();
      } catch (e) {
        if (e instanceof RemoteError && e.code === "SIGNED_OUT")
          return { kind: "signed-out" };
        throw e;
      }
      const s = await remote().state();
      const o = opened;
      if (o?.store !== undefined) {
        return {
          kind: "unlocked",
          notes: o.store.list().length,
          unopened: o.store.unopened(),
          writable: s.enabled,
        };
      }
      let held: boolean;
      try {
        held = readKeyFile(fileOf(w), deps.keychain) !== null;
      } catch {
        // An unreadable file must lead to a page that moves it aside: recovery with a vault, orphan-key without.
        held = s.checkValue === null;
      }
      orphan = held && s.checkValue === null ? fileOf(w) : undefined;
      if (s.checkValue === null)
        return held
          ? { kind: "orphan-key" }
          : { kind: "none", enabled: s.enabled };
      return held ? { kind: "locked" } : { kind: "needs-recovery" };
    },

    async begin(passphrase) {
      const g = generation;
      const w = await who();
      requireRule(passphrase, w.email);
      // A lock while the server answered drops this begin: no key is made or shown after it.
      if (g !== generation) throw new VaultLockedError();
      pending?.key.fill(0);
      const key = (deps.newKey ?? newVaultKey)();
      pending = { ...w, key, passphrase };
      return { recoveryKey: recoveryKeyOf(key) };
    },

    async confirm(recoveryKey) {
      const g = generation;
      const p = pending;
      if (p === undefined) throw new VaultLockedError();
      const typed = keyOfRecovery(recoveryKey);
      try {
        if (!same(typed, p.key)) throw new MistypedRecoveryKeyError();
      } finally {
        typed.fill(0);
      }
      // Only the person who began, at the same origin, may post the check value.
      const w = await who();
      if (w.origin !== p.origin || w.userId !== p.userId) {
        lock("session-changed");
        throw new VaultLockedError();
      }
      const wrapped = await wrapCopy(p.key, p.passphrase, p);
      if (g !== generation) throw new VaultLockedError();
      try {
        await deps.remote.create(checkValueOf(p.key, p.userId));
      } catch (e) {
        if (
          e instanceof RemoteError &&
          e.code === "VAULT_EXISTS" &&
          pending === p
        ) {
          p.key.fill(0);
          pending = undefined;
        }
        throw e;
      }
      // The vault exists from here, so its key file is written even if a lock came meanwhile.
      writeKeyFile(fileOf(p), deps.keychain, wrapped);
      if (pending !== p) throw new VaultLockedError();
      pending = undefined;
      await openWith(p, p.key, g);
    },

    async unlock(passphrase) {
      const g = generation;
      const w = await who();
      const s = await remote().state();
      // The state moved since the page read it: the page reads it again.
      if (s.checkValue === null) throw new VaultLockedError();
      const file = readKeyFile(fileOf(w), deps.keychain);
      if (file === null) throw new VaultLockedError();
      const key = await unwrapKey(file, passphrase, bind(w));
      if (!same(checkValueOf(key, w.userId), s.checkValue)) {
        key.fill(0);
        throw new KeyNotThisVaultError();
      }
      await openWith(w, key, g);
    },

    async recover(recoveryKey, passphrase) {
      const g = generation;
      const w = await who();
      requireRule(passphrase, w.email);
      const key = keyOfRecovery(recoveryKey);
      try {
        const s = await remote().state();
        if (s.checkValue === null) throw new VaultLockedError();
        if (!same(checkValueOf(key, w.userId), s.checkValue))
          throw new WrongRecoveryKeyError();
        const wrapped = await wrapCopy(key, passphrase, w);
        if (g !== generation) throw new VaultLockedError();
        writeKeyFile(fileOf(w), deps.keychain, wrapped);
      } catch (e) {
        key.fill(0);
        throw e;
      }
      await openWith(w, key, g);
    },

    async recoveryKey(passphrase) {
      const o = requireOpen();
      await requirePassphrase(o, passphrase);
      return recoveryKeyOf(o.key);
    },

    async changePassphrase(current, next) {
      const o = requireOpen();
      const g = generation;
      requireRule(next, (await who()).email);
      // A lock zero-fills the key, and a wrap of zeros must never replace the key file.
      if (g !== generation) throw new VaultLockedError();
      await requirePassphrase(o, current);
      const wrapped = await wrapCopy(o.key, next, o);
      if (g !== generation) throw new VaultLockedError();
      writeKeyFile(fileOf(o), deps.keychain, wrapped);
    },

    async exportZip(passphrase) {
      const o = requireOpen();
      await requirePassphrase(o, passphrase);
      return requireOpen().store.exportZip();
    },

    retireKey() {
      if (orphan === undefined)
        throw new Error(
          "There is no orphaned vault key file to move aside. Check the vault's state again.",
        );
      retireKeyFile(orphan);
      orphan = undefined;
    },

    async deleteVault() {
      const w = await who();
      await remote().deleteVault();
      if (opened !== undefined) lock("asked");
      const file = fileOf(w);
      if (existsSync(file)) retireKeyFile(file);
    },

    store: () => requireOpen().store,
    lock,
    locked(listener) {
      listeners.push(listener);
    },
  };
}
