import { VAULT_DELETED_DAYS, VAULT_DELETED_SHOWN } from "@aios/core/device";
import {
  type Head,
  type Remote,
  RemoteError,
  RemoteStaleError,
} from "./remote.js";

type Sealed = { nonce: Buffer; ciphertext: Buffer };
type Row = { revisions: Sealed[]; updatedAt: number; deletedAt?: number };

/**
 * For tests: a Remote that keeps what the server would, on a clock that moves
 * one millisecond a call. `calls` records every call with its arguments.
 */
export function memoryRemote(userId = "u1", email = "person@example.com") {
  const server = {
    me: { userId, email } as { userId: string; email: string } | null,
    member: true,
    enabled: true,
    checkValue: null as Buffer | null,
    notes: new Map<string, Row>(),
    clock: Date.parse("2026-12-01T00:00:00.000Z"),
    calls: [] as { name: string; args: unknown[] }[],
    /** The next call of `name` waits for the returned function. */
    hold(name: keyof Remote): () => void {
      let release = () => {};
      holds.set(name, new Promise<void>((r) => (release = r)));
      return release;
    },
    /** The next call of `name` not failed yet throws `e` after it is recorded. */
    fail(name: keyof Remote, e: Error): void {
      fails.set(name, [...(fails.get(name) ?? []), e]);
    },
  };
  const holds = new Map<string, Promise<void>>();
  const fails = new Map<string, Error[]>();
  const iso = (t: number) => new Date(t).toISOString();
  const tick = () => ++server.clock;
  const live = (id: string) => {
    const n = server.notes.get(id);
    if (n === undefined || n.deletedAt !== undefined)
      throw new RemoteError("NOT_FOUND");
    return n;
  };
  const requireOn = () => {
    if (!server.enabled) throw new RemoteError("VAULT_OFF");
  };
  const headOf = (id: string, n: Row, mark: boolean): Head => {
    const top = n.revisions.at(-1) as Sealed;
    return mark
      ? {
          id,
          revision: 0,
          nonce: Buffer.alloc(0),
          ciphertext: Buffer.alloc(0),
          updatedAt: "",
          deleted: true,
        }
      : {
          id,
          revision: n.revisions.length,
          ...top,
          updatedAt: iso(n.deletedAt ?? n.updatedAt),
          deleted: n.deletedAt !== undefined,
        };
  };

  const methods: Remote = {
    async whoAmI() {
      if (!server.member) throw new RemoteError("NOT_A_MEMBER");
      return server.me;
    },
    async state() {
      return {
        enabled: server.enabled,
        checkValue: server.checkValue,
        notes: [...server.notes.values()].filter(
          (n) => n.deletedAt === undefined,
        ).length,
      };
    },
    async create(checkValue) {
      requireOn();
      if (server.checkValue !== null) throw new RemoteError("VAULT_EXISTS");
      server.checkValue = Buffer.from(checkValue);
    },
    async deleteVault() {
      server.notes.clear();
      server.checkValue = null;
    },
    async heads(since) {
      const now = tick();
      const from = since === undefined ? undefined : Date.parse(since);
      const heads = [...server.notes]
        .filter(([, n]) =>
          from === undefined ? n.deletedAt === undefined : n.updatedAt >= from,
        )
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([id, n]) => headOf(id, n, n.deletedAt !== undefined));
      return { heads, now: iso(now), dropped: 0 };
    },
    async deleted() {
      const from = server.clock - VAULT_DELETED_DAYS * 86_400_000;
      return [...server.notes]
        .filter(([, n]) => n.deletedAt !== undefined && n.deletedAt > from)
        .sort(([, a], [, b]) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
        .slice(0, VAULT_DELETED_SHOWN)
        .map(([id, n]) => headOf(id, n, false));
    },
    async insert(note) {
      requireOn();
      if (server.checkValue === null) throw new RemoteError("VAULT_MISSING");
      if (server.notes.has(note.id)) throw new RemoteError("NOTE_EXISTS");
      const at = tick();
      server.notes.set(note.id, {
        revisions: [{ nonce: note.nonce, ciphertext: note.ciphertext }],
        updatedAt: at,
      });
      return { updatedAt: iso(at) };
    },
    async append(id, rev) {
      requireOn();
      const n = live(id);
      if (n.revisions.length !== rev.baseRevision)
        throw new RemoteStaleError(n.revisions.length);
      n.revisions.push({ nonce: rev.nonce, ciphertext: rev.ciphertext });
      n.updatedAt = tick();
      return { revision: n.revisions.length, updatedAt: iso(n.updatedAt) };
    },
    async remove(id) {
      const n = live(id);
      n.deletedAt = tick();
      n.updatedAt = n.deletedAt;
    },
    async revisions(id) {
      return live(id)
        .revisions.map((_, i) => i + 1)
        .reverse()
        .slice(0, 100);
    },
    async revision(id, n) {
      const r = live(id).revisions[n - 1];
      if (r === undefined) throw new RemoteError("NOT_FOUND");
      return r;
    },
  };

  const remote = Object.fromEntries(
    Object.entries(methods).map(([name, fn]) => [
      name,
      async (...args: unknown[]) => {
        server.calls.push({ name, args });
        const held = holds.get(name);
        holds.delete(name);
        await held;
        const failed = fails.get(name)?.shift();
        if (failed !== undefined) throw failed;
        return (fn as (...a: unknown[]) => unknown)(...args);
      },
    ]),
  ) as Remote;
  return { remote, server };
}
