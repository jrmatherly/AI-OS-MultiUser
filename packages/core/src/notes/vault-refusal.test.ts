import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { sealNote } from "../crypto/aead.js";
import { type Tx, withUser } from "../db/tx.js";
import {
  purgePersonalSpace,
  rotateUserKey,
  saveUserKey,
  sealVerifier,
} from "../keys/user-keys.js";
import type { Actor } from "../policy/actor.js";
import type { Target } from "../policy/policy.js";
import {
  asAuthOwner,
  asOwner,
  forEachEngine,
  sql,
  stubAuthTables,
} from "../testing/index.js";
import { exportScope } from "../transfer/export.js";
import { turnFolderOn } from "./folder.js";
import {
  createNote,
  deleteNote,
  getNote,
  getRevision,
  listNotes,
  listRevisions,
  moveNote,
  NotFoundError,
  saveByPath,
  updateNote,
} from "./repo.js";
import { searchPersonal } from "./search.js";

// adm is an admin, so may purge.
const seedAuth = async () => [
  ...(await stubAuthTables()),
  `insert into auth."user" (id, email) values ('adm', 'adm@example.com')`,
  `insert into auth.member (id, "organizationId", "userId", role) values
     ('m-adm', 'o1', 'adm', 'admin')`,
];

const pepper = randomBytes(32);
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest();

/** A key row's input for `dek`, with eight recovery codes. */
const keyInput = async (dek: Buffer) => ({
  clientWrappedDek: randomBytes(60),
  kdfSalt: randomBytes(16),
  kdfParams: { memoryKiB: 65_536, iterations: 3, parallelism: 1 },
  ...(await sealVerifier(dek)),
  recovery: Array.from({ length: 8 }, () => ({
    wrappedDek: randomBytes(60),
    proofHash: sha256(randomBytes(32)),
  })),
});

