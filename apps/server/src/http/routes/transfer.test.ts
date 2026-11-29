import { readZip } from "@aios/core";
import { strToU8, zipSync } from "@aios/core/testing";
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
});
