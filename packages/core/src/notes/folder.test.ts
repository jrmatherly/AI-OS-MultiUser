import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import type { Config } from "../config/config.js";
import { DecryptError, openNote } from "../crypto/aead.js";
import { openDatabase } from "../db/connect.js";
import { migrate } from "../db/migrate.js";
import { type RawBuilder, type Tx, withSystem, withUser } from "../db/tx.js";
import {
  ownFolderKey,
  saveFolderKey,
  serverFolderKey,
} from "../keys/folder-key.js";
import {
  lockPersonalSpace,
  NoUserKeyError,
  rotateUserKey,
  saveUserKey,
  sealVerifier,
  WrongKeyError,
} from "../keys/user-keys.js";
import type { Actor } from "../policy/actor.js";
import type { Target } from "../policy/policy.js";
import {
  asAuthOwner,
  asOwner,
  createTestDatabase,
  forEachEngine,
  sql,
  stubAuthTables,
  testEnv,
  withOwnerTx,
} from "../testing/index.js";
import { exportScope } from "../transfer/export.js";
import { folderStored, turnFolderOff, turnFolderOn } from "./folder.js";
import {
  createNote,
  type DekSource,
  deleteNote,
  FolderOffError,
  getNote,
  getRevision,
  LockedError,
  listNotes,
  listRevisions,
  moveNote,
  NotFoundError,
  PathTakenError,
  saveByPath,
  updateNote,
} from "./repo.js";
import { searchPersonal } from "./search.js";

// Every folder key a call opens or stores, so a test can see whether it was zero-filled.
const held = vi.hoisted(() => [] as Buffer[]);
vi.mock("../keys/folder-key.js", async (original) => {
  const real = await original<typeof import("../keys/folder-key.js")>();
  return {
    ...real,
    ownFolderKey: async (...args: Parameters<typeof real.ownFolderKey>) => {
      const key = await real.ownFolderKey(...args);
      if (key !== undefined) held.push(key);
      return key;
    },
    saveFolderKey: (...args: Parameters<typeof real.saveFolderKey>) => {
      held.push(args[4]);
      return real.saveFolderKey(...args);
    },
  };
});

const pepper = randomBytes(32);
const code = (c: string) => expect.objectContaining({ code: c });

// Idempotent, because a second migrate runs the auth statements again.
const seedMembers = async () => [
  ...(await stubAuthTables()),
  `insert into auth.member (id, "organizationId", "userId", role) values
     ('m-own', 'o1', 'own', 'owner'), ('m-adm', 'o1', 'adm', 'admin')
     on conflict do nothing`,
];

/** A key row's input for `dek`, with eight recovery codes. */
const keyInput = async (dek: Buffer) => ({
  clientWrappedDek: randomBytes(60),
  kdfSalt: randomBytes(16),
  kdfParams: { memoryKiB: 65_536, iterations: 3, parallelism: 1 },
  ...(await sealVerifier(dek)),
  recovery: Array.from({ length: 8 }, () => ({
    wrappedDek: randomBytes(60),
    proofHash: randomBytes(32),
  })),
});

