import { expect, it } from "vitest";
import { forEachServerEngine, type Kit } from "../../testing/kit.js";

forEachServerEngine("search route", (get) => {
  // Alice is an editor in t1, bob a member in t2 only.
  const post = async (kit: Kit, body: Record<string, unknown>) => {
    const r = await kit.request(kit.users.alice, "POST", "/api/notes", {
      title: "Title",
      ...body,
    });
    expect(r.status).toBe(201);
    return ((await r.json()) as { id: string }).id;
  };
  const search = async (
    kit: Kit,
    user: Pick<Kit["users"]["bob"], "headers"> | null,
    q: string,
  ) => {
    const r = await kit.request(user, "POST", "/api/search", { q });
    return { status: r.status, body: (await r.json()) as unknown };
  };

  it("over HTTP the response has shape { shared: [...] } and no hit from another team", async () => {
    const kit = get();
    const orgId = await post(kit, {
      scope: "org",
      path: "search-org.md",
      body: "org pelicanmist",
    });
    await post(kit, {
      scope: "team",
      teamId: kit.teams.t1,
      path: "search-t1.md",
      body: "t1 pelicanmist",
    });
    expect(await search(kit, kit.users.bob, "pelicanmist")).toEqual({
      status: 200,
      body: {
        shared: [
          {
            id: orgId,
            scope: "org",
            path: "search-org.md",
            title: "Title",
            snippet: "org \u0002pelicanmist\u0003",
          },
        ],
      },
    });
    const alice = await search(kit, kit.users.alice, "pelicanmist");
    expect((alice.body as { shared: unknown[] }).shared).toHaveLength(2);
  });

  it("a long, NUL or odd query is 200 with no hits, never 500", async () => {
    const kit = get();
    for (const q of ["x".repeat(201), "a\u0000b", '"', "-", "\\", ""]) {
      expect({ q, ...(await search(kit, kit.users.bob, q)) }).toEqual({
        q,
        status: 200,
        body: { shared: [] },
      });
    }
  });

  it("the query travels in the body only: GET is gone and a body without q is 400", async () => {
    const kit = get();
    const get_ = await kit.request(kit.users.bob, "GET", "/api/search?q=x");
    expect(get_.status).toBe(404);
    const r = await kit.request(kit.users.bob, "POST", "/api/search", {});
    expect([r.status, await r.json()]).toEqual([
      400,
      {
        error: { code: "INVALID_INPUT", message: "The input is not valid: q" },
      },
    ]);
  });

  it("a signed-in non-member's search is 403 NOT_A_MEMBER", async () => {
    const kit = get();
    expect(await search(kit, kit.users.mallory, "pelicanmist")).toEqual({
      status: 403,
      body: {
        error: { code: "NOT_A_MEMBER", message: "You are not a member" },
      },
    });
  });

  it("an anonymous search is 401", async () => {
    const kit = get();
    expect((await search(kit, null, "pelicanmist")).status).toBe(401);
  });
});