forEachEngine(
  "vault notes on the server",
  (ctx) => {
    const as = <T>(userId: string, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, userId, fn);

    /** A member with a key row, two Standard notes, one in the Automation folder and one vault note sealed under a key the server never has. */
    const space = async () => {
      const owner = `u-${randomUUID()}`;
      const actor: Actor = {
        userId: owner,
        sessionId: `s-${owner}`,
        orgRole: "member",
        teamIds: [],
      };
      const mine: Target = { scope: "personal", ownerId: owner };
      const dek = randomBytes(32);
      const input = await keyInput(dek);
      // The folder's key needs a member.
      await asAuthOwner(
        ctx.db,
        sql`insert into auth.member (id, "organizationId", "userId", role)
          values (${`m-${owner}`}, 'o1', ${owner}, 'member')`,
      );
      await as(owner, (trx) => saveUserKey(trx, pepper, owner, input));
      const standard = (path: string, body: string) =>
        as(owner, (trx) =>
          createNote(trx, actor, mine, { path, title: path, body }, dek),
        );
      const a = await standard("a.md", "the quarter plan");
      const b = await standard("b.md", "groceries");
      await as(owner, (trx) => turnFolderOn(trx, pepper, owner, dek));
      const inside = { path: "f.md", title: "f.md", body: "the standing plan" };
      const f = await as(owner, (trx) =>
        createNote(trx, actor, mine, { ...inside, automation: true }, dek),
      );
      const vault = randomUUID();
      const { ciphertext, nonce } = await sealNote(
        randomBytes(32),
        { ownerId: owner, noteId: vault, revision: 1 },
        { path: "v.md", title: "Vault", tags: [], body: "the secret plan" },
      );
      await as(owner, async (trx) => {
        await sql`
          insert into app.vault_keys (user_id, check_value)
          values (${owner}, ${randomBytes(32)})`.execute(trx);
        await sql`
          insert into app.notes (id, scope, owner_id, tier, head_revision)
          values (${vault}, 'personal', ${owner}, 'vault', 1)`.execute(trx);
        await sql`
          insert into app.note_revisions (note_id, revision, author_id, ciphertext, nonce, size)
          values (${vault}, 1, ${owner}, ${ciphertext}, ${nonce}, ${ciphertext.length})`.execute(
          trx,
        );
      });
      return { owner, actor, mine, dek, input, a, b, f, vault };
    };

    const vaultRows = async (id: string) => ({
      note: (
        await asOwner(ctx.db, sql`select * from app.notes where id = ${id}`)
      ).rows,
      revisions: (
        await asOwner(
          ctx.db,
          sql`select * from app.note_revisions where note_id = ${id} order by revision`,
        )
      ).rows,
    });

    it("the personal list shows the two Standard notes and the folder's, which it marks", async () => {
      const s = await space();
      const list = await as(s.owner, (trx) =>
        listNotes(trx, s.actor, s.mine, s.dek),
      );
      expect(list.map((n) => [n.id, "automation" in n])).toEqual([
        [s.a.id, false],
        [s.b.id, false],
        [s.f.id, true],
      ]);
    });

    it("a personal search that matches the vault note's text finds nothing in it", async () => {
      const s = await space();
      const hits = await as(s.owner, (trx) =>
        searchPersonal(trx, s.actor, s.dek, "plan"),
      );
      expect(hits.map((h) => h.id)).toEqual([s.f.id, s.a.id]);
    });

    it("a personal export holds the three files that are not the vault's", async () => {
      const s = await space();
      const { count } = await as(s.owner, (trx) =>
        exportScope(trx, s.actor, s.mine, s.dek),
      );
      expect(count).toBe(3);
    });

    it("an import of a path the vault note uses makes a new Standard note", async () => {
      const s = await space();
      const before = await vaultRows(s.vault);
      const counts = await as(s.owner, (trx) =>
        saveByPath(
          trx,
          s.actor,
          s.mine,
          [{ path: "v.md", title: "V", body: "imported" }],
          s.dek,
        ),
      );
      expect(counts).toEqual({ created: 1, revised: 0, refused: [] });
      expect(await vaultRows(s.vault)).toEqual(before);
    });

    it("an import of a path a Standard note uses revises it, with a vault note present", async () => {
      const s = await space();
      const counts = await as(s.owner, (trx) =>
        saveByPath(
          trx,
          s.actor,
          s.mine,
          [{ path: "a.md", title: "A", body: "imported" }],
          s.dek,
        ),
      );
      expect(counts).toEqual({ created: 0, revised: 1, refused: [] });
    });

    it("reading the vault note by id is not found", async () => {
      const s = await space();
      for (const call of [
        (trx: Tx): Promise<unknown> => getNote(trx, s.actor, s.vault, s.dek),
        (trx: Tx) =>
          updateNote(
            trx,
            s.actor,
            s.vault,
            { baseRevision: 1, body: "x" },
            s.dek,
          ),
        (trx: Tx) => deleteNote(trx, s.actor, s.vault, s.dek),
        (trx: Tx) => listRevisions(trx, s.actor, s.vault, s.dek),
        (trx: Tx) => getRevision(trx, s.actor, s.vault, 1, s.dek),
        (trx: Tx) => moveNote(trx, s.actor, s.vault, "automation", s.dek),
        (trx: Tx) => moveNote(trx, s.actor, s.vault, "standard", s.dek),
      ]) {
        await expect(as(s.owner, call)).rejects.toBeInstanceOf(NotFoundError);
      }
    });

    it("the person's list, search, read, save, delete, history and export cover the folder, and the vault stays out", async () => {
      const s = await space();
      const before = await vaultRows(s.vault);
      const run = <T>(fn: (trx: Tx) => Promise<T>) => as(s.owner, fn);
      const { id } = s.f;
      const ids = async () =>
        (await run((trx) => listNotes(trx, s.actor, s.mine, s.dek))).map(
          (n) => n.id,
        );
      const found = async (q: string) =>
        (await run((trx) => searchPersonal(trx, s.actor, s.dek, q))).map(
          (h) => h.id,
        );
      const exported = async () =>
        (await run((trx) => exportScope(trx, s.actor, s.mine, s.dek))).count;

      expect(
        await run((trx) => getNote(trx, s.actor, id, s.dek)),
      ).toMatchObject({ body: "the standing plan", automation: true });
      const saved = await run((trx) =>
        updateNote(
          trx,
          s.actor,
          id,
          { baseRevision: 1, body: "a newer aim" },
          s.dek,
        ),
      );
      expect(saved).toMatchObject({ revision: 2, automation: true });
      expect(await found("newer aim")).toEqual([id]);
      expect(
        (await run((trx) => listRevisions(trx, s.actor, id, s.dek))).map(
          (r) => r.revision,
        ),
      ).toEqual([1, 2]);
      expect(
        (await run((trx) => getRevision(trx, s.actor, id, 1, s.dek))).body,
      ).toBe("the standing plan");
      expect(await ids()).toEqual([s.a.id, s.b.id, id]);
      expect(await exported()).toBe(3);

      await run((trx) => deleteNote(trx, s.actor, id, s.dek));
      expect(await ids()).toEqual([s.a.id, s.b.id]);
      expect(await found("newer aim")).toEqual([]);
      expect(await exported()).toBe(2);
      expect(await vaultRows(s.vault)).toEqual(before);
    });

    it("a key rotation succeeds and leaves the vault revision byte for byte", async () => {
      const s = await space();
      const before = await vaultRows(s.vault);
      const newDek = randomBytes(32);
      await as(s.owner, async (trx) =>
        rotateUserKey(trx, pepper, s.owner, {
          ...(await keyInput(newDek)),
          dek: s.dek,
          newDek,
        }),
      );
      expect(await vaultRows(s.vault)).toEqual(before);
      const list = await as(s.owner, (trx) =>
        listNotes(trx, s.actor, s.mine, newDek),
      );
      expect(list.map((n) => n.id)).toEqual([s.a.id, s.b.id, s.f.id]);
    });

    const setTier = (owner: string, id: string, tier: string) =>
      as(owner, async (trx) =>
        (
          await sql<{ tier: string }>`
            update app.notes set tier = ${tier} where id = ${id} returning tier`.execute(
            trx,
          )
        ).rows.map((r) => r.tier),
      );

    it("an update that makes a Standard note a vault note, or a vault note a Standard one, is refused", async () => {
      const s = await space();
      await expect(setTier(s.owner, s.a.id, "vault")).rejects.toThrow(/tier/);
      await expect(setTier(s.owner, s.vault, "standard")).rejects.toThrow(
        /tier/,
      );
      await expect(setTier(s.owner, s.vault, "automation")).rejects.toThrow(
        /tier/,
      );
    });

    it("an update between standard and automation is allowed", async () => {
      const s = await space();
      expect(await setTier(s.owner, s.a.id, "automation")).toEqual([
        "automation",
      ]);
      expect(await setTier(s.owner, s.a.id, "standard")).toEqual(["standard"]);
    });

    it("a purge deletes the vault note too", async () => {
      const s = await space();
      await asAuthOwner(
        ctx.db,
        sql`delete from auth.member where "userId" = ${s.owner}`,
      );
      expect(await as("adm", (trx) => purgePersonalSpace(trx, s.owner))).toBe(
        4,
      );
      expect(await vaultRows(s.vault)).toEqual({ note: [], revisions: [] });
    });
  },
  { authMigrations: seedAuth },
);
