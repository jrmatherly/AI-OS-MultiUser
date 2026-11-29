import { randomUUID } from "node:crypto";
import { beforeAll, expect, it } from "vitest";
import {
  forEachServerEngine,
  type Kit,
  setupPersonal,
  signIn,
  unlockAs,
} from "../../testing/kit.js";

type Note = { id: string; revision: number };

const NOT_FOUND = { error: { code: "NOT_FOUND", message: "Not found" } };

forEachServerEngine("note routes", (get) => {
  // Alice is an editor in t1, bob a member in t2 only.
  let t1NoteId: string;
  let orgNoteId: string;

  const post = async (kit: Kit, body: Record<string, unknown>) => {
    const r = await kit.request(kit.users.alice, "POST", "/api/notes", {
      title: "Title",
      body: "text",
      ...body,
    });
    expect(r.status).toBe(201);
    return (await r.json()) as Note;
  };

  beforeAll(async () => {
    const kit = get();
    t1NoteId = (
      await post(kit, { scope: "team", teamId: kit.teams.t1, path: "t1.md" })
    ).id;
    orgNoteId = (await post(kit, { scope: "org", path: "org.md" })).id;
  });

  it.each([
    ["GET", ""],
    ["PUT", ""],
    ["DELETE", ""],
    ["GET", "/revisions"],
    ["GET", "/revisions/1"],
  ])("cross-team id is 404: %s /api/notes/ID%s", async (method, suffix) => {
    const kit = get();
    const r = await kit.request(
      kit.users.bob,
      method,
      `/api/notes/${t1NoteId}${suffix}`,
      method === "PUT" ? { baseRevision: 1, body: "x" } : undefined,
    );
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual(NOT_FOUND);
  });

  it("listing another team's notes is 404, not an empty list", async () => {
    const kit = get();
    const r = await kit.request(
      kit.users.bob,
      "GET",
      `/api/notes?scope=team&teamId=${kit.teams.t1}`,
    );
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual(NOT_FOUND);
  });

  it("creating a note in another team is 404", async () => {
    const kit = get();
    const r = await kit.request(kit.users.bob, "POST", "/api/notes", {
      scope: "team",
      teamId: kit.teams.t1,
      path: "bob.md",
      title: "Bob",
      body: "x",
    });
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual(NOT_FOUND);
  });

  it("a 404 for a hidden note and a 404 for a random uuid have identical bodies", async () => {
    const kit = get();
    const answer = async (
      path: string,
      user: Pick<Kit["users"]["bob"], "headers"> = kit.users.bob,
    ) => {
      const r = await kit.request(user, "GET", path);
      return [r.status, await r.text()];
    };
    const hidden = await answer(`/api/notes/${t1NoteId}`);
    expect(hidden[0]).toBe(404);
    const deleted = await post(kit, {
      scope: "team",
      teamId: kit.teams.t1,
      path: "deleted.md",
    });
    const del = await kit.request(
      kit.users.alice,
      "DELETE",
      `/api/notes/${deleted.id}`,
    );
    expect(del.status).toBe(204);
    expect(await answer(`/api/notes/${deleted.id}`, kit.users.alice)).toEqual(
      hidden,
    );
    // Alice's own personal note, seen from a second session she has not unlocked.
    const { dek } = await setupPersonal(kit, kit.users.alice);
    await unlockAs(kit, kit.users.alice, dek);
    const personal = await kit.request(kit.users.alice, "POST", "/api/notes", {
      scope: "personal",
      path: "mine.md",
      title: "Mine",
      body: "x",
    });
    expect(personal.status).toBe(201);
    const personalId = ((await personal.json()) as Note).id;
    const locked = {
      headers: await signIn(
        kit,
        kit.users.alice.email,
        kit.users.alice.password,
      ),
    };
    expect(await answer(`/api/notes/${personalId}`, locked)).toEqual(hidden);
    for (const path of [
      `/api/notes/${randomUUID()}`,
      "/api/notes/not-a-uuid",
      `/api/notes/${t1NoteId}/revisions/0`,
      `/api/notes/${t1NoteId}/revisions/abc`,
      `/api/notes/${orgNoteId}/revisions/0`,
    ]) {
      expect({ path, answer: await answer(path) }).toEqual({
        path,
        answer: hidden,
      });
    }
  });

  it("a stale PUT is 409 with the current revision in the body", async () => {
    const kit = get();
    const n = await post(kit, {
      scope: "team",
      teamId: kit.teams.t1,
      path: "stale.md",
    });
    const put = (baseRevision: number) =>
      kit.request(kit.users.alice, "PUT", `/api/notes/${n.id}`, {
        baseRevision,
        body: `from ${baseRevision}`,
      });
    expect((await put(1)).status).toBe(200);
    const r = await put(1);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({
      error: { code: "STALE_REVISION" },
      current: { id: n.id, revision: 2, body: "from 1" },
    });
  });

  it("a member's PUT to an org note is 403", async () => {
    const kit = get();
    const r = await kit.request(
      kit.users.bob,
      "PUT",
      `/api/notes/${orgNoteId}`,
      {
        baseRevision: 1,
        body: "x",
      },
    );
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
      "FORBIDDEN",
    );
  });

  it("each route answers its member and each refusal its code", async () => {
    const kit = get();
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await kit.request(kit.users.alice, method, path, body);
      return {
        status: r.status,
        body: r.status === 204 ? null : await r.json(),
      };
    };
    const team = { scope: "team", teamId: kit.teams.t1 };
    const n = await post(kit, { ...team, path: "round.md", body: "one" });
    const url = `/api/notes/${n.id}`;

    expect(await call("GET", url)).toMatchObject({
      status: 200,
      body: { id: n.id, body: "one", tags: [] },
    });
    expect(
      await call("PUT", url, { baseRevision: 1, body: "two" }),
    ).toMatchObject({
      status: 200,
      body: { revision: 2 },
    });
    expect(
      await call("GET", `/api/notes?scope=team&teamId=${kit.teams.t1}`),
    ).toMatchObject({
      status: 200,
      body: {
        notes: expect.arrayContaining([expect.objectContaining({ id: n.id })]),
      },
    });
    expect(await call("GET", `${url}/revisions`)).toMatchObject({
      status: 200,
      body: { revisions: [{ revision: 1 }, { revision: 2 }] },
    });
    expect(await call("GET", `${url}/revisions/1`)).toMatchObject({
      status: 200,
      body: { revision: 1, body: "one" },
    });

    const create = (body: Record<string, unknown>) =>
      call("POST", "/api/notes", { ...team, title: "T", body: "x", ...body });
    expect(await create({ path: "round.md" })).toEqual({
      status: 409,
      body: {
        error: { code: "PATH_TAKEN", message: "Another note has this path" },
      },
    });
    expect(await create({ path: "../round.md" })).toMatchObject({
      status: 400,
      body: { error: { code: "INVALID_PATH" } },
    });
    expect(
      await create({ path: "huge.md", body: "a".repeat(1_048_577) }),
    ).toMatchObject({
      status: 413,
      body: { error: { code: "NOTE_TOO_LARGE" } },
    });

    expect((await call("DELETE", url)).status).toBe(204);
    expect((await call("GET", url)).status).toBe(404);
  });

  it("a body over 8 MiB is 413 PAYLOAD_TOO_LARGE, with or without Content-Length", async () => {
    const kit = get();
    const big = {
      scope: "team",
      teamId: kit.teams.t1,
      path: "over-cap.md",
      title: "T",
      body: "a".repeat(9 * 1024 * 1024),
    };
    const tooLarge = {
      error: {
        code: "PAYLOAD_TOO_LARGE",
        message: "The request body is too large",
      },
    };
    const streamed = await kit.request(
      kit.users.alice,
      "POST",
      "/api/notes",
      big,
    );
    expect(streamed.status).toBe(413);
    expect(await streamed.json()).toEqual(tooLarge);

    const json = JSON.stringify(big);
    const declared = await kit.app.request(
      `${kit.deps.config.publicUrl}/api/notes`,
      {
        method: "POST",
        headers: {
          origin: kit.deps.config.publicUrl,
          cookie: kit.users.alice.headers.get("cookie") ?? "",
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(json)),
        },
        body: json,
      },
    );
    expect(declared.status).toBe(413);
    expect(await declared.json()).toEqual(tooLarge);
  });

  it("a 1 MiB body of control characters, about 6 MiB as JSON, is accepted", async () => {
    const kit = get();
    const body = "\u0001".repeat(1_048_576);
    expect(JSON.stringify(body).length).toBeGreaterThan(6 * 1_048_576);
    const n = await post(kit, {
      scope: "team",
      teamId: kit.teams.t1,
      path: "control.md",
      body,
    });
    expect(n.revision).toBe(1);
  });

  it("a long title, a NUL or a baseRevision past int is 400, not 500", async () => {
    const kit = get();
    const team = { scope: "team", teamId: kit.teams.t1 };
    const create = async (fields: Record<string, unknown>) => {
      const r = await kit.request(kit.users.alice, "POST", "/api/notes", {
        ...team,
        path: "edge.md",
        title: "T",
        body: "x",
        ...fields,
      });
      return [
        r.status,
        ((await r.json()) as { error?: { code: string } }).error?.code,
      ];
    };
    expect(await create({ title: "t".repeat(1001) })).toEqual([
      400,
      "INVALID_INPUT",
    ]);
    expect(await create({ title: "a\u0000b" })).toEqual([400, "INVALID_INPUT"]);
    expect(await create({ body: "a\u0000b" })).toEqual([400, "INVALID_INPUT"]);
    expect(await create({ path: "a\u0000b.md" })).toEqual([
      400,
      "INVALID_PATH",
    ]);
    expect(await create({ title: "t".repeat(1000) })).toEqual([201, undefined]);

    const n = await post(kit, { ...team, path: "edge-put.md" });
    const put = async (fields: Record<string, unknown>) =>
      (
        await kit.request(kit.users.alice, "PUT", `/api/notes/${n.id}`, {
          baseRevision: 1,
          body: "y",
          ...fields,
        })
      ).status;
    expect(await put({ baseRevision: 2_147_483_647 })).toBe(400);
    expect(await put({ title: "t".repeat(1001) })).toBe(400);
    expect(await put({ title: "a\u0000b" })).toBe(400);
    expect(await put({ body: "a\u0000b" })).toBe(400);
    expect(await put({ baseRevision: 2_147_483_646 })).toBe(409);
  });

  it("an anonymous request is 401", async () => {
    const kit = get();
    const r = await kit.request(null, "GET", "/api/notes?scope=org");
    expect(r.status).toBe(401);
  });
});
