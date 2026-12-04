import { randomBytes, randomUUID } from "node:crypto";
import { sealNote } from "@aios/core/device";
import { unzipSync } from "fflate";
import { expect, test } from "vitest";
import { memoryRemote } from "./memory-remote.js";
import { RemoteError } from "./remote.js";
import {
  openStore,
  PathTakenInVaultError,
  StaleInVaultError,
  VaultTooLargeError,
} from "./store.js";

const MiB = 1_048_576;
const noteAt = (path: string, body = "body", title = path) => ({
  path,
  title,
  tags: ["t"],
  body,
});

async function vault() {
  const { remote, server } = memoryRemote();
  server.checkValue = randomBytes(32);
  const key = randomBytes(32);
  return {
    remote,
    server,
    key,
    open: () => openStore(remote, key, "u1"),
    /** Saves straight to the server, as another client with the session could. */
    plant: async (body: string, k = key, path = "p.md") => {
      const id = randomUUID();
      const s = await sealNote(
        k,
        { ownerId: "u1", noteId: id, revision: 1 },
        noteAt(path, body),
      );
      await remote.insert({ id, ...s });
      return id;
    },
  };
}

test("a saved note comes back from a fresh store: path, title, tags and body", async () => {
  const v = await vault();
  const saved = await (await v.open()).save({
    path: "dir/one.md",
    title: "One",
    tags: ["a", "b"],
    body: "text",
  });
  expect((await v.open()).read(saved.id)).toMatchObject({
    path: "dir/one.md",
    title: "One",
    tags: ["a", "b"],
    body: "text",
    revision: 1,
    head: 1,
    behind: false,
  });
});

test("a second note at a path already used is refused before anything is sent", async () => {
  const v = await vault();
  const store = await v.open();
  await store.save(noteAt("a.md"));
  const sent = v.server.calls.length;
  await expect(store.save(noteAt("a.md"))).rejects.toBeInstanceOf(
    PathTakenInVaultError,
  );
  expect(v.server.calls.length).toBe(sent);
});

test("a save on a stale revision keeps the newer note and reports it", async () => {
  const v = await vault();
  const [a, b] = [await v.open(), await v.open()];
  const first = await a.save(noteAt("n.md", "first"));
  await b.refresh();
  await a.save({ ...noteAt("n.md", "from a"), id: first.id, baseRevision: 1 });
  const e = await b
    .save({ ...noteAt("n.md", "from b"), id: first.id, baseRevision: 1 })
    .catch((e: unknown) => e);
  expect(e).toBeInstanceOf(StaleInVaultError);
  expect((e as StaleInVaultError).current).toMatchObject({
    body: "from a",
    revision: 2,
  });
  expect((await v.open()).read(first.id)?.body).toBe("from a");
});

test("a note another device deleted leaves the list at refresh", async () => {
  const v = await vault();
  const [a, b] = [await v.open(), await v.open()];
  const n = await a.save(noteAt("gone.md"));
  await b.refresh();
  expect(b.list().map((x) => x.id)).toEqual([n.id]);
  await a.remove(n.id);
  await b.refresh();
  expect(b.list()).toEqual([]);
});

test("a refresh the server answers badly falls back to a full listing once", async () => {
  const v = await vault();
  const store = await v.open();
  await v.plant("planted");
  v.server.fail("heads", new RemoteError("BAD_ANSWER"));
  await store.refresh();
  expect(store.list().length).toBe(1);
  const heads = v.server.calls.filter((c) => c.name === "heads");
  expect(heads.map((c) => c.args[0] === undefined)).toEqual([
    true,
    false,
    true,
  ]);
  v.server.fail("heads", new RemoteError("BAD_ANSWER"));
  v.server.fail("heads", new RemoteError("BAD_ANSWER"));
  await expect(store.refresh()).rejects.toMatchObject({ code: "BAD_ANSWER" });
  expect(v.server.calls.filter((c) => c.name === "heads").length).toBe(5);
});

test("a deleted note is listed as recently deleted with its title, and restoring it makes a new note with the same text", async () => {
  const v = await vault();
  const store = await v.open();
  const n = await store.save({
    path: "r.md",
    title: "Kept",
    tags: ["x"],
    body: "words",
  });
  await store.remove(n.id);
  expect(store.list()).toEqual([]);
  expect(await store.deleted()).toEqual([
    expect.objectContaining({ id: n.id, path: "r.md", title: "Kept" }),
  ]);
  const back = await store.restore(n.id);
  expect(back.id).not.toBe(n.id);
  expect(back).toMatchObject({
    path: "r.md",
    title: "Kept",
    tags: ["x"],
    body: "words",
  });
  expect(store.list().map((x) => x.id)).toEqual([back.id]);
});

test("restoring a note whose path is taken again adds (restored) to the path", async () => {
  const v = await vault();
  const store = await v.open();
  const n = await store.save(noteAt("dir/a.md"));
  await store.remove(n.id);
  await store.save(noteAt("dir/a.md"));
  expect((await store.restore(n.id)).path).toBe("dir/a (restored).md");
});

test("a deleted note that opens under no key is not listed as recently deleted", async () => {
  const v = await vault();
  const store = await v.open();
  await store.remove(await v.plant("other key", randomBytes(32)));
  expect(await store.deleted()).toEqual([]);
});

