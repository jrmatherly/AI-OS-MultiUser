import { randomUUID } from "node:crypto";
import {
  DecryptError,
  fileOf,
  MAX_VAULT_CIPHERTEXT,
  matcherOf,
  normalizePath,
  openNote,
  type PersonalPayload,
  plain,
  sealNote,
  snippetOf,
} from "@aios/core/device";
import { zipSync } from "fflate";
import {
  type Head,
  type Remote,
  RemoteError,
  RemoteStaleError,
} from "./remote.js";

/** `revision`: the one shown. `head`: the server's. `behind`: the head opens under no key. */
export type VaultNote = {
  id: string;
  revision: number;
  head: number;
  updatedAt: string;
  behind: boolean;
} & PersonalPayload;

export class PathTakenInVaultError extends Error {
  constructor() {
    super("Another vault note has this path. Choose another path.");
  }
}

export class StaleInVaultError extends Error {
  constructor(readonly current: VaultNote) {
    super(
      "This note was changed on another device. Compare the newer version with your text, then save again.",
    );
  }
}

export class VaultTooLargeError extends Error {
  constructor() {
    super(
      "This save would make the vault too large: a note is at most 1 MiB and the vault 50 MiB of text. Shorten the note or delete others.",
    );
  }
}

/** The store was closed, before the call or during it. */
export class VaultLockedError extends Error {
  constructor() {
    super("The vault is locked. Unlock it and try again.");
  }
}

export type Store = {
  /** By path, then id. */
  list(): {
    id: string;
    path: string;
    title: string;
    updatedAt: string;
    behind: boolean;
  }[];
  read(id: string): VaultNote | undefined;
  /** At most 20. */
  search(query: string): {
    id: string;
    path: string;
    title: string;
    snippet: string;
  }[];
  save(
    note: { id?: string; baseRevision?: number } & PersonalPayload,
  ): Promise<VaultNote>;
  remove(id: string): Promise<void>;
  refresh(): Promise<void>;
  /** Live notes with no revision that opens. */
  unopened(): number;
  /** Those that open, newest first. Asks the server each time. */
  deleted(): Promise<
    { id: string; path: string; title: string; deletedAt: string }[]
  >;
  /** Saves a new note from a deleted one's text. */
  restore(id: string): Promise<VaultNote>;
  exportZip(): Uint8Array;
  /** Drops every note. The key is the session's to zero. */
  close(): void;
};

const MAX_BODY_BYTES = 1_048_576;
const MAX_TEXT_BYTES = 50 * 1_048_576;
const OLDER_PER_NOTE = 20;
const OLDER_PER_OPEN = 200;
const HITS = 20;
// A row's time is its transaction's start, so a save that began before the last read can commit after it.
const REREAD_MS = 60_000;

const byPath = (a: VaultNote, b: VaultNote) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : a.id < b.id ? -1 : 1;
/** `path` with `suffix` before its `.md`. */
const withSuffix = (path: string, suffix: string) =>
  `${path.slice(0, -3)}${suffix}.md`;
const textBytes = (notes: Iterable<VaultNote>) => {
  let n = 0;
  for (const note of notes) n += Buffer.byteLength(note.body, "utf8");
  return n;
};
const payloadOf = (p: PersonalPayload): PersonalPayload => ({
  path: p.path,
  title: p.title,
  tags: [...p.tags],
  body: p.body,
});

