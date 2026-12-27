import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import type { Config } from "../config/config.js";
import { DecryptError } from "../crypto/aead.js";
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
  saveUserKey,
  sealVerifier,
  WrongKeyError,
} from "../keys/user-keys.js";
import {
  asAuthOwner,
  asOwner,
  createTestDatabase,
  forEachEngine,
  sql,
  stubAuthTables,
  testEnv,
} from "../testing/index.js";
import { folderStored, turnFolderOff, turnFolderOn } from "./folder.js";

const pepper = randomBytes(32);
const code = (c: string) => expect.objectContaining({ code: c });

// Idempotent, because a second migrate runs the auth statements again.
const seedMembers = async () => [
  ...(await stubAuthTables()),
  `insert into auth.member (id, "organizationId", "userId", role) values
     ('m-own', 'o1', 'own', 'owner'), ('m-adm', 'o1', 'adm', 'admin')
     on conflict do nothing`,
];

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
      const input = {
        clientWrappedDek: randomBytes(60),
        kdfSalt: randomBytes(16),
        kdfParams: { memoryKiB: 65_536, iterations: 3, parallelism: 1 },
        ...(await sealVerifier(dek)),
        recovery: Array.from({ length: 8 }, () => ({
          wrappedDek: randomBytes(60),
          proofHash: randomBytes(32),
        })),
      };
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
