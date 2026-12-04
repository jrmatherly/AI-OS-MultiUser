import { randomBytes, randomUUID } from "node:crypto";
import {
  createVault,
  insertVaultNote,
  MAX_VAULT_CIPHERTEXT,
  MAX_VAULT_NOTES,
  withUser,
} from "@aios/core";
import { asOwner, sql } from "@aios/core/testing";
import { expect, it } from "vitest";
import {
  forEachServerEngine,
  type Kit,
  newMember,
  setupPersonal,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../../testing/kit.js";

type Signed = Pick<TestUser, "headers">;

const b64 = (b: Buffer) => b.toString("base64");
const sealed = (size = 40) => ({
  nonce: b64(randomBytes(12)),
  ciphertext: b64(randomBytes(size)),
});
const CONFIRM = { confirm: "delete my vault" };

const codeOf = async (r: Response) =>
  ((await r.json()) as { error?: { code: string } }).error?.code;

const makeVault = async (kit: Kit, m: Signed) => {
  const r = await kit.request(m, "POST", "/api/vault", {
    checkValue: b64(randomBytes(32)),
  });
  expect(r.status).toBe(201);
};

const addNote = async (kit: Kit, m: Signed, size = 40) => {
  const id = randomUUID();
  const r = await kit.request(m, "POST", "/api/vault/notes", {
    id,
    ...sealed(size),
  });
  expect(r.status).toBe(201);
  return id;
};

/** A new member with a vault. */
const withVault = async (kit: Kit) => {
  const m = await newMember(kit, "member");
  await makeVault(kit, m);
  return m;
};

/** The four routes that take a note id. */
const byId = (id: string): [string, string, unknown?][] => [
  ["PUT", `/api/vault/notes/${id}`, { baseRevision: 1, ...sealed() }],
  ["DELETE", `/api/vault/notes/${id}`],
  ["GET", `/api/vault/notes/${id}/revisions`],
  ["GET", `/api/vault/notes/${id}/revisions/1`],
];

/** Every vault route. */
const everyRoute = (id: string): [string, string, unknown?][] => [
  ["GET", "/api/vault"],
  ["POST", "/api/vault", { checkValue: b64(randomBytes(32)) }],
  ["DELETE", "/api/vault", CONFIRM],
  ["GET", "/api/vault/notes"],
  ["GET", "/api/vault/deleted"],
  ["POST", "/api/vault/notes", { id: randomUUID(), ...sealed() }],
  ...byId(id),
];

const mailText = (server: string, time: string, held: string) =>
  `Your vault was deleted from ${server} at ${time}. ${held} Deleted vault notes, recently deleted ones included, cannot be brought back. If you did not do this, someone is using your account. Tell an owner now.`;

forEachServerEngine(
  "vault routes",
  (get) => {
    const mailTo = (kit: Kit, m: TestUser) =>
      kit.mail.sent.filter((s) => s.to === m.email);

    it("deleting the vault mails the person once, and a mailer that throws does not fail the delete", async () => {
      const kit = get();
      const m = await withVault(kit);
      await addNote(kit, m);
      await addNote(kit, m);
      const r = await kit.request(m, "DELETE", "/api/vault", CONFIRM);
      expect(r.status).toBe(204);
      expect(mailTo(kit, m)).toEqual([
        {
          to: m.email,
          subject: "Your vault was deleted",
          text: mailText(
            "localhost:8787",
            new Date(kit.deps.now()).toUTCString(),
            "It held 2 notes.",
          ),
        },
      ]);

      const n = await withVault(kit);
      kit.mail.failNext();
      expect(
        (await kit.request(n, "DELETE", "/api/vault", CONFIRM)).status,
      ).toBe(204);
      expect(mailTo(kit, n)).toEqual([]);
      const state = await kit.request(n, "GET", "/api/vault");
      expect(await state.json()).toEqual({
        enabled: true,
        checkValue: null,
        notes: 0,
      });
      expect(kit.log.text()).not.toContain(n.email);
    });

    it("the mail says 1 note for one live note and no notes for none", async () => {
      const kit = get();
      const one = await withVault(kit);
      await addNote(kit, one);
      const none = await withVault(kit);
      for (const m of [one, none]) {
        expect(
          (await kit.request(m, "DELETE", "/api/vault", CONFIRM)).status,
        ).toBe(204);
      }
      const time = new Date(kit.deps.now()).toUTCString();
      expect(mailTo(kit, one).map((s) => s.text)).toEqual([
        mailText("localhost:8787", time, "It held 1 note."),
      ]);
      expect(mailTo(kit, none).map((s) => s.text)).toEqual([
        mailText("localhost:8787", time, "It held no notes."),
      ]);
    });

    it("a listing answers each head in base64, with next and now", async () => {
      const kit = get();
      const m = await withVault(kit);
      const id = randomUUID();
      const note = sealed();
      const made = await kit.request(m, "POST", "/api/vault/notes", {
        id,
        ...note,
      });
      expect(made.status).toBe(201);
      const { updatedAt } = (await made.json()) as { updatedAt: string };
      const r = await kit.request(m, "GET", "/api/vault/notes");
      const body = (await r.json()) as { now: string };
      expect(body).toEqual({
        notes: [{ id, revision: 1, ...note, updatedAt, deleted: false }],
        next: null,
        now: expect.any(String),
      });
      const since = await kit.request(
        m,
        "GET",
        `/api/vault/notes?since=${encodeURIComponent(body.now)}`,
      );
      expect(await since.json()).toMatchObject({ notes: [], next: null });
      const bad = await kit.request(m, "GET", "/api/vault/notes?after=x");
      expect([bad.status, await codeOf(bad)]).toEqual([400, "INVALID_INPUT"]);
    });

    it("a save on a stale base is refused with the current revision's number and no ciphertext", async () => {
      const kit = get();
      const m = await withVault(kit);
      const id = await addNote(kit, m);
      const put = () =>
        kit.request(m, "PUT", `/api/vault/notes/${id}`, {
          baseRevision: 1,
          ...sealed(),
        });
      const first = await put();
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({
        revision: 2,
        updatedAt: expect.any(String),
      });
      const stale = await put();
      expect(stale.status).toBe(409);
      expect(await stale.json()).toEqual({
        error: {
          code: "STALE_REVISION",
          message: "The note has a newer revision",
        },
        current: { revision: 2 },
      });
    });

    it("each refusal of a write answers its code", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const missing = await kit.request(m, "POST", "/api/vault/notes", {
        id: randomUUID(),
        ...sealed(),
      });
      expect([missing.status, await codeOf(missing)]).toEqual([
        409,
        "VAULT_MISSING",
      ]);
      await makeVault(kit, m);
      const again = await kit.request(m, "POST", "/api/vault", {
        checkValue: b64(randomBytes(32)),
      });
      expect([again.status, await codeOf(again)]).toEqual([
        409,
        "VAULT_EXISTS",
      ]);
      const id = await addNote(kit, m);
      const taken = await kit.request(m, "POST", "/api/vault/notes", {
        id,
        ...sealed(),
      });
      expect([taken.status, await codeOf(taken)]).toEqual([409, "NOTE_EXISTS"]);
      await asOwner(
        kit.deps.db,
        sql`
          insert into app.notes (id, scope, owner_id, tier, head_revision)
          select gen_random_uuid(), 'personal', ${m.id}, 'vault', 1
          from generate_series(1, ${MAX_VAULT_NOTES - 1})`,
      );
      await asOwner(
        kit.deps.db,
        sql`
          insert into app.note_revisions (note_id, revision, author_id, ciphertext, nonce, size)
          select n.id, 1, ${m.id}, ${randomBytes(40)}, ${randomBytes(12)}, 40
          from app.notes n where n.owner_id = ${m.id}
            and not exists (select 1 from app.note_revisions r where r.note_id = n.id)`,
      );
      const full = await kit.request(m, "POST", "/api/vault/notes", {
        id: randomUUID(),
        ...sealed(),
      });
      expect([full.status, await codeOf(full)]).toEqual([409, "VAULT_FULL"]);
    });

    it("deleting the vault removes the notes and the row, writes one audit row, and a new vault can be made", async () => {
      const kit = get();
      const m = await withVault(kit);
      await addNote(kit, m);
      await addNote(kit, m);
      expect(
        (await kit.request(m, "DELETE", "/api/vault", CONFIRM)).status,
      ).toBe(204);
      const rows = async (q: ReturnType<typeof sql>) =>
        (await asOwner(kit.deps.db, q)).rows;
      expect(
        await rows(sql`select 1 from app.notes where owner_id = ${m.id}`),
      ).toEqual([]);
      expect(
        await rows(sql`select 1 from app.vault_keys where user_id = ${m.id}`),
      ).toEqual([]);
      expect(
        (await storedAuditRows(kit, "vault.deleted")).filter(
          (r) => r.subjectId === m.id,
        ),
      ).toEqual([{ actorId: m.id, subjectId: m.id, data: { count: 2 } }]);
      await makeVault(kit, m);
    });

    it("deleting the vault without the words is refused", async () => {
      const kit = get();
      const m = await withVault(kit);
      for (const body of [undefined, {}, { confirm: "delete my Vault" }]) {
        const r = await kit.request(m, "DELETE", "/api/vault", body);
        expect([r.status, await codeOf(r)]).toEqual([400, "INVALID_INPUT"]);
      }
      const state = (await (
        await kit.request(m, "GET", "/api/vault")
      ).json()) as { checkValue: string | null };
      expect(state.checkValue).not.toBeNull();
    });

    it("the count leaves out a deleted note", async () => {
      const kit = get();
      const m = await withVault(kit);
      const gone = await addNote(kit, m);
      await addNote(kit, m);
      expect(
        (await kit.request(m, "DELETE", `/api/vault/notes/${gone}`)).status,
      ).toBe(204);
      const state = await kit.request(m, "GET", "/api/vault");
      expect(await state.json()).toMatchObject({ notes: 1 });
      const deleted = await kit.request(m, "GET", "/api/vault/deleted");
      expect(
        ((await deleted.json()) as { notes: { id: string }[] }).notes.map(
          (n) => n.id,
        ),
      ).toEqual([gone]);
      expect(
        (await kit.request(m, "DELETE", "/api/vault", CONFIRM)).status,
      ).toBe(204);
      expect(
        (await storedAuditRows(kit, "vault.deleted")).find(
          (r) => r.subjectId === m.id,
        )?.data,
      ).toEqual({ count: 1 });
      expect(mailTo(kit, m).map((s) => s.text)).toEqual([
        expect.stringContaining("It held 1 note."),
      ]);
    });

    it("another person's vault id is not found on every route", async () => {
      const kit = get();
      const owner = await withVault(kit);
      const id = await addNote(kit, owner);
      const other = await withVault(kit);
      for (const [method, path, body] of byId(id)) {
        const r = await kit.request(other, method, path, body);
        expect([path, method, r.status, await codeOf(r)]).toEqual([
          path,
          method,
          404,
          "NOT_FOUND",
        ]);
      }
    });

    it("the same person's Standard note id is not found on the vault routes", async () => {
      const kit = get();
      const m = await withVault(kit);
      const { dek } = await setupPersonal(kit, m);
      await unlockAs(kit, m, dek);
      const made = await kit.request(m, "POST", "/api/notes", {
        scope: "personal",
        path: "s.md",
        title: "S",
        body: "standard",
      });
      expect(made.status).toBe(201);
      const { id } = (await made.json()) as { id: string };
      for (const [method, path, body] of byId(id)) {
        const r = await kit.request(m, method, path, body);
        expect([path, method, r.status, await codeOf(r)]).toEqual([
          path,
          method,
          404,
          "NOT_FOUND",
        ]);
      }
    });

    it("a removed member, and a person whose session was revoked, are refused on every vault route", async () => {
      const kit = get();
      const removed = await withVault(kit);
      const removedNote = await addNote(kit, removed);
      const gone = await kit.request(
        kit.users.admin,
        "DELETE",
        `/api/admin/members/${removed.id}`,
      );
      expect(gone.status).toBe(204);
      const revoked = await withVault(kit);
      const revokedNote = await addNote(kit, revoked);
      await kit.auth.api.revokeUserSessions({
        body: { userId: revoked.id },
        headers: kit.users.admin.headers,
      });
      for (const [m, id] of [
        [removed, removedNote],
        [revoked, revokedNote],
      ] as const) {
        for (const [method, path, body] of everyRoute(id)) {
          const r = await kit.request(m, method, path, body);
          expect([path, method, r.status]).toEqual([path, method, 401]);
        }
      }
    });

    it("a nonce of 11 bytes, a ciphertext of 16 bytes and one a byte over the limit are refused", async () => {
      const kit = get();
      const m = await withVault(kit);
      const id = await addNote(kit, m);
      for (const s of [
        { nonce: b64(randomBytes(11)), ciphertext: b64(randomBytes(40)) },
        { nonce: b64(randomBytes(12)), ciphertext: b64(randomBytes(16)) },
        {
          nonce: b64(randomBytes(12)),
          ciphertext: b64(randomBytes(MAX_VAULT_CIPHERTEXT + 1)),
        },
      ]) {
        const post = await kit.request(m, "POST", "/api/vault/notes", {
          id: randomUUID(),
          ...s,
        });
        expect([post.status, await codeOf(post)]).toEqual([
          400,
          "INVALID_INPUT",
        ]);
        const put = await kit.request(m, "PUT", `/api/vault/notes/${id}`, {
          baseRevision: 1,
          ...s,
        });
        expect([put.status, await codeOf(put)]).toEqual([400, "INVALID_INPUT"]);
      }
      const edge = await kit.request(m, "POST", "/api/vault/notes", {
        id: randomUUID(),
        nonce: b64(randomBytes(12)),
        ciphertext: b64(randomBytes(MAX_VAULT_CIPHERTEXT)),
      });
      expect(edge.status).toBe(201);
    });

    it("making a vault writes one audit row and no key material", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const checkValue = b64(randomBytes(32));
      const r = await kit.request(m, "POST", "/api/vault", { checkValue });
      expect(r.status).toBe(201);
      expect(
        (await storedAuditRows(kit, "vault.created")).filter(
          (row) => row.subjectId === m.id,
        ),
      ).toEqual([{ actorId: m.id, subjectId: m.id, data: {} }]);
      expect(kit.log.text()).not.toContain(checkValue);
    });

    it("a vault answer is not cached", async () => {
      const kit = get();
      const m = await withVault(kit);
      for (const [path, status] of [
        ["/api/vault", 200],
        [`/api/vault/notes/${randomUUID()}/revisions`, 404],
      ] as const) {
        const r = await kit.request(m, "GET", path);
        expect([r.status, r.headers.get("cache-control")]).toEqual([
          status,
          "no-store",
        ]);
      }
    });
  },
  { withMail: true },
);

