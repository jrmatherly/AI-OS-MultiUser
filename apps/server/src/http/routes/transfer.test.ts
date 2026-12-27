import { setTimeout as delay } from "node:timers/promises";
import {
  createNote,
  lockPersonalSpace,
  readZip,
  turnFolderOn,
  withUser,
} from "@aios/core";
import {
  asOwner,
  sql,
  strToU8,
  withOwnerTx,
  zipSync,
} from "@aios/core/testing";
import { beforeAll, expect, it } from "vitest";
import {
  forEachServerEngine,
  type Kit,
  setupPersonal,
  signIn,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../../testing/kit.js";

const MiB = 1024 * 1024;
const NOT_FOUND = { error: { code: "NOT_FOUND", message: "Not found" } };

const zipOf = (files: Record<string, string>) =>
  zipSync(
    Object.fromEntries(Object.entries(files).map(([p, t]) => [p, strToU8(t)])),
  );

function send(
  kit: Kit,
  user: Pick<TestUser, "headers">,
  body: RequestInit["body"],
  contentType?: string,
) {
  const headers = new Headers({ origin: kit.deps.config.publicUrl });
  headers.set("cookie", user.headers.get("cookie") ?? "");
  if (contentType) headers.set("content-type", contentType);
  return kit.app.request(`${kit.deps.config.publicUrl}/api/import`, {
    method: "POST",
    headers,
    body,
  });
}

function upload(
  kit: Kit,
  user: Pick<TestUser, "headers">,
  scope: Record<string, string>,
  zip: Uint8Array,
) {
  const form = new FormData();
  for (const [k, v] of Object.entries(scope)) form.set(k, v);
  form.set("file", new Blob([zip]), "notes.zip");
  return send(kit, user, form);
}

const codeOf = async (r: Response) =>
  ((await r.json()) as { error: { code: string } }).error.code;

/** `n` files `<dir>/n<i>.md`, in order. */
const numbered = (dir: string, n: number) =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [`${dir}/n${i}.md`, `# N${i}`]),
  );

/** PostgreSQL only. Holds the user's personal lock from an owner transaction until `fn` settles. */
async function whileLocked<T>(
  kit: Kit,
  userId: string,
  fn: () => Promise<T>,
): Promise<T> {
  let held!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((r) => {
    held = r;
  });
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const blocker = withOwnerTx(kit.deps.db, async (trx) => {
    await lockPersonalSpace(trx, userId);
    held();
    await gate;
  });
  await ready;
  try {
    return await fn();
  } finally {
    release();
    await blocker;
  }
}

/** The export's files as text, by path. */
async function filesOf(r: Response): Promise<Record<string, string>> {
  const entries = await readZip(new Blob([await r.arrayBuffer()]).stream());
  return Object.fromEntries(
    entries.map((e) => [e.path, Buffer.from(e.bytes).toString()]),
  );
}

