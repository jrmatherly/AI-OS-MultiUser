/** The vault window's one way out: the preload's `window.aiosVault`. */

export type VaultState = { standalone: boolean } & (
  | { kind: "signed-out" }
  | { kind: "none"; enabled: boolean }
  | { kind: "needs-recovery" }
  | { kind: "orphan-key" }
  | { kind: "locked" }
  | { kind: "unlocked"; notes: number; unopened: number; writable: boolean }
);

export type Payload = {
  path: string;
  title: string;
  tags: string[];
  body: string;
};

export type VaultNote = {
  id: string;
  revision: number;
  head: number;
  updatedAt: string;
  behind: boolean;
} & Payload;

export type ListItem = {
  id: string;
  path: string;
  title: string;
  updatedAt: string;
  behind: boolean;
};

export type Hit = { id: string; path: string; title: string; snippet: string };

export type Deleted = {
  id: string;
  path: string;
  title: string;
  deletedAt: string;
};

/** What every method throws: one of the vault codes, and for STALE the newer note. */
export type VaultError = { code: string; message: string; current?: VaultNote };

type AiosVault = {
  state(): Promise<VaultState>;
  begin(passphrase: string): Promise<{ recoveryKey: string }>;
  confirm(recoveryKey: string): Promise<void>;
  unlock(passphrase: string): Promise<void>;
  recover(recoveryKey: string, passphrase: string): Promise<void>;
  recoveryKey(passphrase: string): Promise<string>;
  changePassphrase(current: string, next: string): Promise<void>;
  lock(): Promise<void>;
  list(): Promise<ListItem[]>;
  read(id: string): Promise<VaultNote | null>;
  search(query: string): Promise<Hit[]>;
  save(
    note: { id?: string; baseRevision?: number } & Payload,
  ): Promise<VaultNote>;
  remove(id: string): Promise<void>;
  refresh(): Promise<void>;
  deleted(): Promise<Deleted[]>;
  restore(id: string): Promise<VaultNote>;
  export(passphrase: string): Promise<{ saved: boolean }>;
  retireKey(): Promise<void>;
  deleteVault(): Promise<void>;
  dirty(path: string | null): Promise<void>;
  onLocked(listener: () => void): void;
};

export const vault = (window as unknown as { aiosVault: AiosVault }).aiosVault;

export const codeOf = (e: unknown): string =>
  typeof e === "object" &&
  e !== null &&
  typeof (e as VaultError).code === "string"
    ? (e as VaultError).code
    : "ERROR";

const lockedListeners = new Set<() => void>();
// The preload offers no way to remove a listener, so it gets one, once.
vault?.onLocked(() => {
  for (const fn of lockedListeners) fn();
});

/** Runs `fn` on each system lock until the returned function is called. */
export function onSystemLock(fn: () => void): () => void {
  lockedListeners.add(fn);
  return () => {
    lockedListeners.delete(fn);
  };
}