forEachServerEngine("vault routes without mail", (get) => {
  it("with no mailer the delete succeeds", async () => {
    const kit = get();
    const m = await withVault(kit);
    await addNote(kit, m);
    expect((await kit.request(m, "DELETE", "/api/vault", CONFIRM)).status).toBe(
      204,
    );
    expect(kit.mail.sent).toEqual([]);
  });
});

forEachServerEngine(
  "vault routes with the vault off",
  (get) => {
    it("with the vault off, a person reads and deletes and cannot write", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const checkValue = randomBytes(32);
      const id = randomUUID();
      await withUser(kit.deps.db, m.id, async (trx) => {
        await createVault(trx, m.id, checkValue);
        await insertVaultNote(trx, m.id, {
          id,
          nonce: randomBytes(12),
          ciphertext: randomBytes(40),
        });
      });
      const state = await kit.request(m, "GET", "/api/vault");
      expect(await state.json()).toEqual({
        enabled: false,
        checkValue: b64(checkValue),
        notes: 1,
      });
      for (const path of [
        "/api/vault/notes",
        "/api/vault/deleted",
        `/api/vault/notes/${id}/revisions`,
        `/api/vault/notes/${id}/revisions/1`,
      ]) {
        expect([path, (await kit.request(m, "GET", path)).status]).toEqual([
          path,
          200,
        ]);
      }
      for (const [method, path, body] of [
        ["POST", "/api/vault", { checkValue: b64(randomBytes(32)) }],
        ["POST", "/api/vault/notes", { id: randomUUID(), ...sealed() }],
        ["PUT", `/api/vault/notes/${id}`, { baseRevision: 1, ...sealed() }],
      ] as const) {
        const r = await kit.request(m, method, path, body);
        expect([path, r.status, await r.json()]).toEqual([
          path,
          403,
          {
            error: {
              code: "VAULT_OFF",
              message: "The vault is turned off on this server.",
            },
          },
        ]);
      }
      expect(
        (await kit.request(m, "DELETE", `/api/vault/notes/${id}`)).status,
      ).toBe(204);
      expect(
        (await kit.request(m, "DELETE", "/api/vault", CONFIRM)).status,
      ).toBe(204);
    });
  },
  { config: { vault: false } },
);

forEachServerEngine(
  "vault routes behind a proxy",
  (get) => {
    it("no vault route answers over plain HTTP on a public address", async () => {
      const kit = get();
      const m = await withVault(kit);
      const id = await addNote(kit, m);
      for (const [method, path, body] of everyRoute(id)) {
        const r = await kit.app.request(`${kit.deps.config.publicUrl}${path}`, {
          method,
          headers: {
            cookie: m.headers.get("cookie") ?? "",
            origin: kit.deps.config.publicUrl,
            "content-type": "application/json",
            "x-forwarded-proto": "http",
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        });
        expect([path, method, r.status, await codeOf(r)]).toEqual([
          path,
          method,
          400,
          "INSECURE_ORIGIN",
        ]);
      }
    });
  },
  { config: { publicUrl: "https://notes.example.com" } },
);
