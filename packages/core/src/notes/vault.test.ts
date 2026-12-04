import { randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { Config } from "../config/config.js";
import { openDatabase } from "../db/connect.js";
import { migrate } from "../db/migrate.js";
import { type Tx, withUser } from "../db/tx.js";
import { purgePersonalSpace } from "../keys/user-keys.js";
import {
  asOwner,
  createTestDatabase,
  forEachEngine,
  sql,
  stubAuthTables,
  testEnv,
} from "../testing/index.js";
import { NotFoundError } from "./repo.js";
import {
  appendVaultRevision,
  createVault,
  deletedVaultNotes,
  deleteVaultNote,
  insertVaultNote,
  MAX_VAULT_CIPHERTEXT,
  MAX_VAULT_NOTES,
  NoteExistsError,
  VaultExistsError,
  VaultFullError,
  type VaultHead,
  VaultMissingError,
  VaultStaleError,
  vaultHeads,
  vaultState,
} from "./vault.js";

// adm is an admin, so may purge; the people with vaults are not members.
const seedAuth = async () => [
  ...(await stubAuthTables()),
  `insert into auth."user" (id, email) values ('adm', 'adm@example.com')`,
  `insert into auth.member (id, "organizationId", "userId", role) values
     ('m-adm', 'o1', 'adm', 'admin')`,
];

const sealed = (size = 40) => ({
  nonce: randomBytes(12),
  ciphertext: randomBytes(size),
});

// These seed megabytes or thousands of rows, which a CI runner does not finish in the default 5 s.
const SLOW = 60_000;

forEachEngine(
  "vault notes",
  (ctx) => {
    const as = <T>(userId: string, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, userId, fn);

    /** A person with a vault and no notes. */
    const person = async () => {
      const id = `u-${randomUUID()}`;
      const checkValue = randomBytes(32);
      await as(id, (trx) => createVault(trx, id, checkValue));
      return { id, checkValue };
    };

    const insert = (owner: string, size = 40) => {
      const id = randomUUID();
      return as(owner, (trx) =>
        insertVaultNote(trx, owner, { id, ...sealed(size) }),
      ).then(() => id);
    };

    /** `count` vault notes written straight to the table, each with one revision of `size` bytes. */
    const seed = async (
      owner: string,
      count: number,
      opts: { deletedAt?: Date; size?: number } = {},
    ) => {
      const deletedAt = opts.deletedAt ?? null;
      const size = opts.size ?? 40;
      await asOwner(
        ctx.db,
        sql`
          insert into app.notes (id, scope, owner_id, tier, head_revision, updated_at, deleted_at)
          select gen_random_uuid(), 'personal', ${owner}, 'vault', 1,
            coalesce(${deletedAt}::timestamptz, now()), ${deletedAt}::timestamptz
          from generate_series(1, ${count})`,
      );
      await asOwner(
        ctx.db,
        sql`
          insert into app.note_revisions (note_id, revision, author_id, ciphertext, nonce, size)
          select n.id, 1, ${owner}, convert_to(repeat('x', ${size}), 'UTF8'),
            ${randomBytes(12)}, ${size}
          from app.notes n
          where n.owner_id = ${owner}
            and not exists (select 1 from app.note_revisions r where r.note_id = n.id)`,
      );
    };

    const dbNow = async () =>
      (await asOwner(ctx.db, sql<{ now: Date }>`select now() as now`)).rows[0]
        ?.now as Date;

    /** Every head, following `next` from the first page. */
    const allHeads = async (owner: string, since?: Date) => {
      const pages: VaultHead[][] = [];
      let after: string | undefined;
      do {
        const page = await as(owner, (trx) =>
          vaultHeads(trx, owner, { since, after }),
        );
        pages.push(page.notes);
        after = page.next ?? undefined;
      } while (after !== undefined);
      return pages;
    };

    it("a vault note cannot be inserted before the vault exists", async () => {
      const owner = `u-${randomUUID()}`;
      await expect(
        as(owner, (trx) =>
          insertVaultNote(trx, owner, { id: randomUUID(), ...sealed() }),
        ),
      ).rejects.toBeInstanceOf(VaultMissingError);
      await expect(
        as(
          owner,
          (trx) =>
            sql`insert into app.notes (scope, owner_id, tier, head_revision)
                values ('personal', ${owner}, 'vault', 1)`.execute(
              trx,
            ) as Promise<unknown>,
        ),
      ).rejects.toThrow(/vault/);
    });

    it("a second createVault is refused, and the first check value stands", async () => {
      const p = await person();
      await expect(
        as(p.id, (trx) => createVault(trx, p.id, randomBytes(32))),
      ).rejects.toBeInstanceOf(VaultExistsError);
      expect(await as(p.id, (trx) => vaultState(trx, p.id))).toEqual({
        checkValue: p.checkValue,
        notes: 0,
      });
    });

    it("a note id already in use is refused", async () => {
      const p = await person();
      const id = await insert(p.id);
      await expect(
        as(p.id, (trx) => insertVaultNote(trx, p.id, { id, ...sealed() })),
      ).rejects.toBeInstanceOf(NoteExistsError);
    });

    it("heads since a time hold only what changed after it, a revised note with its ciphertext and a deleted one as a mark with none", async () => {
      const p = await person();
      const [a, b, c] = [
        await insert(p.id),
        await insert(p.id),
        await insert(p.id),
      ];
      // A second back, so no write here shares a clock tick with `since`.
      await asOwner(
        ctx.db,
        sql`update app.notes set updated_at = updated_at - interval '1 second' where owner_id = ${p.id}`,
      );
      const since = await dbNow();
      const revised = sealed(50);
      await as(p.id, (trx) =>
        appendVaultRevision(trx, p.id, b, { baseRevision: 1, ...revised }),
      );
      await as(p.id, (trx) => deleteVaultNote(trx, p.id, c));
      const [page, ...more] = await allHeads(p.id, since);
      expect(more).toEqual([]);
      expect(
        page?.map((h) => ({
          id: h.id,
          revision: h.revision,
          deleted: h.deleted,
          nonce: h.nonce,
          ciphertext: h.ciphertext,
        })),
      ).toEqual(
        [
          { id: b, revision: 2, deleted: false, ...revised },
          {
            id: c,
            revision: 1,
            deleted: true,
            nonce: Buffer.alloc(0),
            ciphertext: Buffer.alloc(0),
          },
        ].sort((x, y) => (x.id < y.id ? -1 : 1)),
      );
      expect(page?.some((h) => h.id === a)).toBe(false);
    });

    it(
      "a listing with no since holds no deleted note, with 5,001 deleted notes seeded",
      async () => {
        const p = await person();
        const live = [await insert(p.id), await insert(p.id)].sort();
        await seed(p.id, 5_001, { deletedAt: new Date() });
        const pages = await allHeads(p.id);
        expect(pages.flat().map((h) => [h.id, h.deleted])).toEqual(
          live.map((id) => [id, false]),
        );
      },
      SLOW,
    );

    it("the deleted listing holds a note deleted today with its ciphertext, not one deleted 31 days ago, and at most 100", async () => {
      const p = await person();
      const today = sealed();
      const id = randomUUID();
      await as(p.id, (trx) => insertVaultNote(trx, p.id, { id, ...today }));
      await as(p.id, (trx) => deleteVaultNote(trx, p.id, id));
      const old = await insert(p.id);
      await as(p.id, (trx) => deleteVaultNote(trx, p.id, old));
      await asOwner(
        ctx.db,
        sql`update app.notes set deleted_at = now() - interval '31 days' where id = ${old}`,
      );
      const first = await as(p.id, (trx) => deletedVaultNotes(trx, p.id, {}));
      expect(first.next).toBeNull();
      expect(
        first.notes.map((h) => ({
          id: h.id,
          deleted: h.deleted,
          nonce: h.nonce,
          ciphertext: h.ciphertext,
        })),
      ).toEqual([{ id, deleted: true, ...today }]);
      // Deleted a day ago, so older than the note above and newer than the cut.
      await seed(p.id, 150, {
        deletedAt: new Date(Date.now() - 86_400_000),
      });
      const seen: VaultHead[] = [];
      let after: string | undefined;
      do {
        const page = await as(p.id, (trx) =>
          deletedVaultNotes(trx, p.id, { after }),
        );
        seen.push(...page.notes);
        after = page.next ?? undefined;
      } while (after !== undefined);
      expect(seen).toHaveLength(100);
      expect(new Set(seen.map((h) => h.id)).size).toBe(100);
      expect(seen[0]?.id).toBe(id);
      expect(seen.some((h) => h.id === old)).toBe(false);
    });

    it("another person's deleted notes are not in the deleted listing", async () => {
      const p = await person();
      const q = await person();
      const id = await insert(q.id);
      await as(q.id, (trx) => deleteVaultNote(trx, q.id, id));
      expect(await as(p.id, (trx) => deletedVaultNotes(trx, p.id, {}))).toEqual(
        { notes: [], next: null },
      );
    });

    it(
      "heads come in pages that stop at 8 MiB, and following next reaches every head once",
      async () => {
        const p = await person();
        const ids: string[] = [];
        for (let i = 0; i < 5; i++)
          ids.push(await insert(p.id, MAX_VAULT_CIPHERTEXT));
        const pages = await allHeads(p.id);
        // 2.5 MiB each: the fourth takes the page to 10 MiB, past 8, and closes it.
        expect(pages.map((page) => page.length)).toEqual([4, 1]);
        expect(pages.flat().map((h) => h.id)).toEqual(ids.sort());
      },
      SLOW,
    );

    it("a save on a stale base is refused with the current revision's number", async () => {
      const p = await person();
      const id = await insert(p.id);
      await as(p.id, (trx) =>
        appendVaultRevision(trx, p.id, id, { baseRevision: 1, ...sealed() }),
      );
      const stale = await as(p.id, (trx) =>
        appendVaultRevision(trx, p.id, id, { baseRevision: 1, ...sealed() }),
      ).catch((e: unknown) => e);
      expect(stale).toBeInstanceOf(VaultStaleError);
      expect((stale as VaultStaleError).current).toBe(2);
    });

    it(
      "the 5,001st live note is refused, and deleting one makes room",
      async () => {
        const p = await person();
        await seed(p.id, MAX_VAULT_NOTES - 1);
        const last = await insert(p.id);
        await expect(insert(p.id)).rejects.toBeInstanceOf(VaultFullError);
        await as(p.id, (trx) => deleteVaultNote(trx, p.id, last));
        await expect(insert(p.id)).resolves.toBeTypeOf("string");
        expect((await as(p.id, (trx) => vaultState(trx, p.id))).notes).toBe(
          MAX_VAULT_NOTES,
        );
      },
      SLOW,
    );

    it(
      "a save that would pass 64 MiB of live ciphertext is refused, and deleting a note makes room",
      async () => {
        const p = await person();
        // 25 of 2.5 MiB is 62.5 MiB, and 1.5 MiB is left.
        await seed(p.id, 24, { size: MAX_VAULT_CIPHERTEXT });
        const last = await insert(p.id, MAX_VAULT_CIPHERTEXT);
        await expect(insert(p.id, MAX_VAULT_CIPHERTEXT)).rejects.toBeInstanceOf(
          VaultFullError,
        );
        const small = await insert(p.id, 1_000_000);
        await expect(
          as(p.id, (trx) =>
            appendVaultRevision(trx, p.id, small, {
              baseRevision: 1,
              ...sealed(MAX_VAULT_CIPHERTEXT),
            }),
          ),
        ).rejects.toBeInstanceOf(VaultFullError);
        await as(p.id, (trx) => deleteVaultNote(trx, p.id, last));
        await expect(insert(p.id, MAX_VAULT_CIPHERTEXT)).resolves.toBeTypeOf(
          "string",
        );
      },
      SLOW,
    );

    it("a deleted note answers not found to a save and a delete", async () => {
      const p = await person();
      const id = await insert(p.id);
      await as(p.id, (trx) => deleteVaultNote(trx, p.id, id));
      await expect(
        as(p.id, (trx) => deleteVaultNote(trx, p.id, id)),
      ).rejects.toBeInstanceOf(NotFoundError);
      await expect(
        as(p.id, (trx) =>
          appendVaultRevision(trx, p.id, id, { baseRevision: 1, ...sealed() }),
        ),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it("a purge deletes the vault_keys row", async () => {
      const p = await person();
      await insert(p.id);
      expect(await as("adm", (trx) => purgePersonalSpace(trx, p.id))).toBe(1);
      const rows = await asOwner(
        ctx.db,
        sql`select 1 from app.vault_keys where user_id = ${p.id}`,
      );
      expect(rows.rows).toEqual([]);
    });

    it(
      "the migration runs on a database that already holds notes and keys",
      async () => {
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
          const opts = { authMigrations: stubAuthTables };
          await migrate(config, { ...opts, until: "0009_escrow" });
          const older = db ?? (await openDatabase(config));
          const owner = `u-${randomUUID()}`;
          const note = randomUUID();
          await asOwner(
            older,
            sql`insert into app.notes (id, scope, owner_id, tier, head_revision)
              values (${note}, 'personal', ${owner}, 'standard', 1)`,
          );
          await asOwner(
            older,
            sql`insert into app.note_revisions (note_id, revision, author_id, ciphertext, nonce, size)
              values (${note}, 1, ${owner}, ${randomBytes(40)}, ${randomBytes(12)}, 40)`,
          );
          if (db === undefined) await older.close();
          await migrate(config, opts);
          const after = db ?? (await openDatabase(config));
          try {
            await withUser(after, owner, (trx) =>
              createVault(trx, owner, randomBytes(32)),
            );
            const id = randomUUID();
            await withUser(after, owner, (trx) =>
              insertVaultNote(trx, owner, { id, ...sealed() }),
            );
            const left = await asOwner(
              after,
              sql<{ tier: string }>`
              select tier from app.notes where owner_id = ${owner} order by tier`,
            );
            expect(left.rows.map((r) => r.tier)).toEqual(["standard", "vault"]);
          } finally {
            if (db === undefined) await after.close();
          }
        } finally {
          await db?.close();
          await pg?.drop();
        }
      },
      SLOW,
    );
  },
  { authMigrations: seedAuth },
);