export async function openStore(
  remote: Remote,
  key: Buffer,
  userId: string,
): Promise<Store> {
  let open = true;
  let notes = new Map<string, VaultNote>();
  /** Live notes with no revision that opens, by id, at the head they were read at. */
  let unopened = new Map<string, number>();
  let dropped = 0;
  let olderFetched = 0;
  let lastNow = "";

  const live = () => {
    if (!open) throw new VaultLockedError();
  };
  const aad = (noteId: string, revision: number) => ({
    ownerId: userId,
    noteId,
    revision,
  });
  /** The payload, or undefined when it opens under no key. */
  const tryOpen = async (
    noteId: string,
    revision: number,
    sealed: { nonce: Buffer; ciphertext: Buffer },
  ) => {
    try {
      return await openNote(key, aad(noteId, revision), sealed);
    } catch (e) {
      if (e instanceof DecryptError) return undefined;
      throw e;
    } finally {
      live();
    }
  };

  /** The note a live head shows: the head, else the newest of its 20 older revisions that opens. */
  async function shown(h: Head): Promise<VaultNote | undefined> {
    const note = (revision: number, p: PersonalPayload): VaultNote => ({
      id: h.id,
      revision,
      head: h.revision,
      updatedAt: h.updatedAt,
      behind: revision !== h.revision,
      ...payloadOf(p),
    });
    const top = await tryOpen(h.id, h.revision, h);
    if (top !== undefined) return note(h.revision, top);
    let older: number[];
    try {
      older = await remote.revisions(h.id);
    } catch (e) {
      // Deleted since the listing.
      if (e instanceof RemoteError && e.code === "NOT_FOUND") return undefined;
      throw e;
    } finally {
      live();
    }
    for (const n of older
      .filter((r) => r < h.revision)
      .slice(0, OLDER_PER_NOTE)) {
      if (olderFetched >= OLDER_PER_OPEN) break;
      olderFetched++;
      const sealed = await remote.revision(h.id, n).finally(live);
      const p = await tryOpen(h.id, n, sealed);
      if (p !== undefined) return note(n, p);
    }
    return undefined;
  }

  /** Applies one head. A head no newer than what the store holds changes nothing. */
  async function apply(
    h: Head,
    into: Map<string, VaultNote>,
    lost: Map<string, number>,
  ): Promise<void> {
    if (h.deleted) {
      into.delete(h.id);
      lost.delete(h.id);
      return;
    }
    const held = into.get(h.id)?.head ?? lost.get(h.id);
    if (held !== undefined && held >= h.revision) return;
    const n = await shown(h);
    if (n === undefined) {
      into.delete(h.id);
      lost.set(h.id, h.revision);
    } else {
      into.set(h.id, n);
      lost.delete(h.id);
    }
  }

  /** Rebuilds the store from a full listing. */
  async function load(): Promise<void> {
    const page = await remote.heads().finally(live);
    const fresh = new Map<string, VaultNote>();
    const lost = new Map<string, number>();
    for (const h of page.heads) await apply(h, fresh, lost);
    notes = fresh;
    unopened = lost;
    dropped = page.dropped;
    lastNow = page.now;
  }

  const sorted = () => [...notes.values()].sort(byPath);

  /** Seals and sends. A save already sent returns its result even if the store closed meanwhile. */
  async function save(
    input: { id?: string; baseRevision?: number } & PersonalPayload,
  ): Promise<VaultNote> {
    live();
    const payload = { ...payloadOf(input), path: normalizePath(input.path) };
    const current = input.id === undefined ? undefined : notes.get(input.id);
    if (input.id !== undefined && current === undefined)
      throw new RemoteError("NOT_FOUND");
    if (
      current !== undefined &&
      (input.baseRevision ?? current.head) !== current.head
    )
      throw new StaleInVaultError(current);
    if (
      payload.path !== current?.path &&
      [...notes.values()].some((n) => n.path === payload.path)
    ) {
      throw new PathTakenInVaultError();
    }
    const bytes = Buffer.byteLength(payload.body, "utf8");
    const before = textBytes(notes.values());
    const after =
      before - (current ? Buffer.byteLength(current.body, "utf8") : 0) + bytes;
    if (bytes > MAX_BODY_BYTES || (after > MAX_TEXT_BYTES && after >= before))
      throw new VaultTooLargeError();
    const id = current?.id ?? randomUUID();
    const revision = current === undefined ? 1 : current.head + 1;
    live();
    const sealed = await sealNote(key, aad(id, revision), payload);
    live();
    if (sealed.ciphertext.length > MAX_VAULT_CIPHERTEXT)
      throw new VaultTooLargeError();
    let updatedAt: string;
    try {
      updatedAt =
        current === undefined
          ? (await remote.insert({ id, ...sealed })).updatedAt
          : (await remote.append(id, { baseRevision: current.head, ...sealed }))
              .updatedAt;
    } catch (e) {
      if (!(e instanceof RemoteStaleError)) throw e;
      live();
      await refresh();
      const newer = notes.get(id);
      throw newer === undefined || newer.behind
        ? e
        : new StaleInVaultError(newer);
    }
    const saved: VaultNote = {
      id,
      revision,
      head: revision,
      updatedAt,
      behind: false,
      ...payload,
    };
    if (open) {
      notes.set(id, saved);
      unopened.delete(id);
    }
    return saved;
  }

  async function refresh(): Promise<void> {
    live();
    const since = new Date(Date.parse(lastNow) - REREAD_MS).toISOString();
    let page: Awaited<ReturnType<Remote["heads"]>>;
    try {
      page = await remote.heads(since).finally(live);
    } catch (e) {
      if (e instanceof RemoteError && e.code === "BAD_ANSWER") return load();
      throw e;
    }
    for (const h of page.heads) await apply(h, notes, unopened);
    lastNow = page.now;
  }

  await load();

  return {
    list() {
      live();
      return sorted().map(({ id, path, title, updatedAt, behind }) => ({
        id,
        path,
        title,
        updatedAt,
        behind,
      }));
    },
    read(id) {
      live();
      return notes.get(id);
    },
    search(query) {
      live();
      const match = matcherOf(query);
      if (match === undefined) return [];
      const hits: ReturnType<Store["search"]> = [];
      for (const n of sorted()) {
        const body = plain(n.body);
        if (![n.title, n.path, body].some((s) => match.test(s))) continue;
        hits.push({
          id: n.id,
          path: n.path,
          title: n.title,
          snippet: snippetOf(body, match),
        });
        if (hits.length === HITS) break;
      }
      return hits;
    },
    save,
    async remove(id) {
      live();
      await remote.remove(id);
      notes.delete(id);
      unopened.delete(id);
    },
    refresh,
    unopened() {
      live();
      return unopened.size + dropped;
    },
    async deleted() {
      live();
      const heads = await remote.deleted().finally(live);
      const out: Awaited<ReturnType<Store["deleted"]>> = [];
      for (const h of heads) {
        const p = await tryOpen(h.id, h.revision, h);
        if (p !== undefined)
          out.push({
            id: h.id,
            path: p.path,
            title: p.title,
            deletedAt: h.updatedAt,
          });
      }
      return out.sort(
        (a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt),
      );
    },
    async restore(id) {
      live();
      const h = (await remote.deleted().finally(live)).find((x) => x.id === id);
      const p = h && (await tryOpen(h.id, h.revision, h));
      if (p === undefined) throw new RemoteError("NOT_FOUND");
      let path = p.path;
      const taken = (q: string) => sorted().some((n) => n.path === q);
      for (let n = 1; taken(path); n++)
        path = withSuffix(p.path, n === 1 ? " (restored)" : ` (restored ${n})`);
      return save({ ...p, path });
    },
    exportZip() {
      live();
      const files: Record<string, Uint8Array> = {};
      for (const n of sorted()) {
        let name = n.path;
        for (let k = 2; Object.hasOwn(files, name); k++)
          name = withSuffix(n.path, ` (${k})`);
        files[name] = fileOf(name, n.title, n.body);
      }
      // Stored, not compressed, as a personal export is.
      return zipSync(files, { level: 0 });
    },
    close() {
      open = false;
      notes.clear();
      unopened.clear();
      dropped = 0;
    },
  };
}