forEachServerEngine("transfer routes", (get) => {
  // Alice is an editor in t1, bob a member in t2, carol a member in t1 with a personal space.
  let carolDek: Buffer;
  const t1 = (kit: Kit) => ({ scope: "team", teamId: kit.teams.t1 });
  const paths = async (kit: Kit, query: string) => {
    const r = await kit.request(kit.users.alice, "GET", `/api/notes?${query}`);
    return ((await r.json()) as { notes: { path: string }[] }).notes.map(
      (n) => n.path,
    );
  };

  beforeAll(async () => {
    const kit = get();
    ({ dek: carolDek } = await setupPersonal(kit, kit.users.carol));
    await unlockAs(kit, kit.users.carol, carolDek);
  });

  it("an import into team t1 creates notes there and nowhere else", async () => {
    const kit = get();
    const r = await upload(
      kit,
      kit.users.alice,
      t1(kit),
      zipOf({ "here/a.md": "# A", "here/img.png": "png" }),
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      created: 1,
      revised: 0,
      rejected: [{ path: "here/img.png", reason: "not-markdown" }],
    });
    expect(await paths(kit, `scope=team&teamId=${kit.teams.t1}`)).toContain(
      "here/a.md",
    );
    expect(await paths(kit, "scope=org")).not.toContain("here/a.md");
  });

  it("importing an existing path adds a revision", async () => {
    const kit = get();
    const zip = zipOf({ "twice.md": "# Twice" });
    expect((await upload(kit, kit.users.alice, t1(kit), zip)).status).toBe(200);
    const r = await upload(kit, kit.users.alice, t1(kit), zip);
    expect(await r.json()).toEqual({ created: 0, revised: 1, rejected: [] });
  });

  it("a member importing into the org scope is 403", async () => {
    const kit = get();
    const r = await upload(
      kit,
      kit.users.bob,
      { scope: "org" },
      zipOf({ "x.md": "x" }),
    );
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
      "FORBIDDEN",
    );
  });

  it("bob importing into team t1 is 404", async () => {
    const kit = get();
    const r = await upload(kit, kit.users.bob, t1(kit), zipOf({ "x.md": "x" }));
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual(NOT_FOUND);
  });

  it("bob exporting team t1 is 404", async () => {
    const kit = get();
    const r = await kit.request(kit.users.bob, "POST", "/api/export", t1(kit));
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual(NOT_FOUND);
  });

  it("an export round-trips through an import", async () => {
    const kit = get();
    const files = { "trip/one.md": "# One\n\nbody", "trip/two.md": "plain" };
    await upload(kit, kit.users.alice, t1(kit), zipOf(files));
    const out = await kit.request(
      kit.users.alice,
      "POST",
      "/api/export",
      t1(kit),
    );
    expect(out.status).toBe(200);
    const exported = await filesOf(out);
    expect(exported).toMatchObject(files);
    const zip = zipOf(exported);
    const back = await upload(kit, kit.users.alice, { scope: "org" }, zip);
    expect(back.status).toBe(200);
    const again = await kit.request(kit.users.alice, "POST", "/api/export", {
      scope: "org",
    });
    expect(await filesOf(again)).toMatchObject(files);
  });

  it("a personal export without the key in the body is 401, even when unlocked", async () => {
    const kit = get();
    for (const body of [
      { scope: "personal" },
      { scope: "personal", dek: Buffer.alloc(32).toString("base64") },
    ]) {
      const r = await kit.request(kit.users.carol, "POST", "/api/export", body);
      expect(r.status).toBe(401);
      expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
        "WRONG_KEY",
      );
    }
  });

  it("a personal export with the key returns the decrypted Markdown, is audited, and carries no-store", async () => {
    const kit = get();
    const created = await kit.request(kit.users.carol, "POST", "/api/notes", {
      scope: "personal",
      path: "private/diary.md",
      title: "diary",
      body: "dear diary",
    });
    expect(created.status).toBe(201);
    const r = await kit.request(kit.users.carol, "POST", "/api/export", {
      scope: "personal",
      dek: carolDek.toString("base64"),
    });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-type")).toBe("application/zip");
    const files = await filesOf(r);
    expect(files["private/diary.md"]).toBe("dear diary");
    expect((await storedAuditRows(kit, "export")).at(-1)).toEqual({
      actorId: kit.users.carol.id,
      subjectId: kit.users.carol.id,
      data: { scope: "personal", count: Object.keys(files).length },
    });
  });

  it("a personal import uses the session's key, and a locked session is 423", async () => {
    const kit = get();
    const zip = zipOf({ "imported/p.md": "# P" });
    const r = await upload(kit, kit.users.carol, { scope: "personal" }, zip);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ created: 1, revised: 0, rejected: [] });
    // A second session of carol's starts locked.
    const other = await signIn(
      kit,
      kit.users.carol.email,
      kit.users.carol.password,
    );
    const locked = await upload(
      kit,
      { headers: other },
      { scope: "personal" },
      zip,
    );
    expect(locked.status).toBe(423);
  });

  it("a file at a folder note's path is refused, counted and named to the person alone", async () => {
    const kit = get();
    const { carol } = kit.users;
    const pepper = kit.deps.config.personalKeyPepper;
    const inside = await withUser(kit.deps.db, carol.id, async (trx) => {
      await turnFolderOn(trx, pepper, carol.id, carolDek);
      return createNote(
        trx,
        carol.actor,
        { scope: "personal", ownerId: carol.id },
        { path: "z/in.md", title: "In", body: "kept", automation: true },
        carolDek,
      );
    });
    // Refused in the last of two batches, and in the first.
    for (const files of [
      { ...numbered("fill", 50), "z/in.md": "# New" },
      { "z/in.md": "# New", ...numbered("fill", 50) },
    ]) {
      const r = await upload(
        kit,
        carol,
        { scope: "personal" },
        zipOf({ "img.png": "png", ...files }),
      );
      const counts = (await r.json()) as { created: number; revised: number };
      expect(counts).toMatchObject({
        rejected: [
          { path: "img.png", reason: "not-markdown" },
          { path: "z/in.md", reason: "automation" },
        ],
      });
      expect(counts.created + counts.revised).toBe(50);
      expect((await storedAuditRows(kit, "import")).at(-1)?.data).toEqual({
        scope: "personal",
        created: counts.created,
        revised: counts.revised,
        rejected: 2,
      });
    }
    const note = await kit.request(carol, "GET", `/api/notes/${inside.id}`);
    expect(await note.json()).toEqual(inside);
    expect(kit.log.text()).not.toContain("z/in.md");
  }, 30_000);

  it("an import is audited with its counts and no path or title", async () => {
    const kit = get();
    await upload(
      kit,
      kit.users.alice,
      t1(kit),
      zipOf({ "audit-only/secret-name.md": "# Secret Heading", "x.txt": "" }),
    );
    expect((await storedAuditRows(kit, "import")).at(-1)).toEqual({
      actorId: kit.users.alice.id,
      subjectId: kit.users.alice.id,
      data: {
        scope: "team",
        teamId: kit.teams.t1,
        created: 1,
        revised: 0,
        rejected: 1,
      },
    });
    expect(kit.log.text()).not.toMatch(/secret-name|Secret Heading/);
  });

  it("an import of more than one batch saves every file and audits once", async () => {
    const kit = get();
    const before = (await storedAuditRows(kit, "import")).length;
    const files = Object.fromEntries(
      Array.from({ length: 120 }, (_, i) => [`many/n${i}.md`, `# N${i}`]),
    );
    const r = await upload(kit, kit.users.alice, t1(kit), zipOf(files));
    expect(await r.json()).toEqual({ created: 120, revised: 0, rejected: [] });
    const rows = await storedAuditRows(kit, "import");
    expect(rows.length).toBe(before + 1);
    expect(rows.at(-1)?.data).toMatchObject({ created: 120 });
  }, 30_000);

  it("two imports racing on one path end in revisions or a conflict, never a 500", async () => {
    const kit = get();
    const results = await Promise.all(
      ["one", "two"].map((text) =>
        upload(kit, kit.users.alice, t1(kit), zipOf({ "race.md": text })),
      ),
    );
    for (const r of results) {
      expect([200, 409]).toContain(r.status);
      if (r.status === 409) {
        expect(
          ((await r.json()) as { error: { code: string } }).error.code,
        ).toBe("IMPORT_CONFLICT");
      }
    }
    expect(await paths(kit, `scope=team&teamId=${kit.teams.t1}`)).toContain(
      "race.md",
    );
  });

  it("a file that is not a zip is 400", async () => {
    const kit = get();
    const r = await upload(kit, kit.users.alice, t1(kit), strToU8("not a zip"));
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
      "INVALID_ARCHIVE",
    );
  });

  it("an upload over 50 MiB is 413", async () => {
    const kit = get();
    const r = await send(
      kit,
      kit.users.alice,
      new Uint8Array(50 * MiB + 1),
      "multipart/form-data; boundary=x",
    );
    expect(r.status).toBe(413);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
      "IMPORT_TOO_LARGE",
    );
  });

  it("a 9 MiB import is read, and a 9 MiB body elsewhere is still 413", async () => {
    const kit = get();
    const big = zipSync({ "big.png": [new Uint8Array(9 * MiB), { level: 0 }] });
    expect(big.length).toBeGreaterThan(9 * MiB);
    const r = await upload(kit, kit.users.alice, t1(kit), big);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      created: 0,
      revised: 0,
      rejected: [{ path: "big.png", reason: "not-markdown" }],
    });
    const note = await kit.request(kit.users.alice, "POST", "/api/notes", {
      ...t1(kit),
      path: "huge.md",
      title: "huge",
      body: "x".repeat(9 * MiB),
    });
    expect(note.status).toBe(413);
    expect(
      ((await note.json()) as { error: { code: string } }).error.code,
    ).toBe("PAYLOAD_TOO_LARGE");
  });

  it("bob importing a zip with no Markdown into t1 is 404", async () => {
    const kit = get();
    const before = (await storedAuditRows(kit, "import")).length;
    const r = await upload(
      kit,
      kit.users.bob,
      t1(kit),
      zipOf({ "x.png": "png" }),
    );
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual(NOT_FOUND);
    expect((await storedAuditRows(kit, "import")).length).toBe(before);
  });

  it("an import the caller may not make is refused before the archive is read", async () => {
    const kit = get();
    const notZip = strToU8("not a zip");
    const bobT1 = await upload(kit, kit.users.bob, t1(kit), notZip);
    expect([bobT1.status, await codeOf(bobT1)]).toEqual([404, "NOT_FOUND"]);
    const bobOrg = await upload(kit, kit.users.bob, { scope: "org" }, notZip);
    expect([bobOrg.status, await codeOf(bobOrg)]).toEqual([403, "FORBIDDEN"]);
    const other = await signIn(
      kit,
      kit.users.carol.email,
      kit.users.carol.password,
    );
    const locked = await upload(
      kit,
      { headers: other },
      { scope: "personal" },
      notZip,
    );
    expect([locked.status, await codeOf(locked)]).toEqual([
      423,
      "PERSONAL_LOCKED",
    ]);
    const never = await upload(
      kit,
      kit.users.alice,
      { scope: "personal" },
      notZip,
    );
    expect([never.status, await codeOf(never)]).toEqual([
      409,
      "PERSONAL_NOT_CONFIGURED",
    ]);
  });

  it("an import that fails in a later batch answers what it committed, and audits it", async () => {
    const kit = get();
    await asOwner(
      kit.deps.db,
      sql`create function app.zz_fail() returns trigger language plpgsql
        as $$ begin raise exception 'injected part/n120.md'; end $$`,
    );
    try {
      await asOwner(
        kit.deps.db,
        sql`create trigger zz_fail before insert on app.notes for each row
          when (new.path = 'part/n120.md') execute function app.zz_fail()`,
      );
      const r = await upload(
        kit,
        kit.users.alice,
        t1(kit),
        zipOf(numbered("part", 250)),
      );
      expect(r.status).toBe(500);
      expect(await r.json()).toMatchObject({
        error: { code: "INTERNAL" },
        committed: 100,
      });
      const saved = (
        await paths(kit, `scope=team&teamId=${kit.teams.t1}`)
      ).filter((p) => p.startsWith("part/"));
      expect(saved).toHaveLength(100);
      expect((await storedAuditRows(kit, "import")).at(-1)).toEqual({
        actorId: kit.users.alice.id,
        subjectId: kit.users.alice.id,
        data: {
          scope: "team",
          teamId: kit.teams.t1,
          created: 100,
          revised: 0,
          rejected: 0,
        },
      });
      expect(kit.log.text()).not.toMatch(/part\/n|injected/);
    } finally {
      await asOwner(kit.deps.db, sql`drop function app.zz_fail() cascade`);
    }
  }, 30_000);

  it("a personal import that waits on the lock after a batch answers PERSONAL_BUSY with what it committed", async () => {
    const kit = get();
    // PostgreSQL only: on PGlite an open transaction holds the whole
    // instance, so no request waits inside the database.
    if (kit.deps.config.engine !== "postgres") return;
    const carol = kit.users.carol;
    const saved = async () =>
      (
        await asOwner(
          kit.deps.db,
          sql<{ n: number }>`
            select count(*)::int as n from app.notes
            where scope = 'personal' and owner_id = ${carol.id} and deleted_at is null`,
        )
      ).rows[0]?.n ?? 0;
    const start = await saved();
    const total = 1000;
    const importing = upload(
      kit,
      carol,
      { scope: "personal" },
      zipOf(numbered("busy", total)),
    );
    // Once the first batch has committed, the lock is held until the import answers.
    for (let i = 0; (await saved()) === start; i++) {
      if (i > 5_000) throw new Error("test: no batch ever committed");
      await delay(2);
    }
    const r = await whileLocked(kit, carol.id, async () => importing);
    const body = (await r.json()) as {
      error: { code: string };
      committed: number;
    };
    expect([r.status, body.error.code]).toEqual([409, "PERSONAL_BUSY"]);
    expect(body.committed).toBeGreaterThan(0);
    expect(body.committed).toBeLessThan(total);
    expect(body.committed % 50).toBe(0);
    expect(await saved()).toBe(start + body.committed);
    expect((await storedAuditRows(kit, "import")).at(-1)).toEqual({
      actorId: carol.id,
      subjectId: carol.id,
      data: {
        scope: "personal",
        created: body.committed,
        revised: 0,
        rejected: 0,
      },
    });
  }, 30_000);
});