forEachEngine(
  "the Automation folder",
  (ctx) => {
    const as = <T>(userId: string, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, userId, fn);

    /** A new member with a personal space. */
    const person = async () => {
      const id = `u-${randomUUID()}`;
      await asAuthOwner(
        ctx.db,
        sql`insert into auth.member (id, "organizationId", "userId", role)
          values (${`m-${id}`}, 'o1', ${id}, 'member')`,
      );
      const dek = randomBytes(32);
      const input = await keyInput(dek);
      await as(id, (trx) => saveUserKey(trx, pepper, id, input));
      return { id, dek };
    };
    type Person = Awaited<ReturnType<typeof person>>;
    const leave = ({ id }: Person) =>
      asAuthOwner(ctx.db, sql`delete from auth.member where "userId" = ${id}`);

    const on = ({ id, dek }: Person) =>
      as(id, (trx) => turnFolderOn(trx, pepper, id, dek));
    const off = ({ id }: Person) => as(id, (trx) => turnFolderOff(trx, id));
    const ownKey = ({ id, dek }: Person) =>
      as(id, (trx) => ownFolderKey(trx, id, dek));
    const serverKey = ({ id }: Person, secret = pepper) =>
      as(id, (trx) => serverFolderKey(trx, secret, id));
    const stored = ({ id }: Person) => as(id, (trx) => folderStored(trx, id));

    const actorOf = ({ id }: Person): Actor => ({
      userId: id,
      sessionId: `s-${id}`,
      orgRole: "member",
      teamIds: [],
    });
    const mineOf = ({ id }: Person): Target => ({
      scope: "personal",
      ownerId: id,
    });
    const make = (p: Person, path: string, body: string, automation?: true) =>
      as(p.id, (trx) =>
        createNote(
          trx,
          actorOf(p),
          mineOf(p),
          { path, title: path, body, ...(automation && { automation }) },
          p.dek,
        ),
      );
    const read = (p: Person, id: string, dek: DekSource = p.dek) =>
      as(p.id, (trx) => getNote(trx, actorOf(p), id, dek));
    const list = (p: Person, dek: DekSource = p.dek) =>
      as(p.id, (trx) => listNotes(trx, actorOf(p), mineOf(p), dek));
    const move = (p: Person, id: string, to: "automation" | "standard") =>
      as(p.id, (trx) => moveNote(trx, actorOf(p), id, to, p.dek));
    const save = (p: Person, id: string, baseRevision: number, body: string) =>
      as(p.id, (trx) =>
        updateNote(trx, actorOf(p), id, { baseRevision, body }, p.dek),
      );
    const remove = (p: Person, id: string) =>
      as(p.id, (trx) => deleteNote(trx, actorOf(p), id, p.dek));

    /** The note and its revisions as they are stored. */
    const rowsOf = async (id: string) => ({
      note: (
        await asOwner(
          ctx.db,
          sql<{ tier: string; updated_at: Date; head_revision: number }>`
            select * from app.notes where id = ${id}`,
        )
      ).rows[0],
      revisions: (
        await asOwner(
          ctx.db,
          sql<{ revision: number; ciphertext: Uint8Array; nonce: Uint8Array }>`
            select * from app.note_revisions where note_id = ${id} order by revision`,
        )
      ).rows,
    });
    /** The body of each stored revision under `key`, or "closed". */
    const bodies = async (p: Person, id: string, key: Buffer) =>
      Promise.all(
        (await rowsOf(id)).revisions.map((r) =>
          openNote(
            key,
            { ownerId: p.id, noteId: id, revision: r.revision },
            {
              ciphertext: Buffer.from(r.ciphertext),
              nonce: Buffer.from(r.nonce),
            },
          ).then(
            (t) => t.body,
            (e) => (e instanceof DecryptError ? "closed" : Promise.reject(e)),
          ),
        ),
      );
    /** The folder's key, which has to be there. */
    const folderKey = async (p: Person) => {
      const key = await ownKey(p);
      if (key === undefined) throw new Error("no folder key");
      return key;
    };

    it("turning the folder on needs the person's key, and makes one key however often it is pressed", async () => {
      const ann = await person();
      await expect(
        on({ id: ann.id, dek: randomBytes(32) }),
      ).rejects.toBeInstanceOf(WrongKeyError);
      await expect(on({ id: "own", dek: ann.dek })).rejects.toBeInstanceOf(
        NoUserKeyError,
      );
      expect(await ownKey(ann)).toBeUndefined();
      expect(await serverKey(ann)).toBeUndefined();

      expect(await on(ann)).toBe(true);
      const key = await serverKey(ann);
      expect(key).toHaveLength(32);
      expect(await on(ann)).toBe(false);
      expect(await serverKey(ann)).toEqual(key);
      expect(await ownKey(ann)).toEqual(key);

      // On already, and still not without the key.
      await expect(
        on({ id: ann.id, dek: randomBytes(32) }),
      ).rejects.toBeInstanceOf(WrongKeyError);
    });

    it("the person's copy opens under their key alone, and the server's under the pepper alone, each for that person alone", async () => {
      const [ann, bob] = [await person(), await person()];
      for (const p of [ann, bob]) await on(p);
      const key = await ownKey(ann);
      expect(key).not.toEqual(await ownKey(bob));
      for (const dek of [bob.dek, pepper]) {
        await expect(ownKey({ id: ann.id, dek })).rejects.toBeInstanceOf(
          DecryptError,
        );
      }
      for (const secret of [ann.dek, randomBytes(32)]) {
        await expect(serverKey(ann, secret)).rejects.toBeInstanceOf(
          DecryptError,
        );
      }
      await asOwner(
        ctx.db,
        sql`update app.automation_keys t
          set own = f.own, own_nonce = f.own_nonce, server = f.server
          from app.automation_keys f
          where f.user_id = ${ann.id} and t.user_id = ${bob.id}`,
      );
      // With ann's own key, so that only the person it is bound to refuses.
      await expect(ownKey({ id: bob.id, dek: ann.dek })).rejects.toBeInstanceOf(
        DecryptError,
      );
      await expect(serverKey(bob)).rejects.toBeInstanceOf(DecryptError);
      expect(await ownKey(ann)).toEqual(key);
      expect(await serverKey(ann)).toEqual(key);
    });

    it("off deletes the server's copy and keeps the person's, and needs no key", async () => {
      const ann = await person();
      expect(await off(ann)).toBe(false);
      await on(ann);
      const key = await ownKey(ann);
      expect(await off(ann)).toBe(true);
      expect(await serverKey(ann)).toBeUndefined();
      expect(await ownKey(ann)).toEqual(key);
      expect(await off(ann)).toBe(false);
    });

    it("an off waits for a change of keys, which would otherwise turn the folder on again", async () => {
      const ann = await person();
      await on(ann);
      let turning: Promise<boolean> | undefined;
      await as(ann.id, async (trx) => {
        await lockPersonalSpace(trx, ann.id);
        turning = off(ann);
        await delay(300);
        await saveFolderKey(
          trx,
          pepper,
          ann.id,
          ann.dek,
          randomBytes(32),
          true,
        );
      });
      expect(await turning).toBe(true);
      expect(await serverKey(ann)).toBeUndefined();
    });

    it("off and on again gives the same key", async () => {
      const ann = await person();
      await on(ann);
      const key = await serverKey(ann);
      await off(ann);
      expect(await on(ann)).toBe(true);
      expect(await serverKey(ann)).toEqual(key);
      expect(await ownKey(ann)).toEqual(key);
    });

    it("both copies are replaced together, with the server's only while the folder is on", async () => {
      const ann = await person();
      await on(ann);
      for (const isOn of [true, false]) {
        const [dek, key] = [randomBytes(32), randomBytes(32)];
        await as(ann.id, (trx) =>
          saveFolderKey(trx, pepper, ann.id, dek, key, isOn),
        );
        expect(await ownKey({ id: ann.id, dek })).toEqual(key);
        expect(await serverKey(ann)).toEqual(isOn ? key : undefined);
      }
    });

    it("what is stored says whether the server has a copy, and whether a live note is in the folder", async () => {
      const [ann, bob] = [await person(), await person()];
      const note = (owner: string, tier: string) =>
        asOwner(
          ctx.db,
          sql`insert into app.notes (scope, owner_id, tier, head_revision)
            values ('personal', ${owner}, ${tier}, 1)`,
        );
      await note(ann.id, "standard");
      await note(bob.id, "automation");
      expect(await stored(ann)).toEqual({ key: false, empty: true });
      await on(ann);
      expect(await stored(ann)).toEqual({ key: true, empty: true });
      await note(ann.id, "automation");
      expect(await stored(ann)).toEqual({ key: true, empty: false });
      await off(ann);
      expect(await stored(ann)).toEqual({ key: false, empty: false });
      await asOwner(
        ctx.db,
        sql`update app.notes set deleted_at = now() where owner_id = ${ann.id}`,
      );
      expect(await stored(ann)).toEqual({ key: false, empty: true });
    });

    it("a person's row is theirs alone", async () => {
      const [ann, bob] = [await person(), await person()];
      await on(ann);
      const seen = async (trx: Tx) =>
        (
          await sql`select 1 from app.automation_keys
            where user_id = ${ann.id}`.execute(trx)
        ).rows.length;
      const change = (trx: Tx) =>
        sql`update app.automation_keys set server = null
          where user_id = ${ann.id} returning user_id`.execute(trx);
      const insert = (trx: Tx) =>
        sql`insert into app.automation_keys (user_id, own, own_nonce)
          values (${`${ann.id}-2`}, decode(repeat('00', 48), 'hex'),
            decode(repeat('00', 12), 'hex'))`.execute(trx);
      const others = [
        <T>(fn: (trx: Tx) => Promise<T>) => withSystem(ctx.db, fn),
        ...[bob.id, "adm", "own"].map(
          (id) =>
            <T>(fn: (trx: Tx) => Promise<T>) =>
              as(id, fn),
        ),
      ];
      expect(await as(ann.id, seen)).toBe(1);
      for (const other of others) {
        expect(await other(seen)).toBe(0);
        expect((await other(change)).rows).toEqual([]);
        await expect(other(insert)).rejects.toEqual(code("42501"));
      }
      expect(await stored(ann)).toMatchObject({ key: true });
    });

    it("a write by someone who has left is refused", async () => {
      const [never, wasOn, wasOff] = [
        await person(),
        await person(),
        await person(),
      ];
      await on(wasOn);
      await on(wasOff);
      await off(wasOff);
      for (const p of [never, wasOn, wasOff]) await leave(p);
      await expect(on(never)).rejects.toEqual(code("42501"));
      await expect(on(wasOff)).rejects.toEqual(code("42501"));
      await expect(off(wasOn)).rejects.toEqual(code("42501"));
      expect(await stored(never)).toMatchObject({ key: false });
      expect(await stored(wasOff)).toMatchObject({ key: false });
      expect(await stored(wasOn)).toMatchObject({ key: true });
    });

    it("a note moves in and out with every revision, and opens under one key alone", async () => {
      const ann = await person();
      await on(ann);
      const key = await folderKey(ann);
      const { id } = await make(ann, "a.md", "one");
      await save(ann, id, 1, "two");
      await save(ann, id, 2, "three");
      const all = ["one", "two", "three"];
      const closed = all.map(() => "closed");
      const before = await rowsOf(id);
      expect(await bodies(ann, id, ann.dek)).toEqual(all);

      expect(await move(ann, id, "automation")).toMatchObject({
        id,
        path: "a.md",
        body: "three",
        revision: 3,
        automation: true,
      });
      const inside = await rowsOf(id);
      expect(inside.note).toEqual({ ...before.note, tier: "automation" });
      expect(await bodies(ann, id, key)).toEqual(all);
      expect(await bodies(ann, id, ann.dek)).toEqual(closed);
      await move(ann, id, "automation");
      expect(await rowsOf(id)).toEqual(inside);

      expect(await move(ann, id, "standard")).not.toHaveProperty("automation");
      const outside = await rowsOf(id);
      expect(outside.note).toEqual(before.note);
      expect(await bodies(ann, id, ann.dek)).toEqual(all);
      expect(await bodies(ann, id, key)).toEqual(closed);
      await move(ann, id, "standard");
      expect(await rowsOf(id)).toEqual(outside);
    });

    it("a history longer than a page moves whole", async () => {
      const ann = await person();
      await on(ann);
      const { id } = await make(ann, "a.md", "1");
      for (let i = 1; i < 25; i++) await save(ann, id, i, String(i + 1));
      await move(ann, id, "automation");
      expect(await bodies(ann, id, await folderKey(ann))).toEqual(
        Array.from({ length: 25 }, (_, i) => String(i + 1)),
      );
    });

    it("a deleted, shared, vault or other person's note does not move", async () => {
      const [ann, bob] = [await person(), await person()];
      for (const p of [ann, bob]) await on(p);
      const gone = await make(ann, "gone.md", "gone");
      await remove(ann, gone.id);
      const theirs = await make(bob, "b.md", "bob's");
      const theirsIn = await make(bob, "in.md", "bob's", true);
      const insert = async (columns: RawBuilder<unknown>) => {
        const { rows } = await asOwner(
          ctx.db,
          sql<{ id: string }>`
            with n as (${columns} returning id, scope)
            , r as (insert into app.note_revisions
                (note_id, revision, author_id, body, ciphertext, nonce, size)
              select id, 1, ${ann.id},
                case scope when 'org' then 'text' end,
                case scope when 'personal' then decode(repeat('00', 20), 'hex') end,
                case scope when 'personal' then decode(repeat('00', 12), 'hex') end, 4
              from n)
            select id from n`,
        );
        return String(rows[0]?.id);
      };
      const shared = await insert(
        sql`insert into app.notes (scope, path, title, head_revision)
          values ('org', ${`${ann.id}.md`}, 'Shared', 1)`,
      );
      await asOwner(
        ctx.db,
        sql`insert into app.vault_keys (user_id, check_value)
          values (${ann.id}, ${randomBytes(32)})`,
      );
      const vault = await insert(
        sql`insert into app.notes (scope, owner_id, tier, head_revision)
          values ('personal', ${ann.id}, 'vault', 1)`,
      );
      const ids = [gone.id, theirs.id, theirsIn.id, shared, vault];
      const before = await Promise.all(ids.map(rowsOf));
      const refused = async () => {
        for (const id of [...ids, randomUUID()]) {
          for (const to of ["automation", "standard"] as const) {
            await expect(move(ann, id, to)).rejects.toBeInstanceOf(
              NotFoundError,
            );
          }
        }
      };
      await refused();
      // And not that the folder is off, which would say the note is there.
      await off(ann);
      await refused();
      expect(await Promise.all(ids.map(rowsOf))).toEqual(before);
    });

    it("nothing moves in while the folder is off, and a note moves out", async () => {
      const ann = await person();
      const a = await make(ann, "a.md", "a");
      const make2 = () => make(ann, "new.md", "new", true);
      // Never on, so there is no key at all.
      await expect(move(ann, a.id, "automation")).rejects.toBeInstanceOf(
        FolderOffError,
      );
      await expect(make2()).rejects.toBeInstanceOf(FolderOffError);
      await on(ann);
      const b = await make(ann, "b.md", "b", true);
      expect(b.automation).toBe(true);
      expect((await rowsOf(b.id)).note?.tier).toBe("automation");
      await off(ann);
      await expect(move(ann, a.id, "automation")).rejects.toBeInstanceOf(
        FolderOffError,
      );
      await expect(make2()).rejects.toBeInstanceOf(FolderOffError);
      expect((await read(ann, b.id)).body).toBe("b");
      await save(ann, b.id, 1, "b2");
      await move(ann, b.id, "standard");
      expect(await bodies(ann, b.id, ann.dek)).toEqual(["b", "b2"]);
      expect((await list(ann)).map((n) => [n.path, n.automation])).toEqual([
        ["a.md", undefined],
        ["b.md", undefined],
      ]);
    });

    it("a shared note never goes into the folder", async () => {
      const own = { userId: "own", sessionId: "s", orgRole: "owner" } as const;
      const title = `shared-${randomUUID()}`;
      const input = { path: `${title}.md`, title, body: "b" };
      await expect(
        as("own", (trx) =>
          createNote(
            trx,
            { ...own, teamIds: [] },
            { scope: "org" },
            { ...input, automation: true },
          ),
        ),
      ).rejects.toThrow("Only a personal note");
      const stored = await asOwner(
        ctx.db,
        sql`select 1 from app.notes where title = ${title}`,
      );
      expect(stored.rows).toEqual([]);
    });

    it("a move without the person's current key is refused", async () => {
      const ann = await person();
      await on(ann);
      const { id } = await make(ann, "a.md", "a");
      const before = await rowsOf(id);
      const moveWith = (dek: DekSource | undefined) =>
        as(ann.id, (trx) => moveNote(trx, actorOf(ann), id, "automation", dek));
      await expect(moveWith(undefined)).rejects.toBeInstanceOf(NotFoundError);
      await expect(moveWith(randomBytes(32))).rejects.toBeInstanceOf(
        LockedError,
      );
      expect(await rowsOf(id)).toEqual(before);
    });

    it("the folder's key opens the folder and nothing else, and writes nothing", async () => {
      const ann = await person();
      await on(ann);
      const inside = await make(ann, "in.md", "the plan", true);
      const outside = await make(ann, "out.md", "the plan");
      const server = await serverKey(ann);
      if (server === undefined) throw new Error("off");
      const folder = { folder: server };
      const [actor, mine] = [actorOf(ann), mineOf(ann)];
      const run = <T>(fn: (trx: Tx) => Promise<T>) => as(ann.id, fn);

      expect((await list(ann, folder)).map((n) => n.id)).toEqual([inside.id]);
      expect(
        (await run((trx) => searchPersonal(trx, actor, folder, "plan"))).map(
          (h) => h.id,
        ),
      ).toEqual([inside.id]);
      expect(await read(ann, inside.id, folder)).toMatchObject({
        body: "the plan",
        automation: true,
      });
      for (const id of [inside.id, outside.id]) {
        const reads = [
          (trx: Tx): Promise<unknown> => getNote(trx, actor, id, folder),
          (trx: Tx) => getRevision(trx, actor, id, 1, folder),
          (trx: Tx) => listRevisions(trx, actor, id, folder),
        ];
        for (const call of reads) {
          if (id === inside.id) await expect(run(call)).resolves.toBeDefined();
          else await expect(run(call)).rejects.toBeInstanceOf(NotFoundError);
        }
      }

      const before = await Promise.all([inside.id, outside.id].map(rowsOf));
      const note = { path: "new.md", title: "New", body: "x" };
      const org: Target = { scope: "org" };
      for (const write of [
        (trx: Tx): Promise<unknown> =>
          createNote(trx, actor, mine, note, folder),
        (trx: Tx) =>
          createNote(trx, actor, mine, { ...note, automation: true }, folder),
        (trx: Tx) =>
          createNote(trx, { ...actor, orgRole: "editor" }, org, note, folder),
        (trx: Tx) => saveByPath(trx, actor, mine, [note], folder),
        ...[inside.id, outside.id].flatMap((id) => [
          (trx: Tx) =>
            updateNote(trx, actor, id, { baseRevision: 1, body: "x" }, folder),
          (trx: Tx) => deleteNote(trx, actor, id, folder),
          (trx: Tx) => moveNote(trx, actor, id, "standard", folder),
          (trx: Tx) => moveNote(trx, actor, id, "automation", folder),
        ]),
      ]) {
        await expect(run(write)).rejects.toBeInstanceOf(LockedError);
      }
      expect(await Promise.all([inside.id, outside.id].map(rowsOf))).toEqual(
        before,
      );
      expect(await list(ann)).toHaveLength(2);
    });

    it("a path is one note's over both", async () => {
      const ann = await person();
      await on(ann);
      const inside = await make(ann, "in.md", "in", true);
      const outside = await make(ann, "out.md", "out");
      const rename = (id: string, path: string) =>
        as(ann.id, (trx) =>
          updateNote(
            trx,
            actorOf(ann),
            id,
            { baseRevision: 1, path, body: "x" },
            ann.dek,
          ),
        );
      for (const taken of [
        () => make(ann, "in.md", "x"),
        () => make(ann, "out.md", "x", true),
        () => rename(outside.id, "in.md"),
        () => rename(inside.id, "out.md"),
      ]) {
        await expect(taken()).rejects.toBeInstanceOf(PathTakenError);
      }
      expect((await list(ann)).map((n) => n.path)).toEqual(["in.md", "out.md"]);
    });

    it("a deleted folder note opens under the person's key alone", async () => {
      const ann = await person();
      await on(ann);
      const key = await folderKey(ann);
      const { id } = await make(ann, "a.md", "one", true);
      await save(ann, id, 1, "two");
      await remove(ann, id);
      const { note } = await rowsOf(id);
      expect(note).toMatchObject({
        tier: "standard",
        deleted_at: expect.any(Date),
      });
      expect(await bodies(ann, id, ann.dek)).toEqual(["one", "two"]);
      expect(await bodies(ann, id, key)).toEqual(["closed", "closed"]);
    });

    // These three can fail only on PostgreSQL: PGlite runs one transaction at a time.
    it("a save that waited for a move lands under the new key", async () => {
      const ann = await person();
      await on(ann);
      const key = await folderKey(ann);
      const { id } = await make(ann, "a.md", "one");
      let saving: ReturnType<typeof save> | undefined;
      await as(ann.id, async (trx) => {
        await moveNote(trx, actorOf(ann), id, "automation", ann.dek);
        saving = save(ann, id, 1, "two");
        await delay(300);
      });
      expect(await saving).toMatchObject({ revision: 2, automation: true });
      expect(await bodies(ann, id, key)).toEqual(["one", "two"]);
      expect(await bodies(ann, id, ann.dek)).toEqual(["closed", "closed"]);
    });

    it("a delete that waited for a move leaves nothing under the folder's key", async () => {
      const ann = await person();
      await on(ann);
      const { id } = await make(ann, "a.md", "one");
      let removing: Promise<void> | undefined;
      await as(ann.id, async (trx) => {
        await moveNote(trx, actorOf(ann), id, "automation", ann.dek);
        removing = remove(ann, id);
        await delay(300);
      });
      await removing;
      expect((await rowsOf(id)).note?.tier).toBe("standard");
      expect(await bodies(ann, id, ann.dek)).toEqual(["one"]);
    });

    it("a read that meets a move takes the tier and the text together", async () => {
      const ann = await person();
      await on(ann);
      const { id } = await make(ann, "a.md", "one");
      const reads = [
        () => read(ann, id),
        () =>
          as(ann.id, (trx) => getRevision(trx, actorOf(ann), id, 1, ann.dek)),
      ];
      for (const [i, start] of reads.entries()) {
        let reading: Promise<{ body: string }> | undefined;
        await withOwnerTx(ctx.db, async (trx) => {
          // Holds back a read of the text and not one of the note's row.
          await sql`lock table app.note_revisions in access exclusive mode`.execute(
            trx,
          );
          reading = start();
          await delay(300);
          const to = i === 0 ? "automation" : "standard";
          await moveNote(trx, actorOf(ann), id, to, ann.dek);
        });
        expect((await reading)?.body).toBe("one");
      }
    });

    it("no folder key that a call opens outlives it", async () => {
      const ann = await person();
      const [actor, mine] = [actorOf(ann), mineOf(ann)];
      await on(ann);
      const { id } = await make(ann, "in.md", "in", true);
      const other = await make(ann, "out.md", "out");
      const next = randomBytes(32);
      const note = (path: string) => ({ path, title: path, body: "x" });
      const calls: [string, (trx: Tx) => Promise<unknown>][] = [
        ["on", (trx) => turnFolderOn(trx, pepper, ann.id, ann.dek)],
        ["list", (trx) => listNotes(trx, actor, mine, ann.dek)],
        ["search", (trx) => searchPersonal(trx, actor, ann.dek, "in")],
        ["read", (trx) => getNote(trx, actor, id, ann.dek)],
        ["revision", (trx) => getRevision(trx, actor, id, 1, ann.dek)],
        ["export", (trx) => exportScope(trx, actor, mine, ann.dek)],
        [
          "create",
          (trx) => createNote(trx, actor, mine, note("n.md"), ann.dek),
        ],
        [
          "taken",
          (trx) => createNote(trx, actor, mine, note("in.md"), ann.dek),
        ],
        [
          "import",
          (trx) => saveByPath(trx, actor, mine, [note("in.md")], ann.dek),
        ],
        [
          "save",
          (trx) =>
            updateNote(trx, actor, id, { baseRevision: 1, body: "x" }, ann.dek),
        ],
        ["in", (trx) => moveNote(trx, actor, other.id, "automation", ann.dek)],
        ["delete", (trx) => deleteNote(trx, actor, other.id, ann.dek)],
        [
          "rotate",
          async (trx) =>
            rotateUserKey(trx, pepper, ann.id, {
              ...(await keyInput(next)),
              dek: ann.dek,
              newDek: next,
            }),
        ],
      ];
      await off(ann);
      for (const [name, call] of calls) {
        held.length = 0;
        const failed = await as(ann.id, call).then(
          () => false,
          (e) => e instanceof PathTakenError,
        );
        expect([name, failed]).toEqual([name, name === "taken"]);
        expect([name, held.length > 0]).toEqual([name, true]);
        expect([name, held.every((k) => k.equals(Buffer.alloc(32)))]).toEqual([
          name,
          true,
        ]);
      }
    });

    it("a database at 0014 that holds runs takes 0015, and none of them reads as having used the folder", async () => {
      const superUrl = testEnv("TEST_PG_URL");
      const pg =
        ctx.config.engine === "postgres" && superUrl
          ? await createTestDatabase(superUrl)
          : undefined;
      const config: Config = pg
        ? { ...ctx.config, ...pg.config }
        : { ...ctx.config, pgliteDir: `memory://${randomUUID()}` };
      // On PGlite, opened first so migrate shares the in-memory instance.
      const db = pg === undefined ? await openDatabase(config) : undefined;
      try {
        const opts = { authMigrations: seedMembers };
        await migrate(config, { ...opts, until: "0014_schedules" });
        const older = db ?? (await openDatabase(config));
        const run = (due: string): RawBuilder<unknown> =>
          sql`insert into app.schedule_runs
              (schedule_id, user_id, kind, due_at, claimed_at, boot, ended_at, outcome)
            select id, user_id, 'due', ${due}, now(), gen_random_uuid(), now(), 'done'
            from app.schedules`;
        await asOwner(
          older,
          sql`insert into app.schedules (user_id, sealed, nonce, at_time, days, zone, paused)
            select u, '', decode(repeat('00', 12), 'hex'), '07:00', '{1}', 'UTC', 'person'
            from unnest(array['own', 'adm']) u`,
        );
        await asOwner(older, run("2027-01-04T07:00:00Z"));
        if (db === undefined) await older.close();
        await migrate(config, opts);
        const after = db ?? (await openDatabase(config));
        try {
          await asOwner(after, run("2027-01-11T07:00:00Z"));
          const runs = await asOwner(
            after,
            sql`select user_id, read_folder from app.schedule_runs order by user_id`,
          );
          expect(runs.rows).toEqual(
            ["adm", "adm", "own", "own"].map((user_id) => ({
              user_id,
              read_folder: false,
            })),
          );
        } finally {
          if (db === undefined) await after.close();
        }
      } finally {
        await db?.close();
        await pg?.drop();
      }
    }, 60_000);
  },
  { authMigrations: seedMembers },
);