test("restoring a note that left the deleted listing is refused as not found", async () => {
  const v = await vault();
  const store = await v.open();
  const n = await store.save(noteAt("old.md"));
  await store.remove(n.id);
  v.server.clock += 31 * 86_400_000;
  await expect(store.restore(n.id)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

test("restore is refused when the vault is off, and a second restore of one note makes a path ending (restored 2)", async () => {
  const v = await vault();
  const store = await v.open();
  const n = await store.save(noteAt("a.md"));
  await store.remove(n.id);
  await store.save(noteAt("a.md"));
  await store.restore(n.id);
  expect((await store.restore(n.id)).path).toBe("a (restored 2).md");
  v.server.enabled = false;
  await expect(store.restore(n.id)).rejects.toMatchObject({
    code: "VAULT_OFF",
  });
});

test("a refresh picks up a save whose time is before the last read's", async () => {
  const v = await vault();
  const store = await v.open();
  const read = v.server.clock;
  const id = await v.plant("late commit");
  const row = v.server.notes.get(id);
  if (row) row.updatedAt = read - 30_000;
  await store.refresh();
  expect(store.read(id)?.body).toBe("late commit");
});

test("a note whose newest revision opens under no key shows its last good revision, marked behind, and saving it succeeds", async () => {
  const v = await vault();
  const n = await (await v.open()).save(noteAt("b.md", "good"));
  await v.remote.append(n.id, {
    baseRevision: 1,
    nonce: randomBytes(12),
    ciphertext: randomBytes(40),
  });
  const store = await v.open();
  const shown = store.read(n.id);
  expect(shown).toMatchObject({
    body: "good",
    revision: 1,
    head: 2,
    behind: true,
  });
  expect(store.list()[0]?.behind).toBe(true);
  await store.save({
    ...noteAt("b.md", "mended"),
    id: n.id,
    baseRevision: shown?.head,
  });
  const append = v.server.calls.filter((c) => c.name === "append").at(-1);
  expect(append?.args[1]).toMatchObject({ baseRevision: 2 });
  expect((await v.open()).read(n.id)).toMatchObject({
    body: "mended",
    revision: 3,
    behind: false,
  });
});

test("a note with no revision that opens is counted and not listed", async () => {
  const v = await vault();
  await v.plant("other key", randomBytes(32));
  await (await v.open()).save(noteAt("fine.md"));
  const store = await v.open();
  expect(store.list().map((n) => n.path)).toEqual(["fine.md"]);
  expect(store.unopened()).toBe(1);
});

test("a revision's bytes moved to another revision or another note do not open", async () => {
  const v = await vault();
  const n = await (await v.open()).save(noteAt("a.md", "first"));
  const first = v.server.notes.get(n.id)?.revisions[0];
  if (first === undefined) throw new Error("no revision 1");
  await v.remote.append(n.id, { baseRevision: 1, ...first });
  const other = randomUUID();
  await v.remote.insert({ id: other, ...first });
  const store = await v.open();
  expect(store.read(n.id)).toMatchObject({
    body: "first",
    revision: 1,
    head: 2,
    behind: true,
  });
  expect(store.list().map((x) => x.id)).toEqual([n.id]);
  expect(store.unopened()).toBe(1);
});

/** A vault of `n` notes of 1 MiB each, saved straight to the server. */
async function full(n: number) {
  const v = await vault();
  for (let i = 0; i < n; i++)
    await v.plant("x".repeat(MiB), v.key, `n${String(i).padStart(2, "0")}.md`);
  return v;
}

test("a save that would pass 50 MiB is refused before anything is sent, and one that makes the vault smaller is not", async () => {
  const v = await full(51);
  const store = await v.open();
  const sent = v.server.calls.length;
  await expect(store.save(noteAt("more.md", "y"))).rejects.toBeInstanceOf(
    VaultTooLargeError,
  );
  expect(v.server.calls.length).toBe(sent);
  const one = store.list()[0];
  const smaller = await store.save({
    ...noteAt(one?.path ?? "", "short"),
    id: one?.id,
  });
  expect(smaller.body).toBe("short");
});

test("a vault already past 50 MiB opens, lists and exports", async () => {
  const v = await full(51);
  const store = await v.open();
  expect(store.list().length).toBe(51);
  expect(Object.keys(unzipSync(store.exportZip())).length).toBe(51);
});

test("search finds a word in a body, a title and a path, in any letter case, and stops at 20", async () => {
  const v = await vault();
  const store = await v.open();
  await store.save(noteAt("x/body.md", "has a NEEDLE in it", "Body"));
  await store.save(noteAt("x/title.md", "nothing", "The Needle"));
  await store.save(noteAt("x/needle.md", "nothing", "Path"));
  await store.save(noteAt("x/none.md", "nothing", "None"));
  expect(
    store
      .search("needle")
      .map((h) => h.title)
      .sort(),
  ).toEqual(["Body", "Path", "The Needle"]);
  for (let i = 0; i < 25; i++)
    await store.save(noteAt(`y/${i}.md`, "needle again"));
  expect(store.search("NEEDLE").length).toBe(20);
});

test("a snippet from a body that holds the highlight markers shows them as text, not as a highlight", async () => {
  const v = await vault();
  const store = await v.open();
  await store.save(noteAt("m.md", "a \u0002forged\u0003 <b>word</b> here"));
  const [hit] = store.search("word");
  expect(hit?.snippet).toBe("a forged b\u0002word\u0003/b here");
});

test("two notes at one path are both listed, and the export holds both", async () => {
  const v = await vault();
  const [a, b] = [await v.open(), await v.open()];
  await a.save(noteAt("same.md", "from a"));
  await b.save(noteAt("same.md", "from b"));
  const store = await v.open();
  expect(store.list().map((n) => n.path)).toEqual(["same.md", "same.md"]);
  const files = unzipSync(store.exportZip());
  expect(Object.keys(files).sort()).toEqual(["same (2).md", "same.md"]);
});
