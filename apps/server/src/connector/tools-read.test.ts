import { randomUUID } from "node:crypto";
import { createNote, deleteNote, listNotes, withUser } from "@aios/core";
import { beforeAll, expect, it } from "vitest";
import { z } from "zod";
import {
  forEachServerEngine,
  type Kit,
  setupPersonal,
  type TestUser,
  unlockAs,
} from "../testing/kit.js";
import { callTool, postMcp } from "../testing/mcp.js";
import { connect, testClient } from "../testing/oauth.js";
import { tool, UNTRUSTED_NOTE } from "./tools.js";

const ORG = "notes:org:read";
const TEAM = "notes:team:read";

const tokenFor = async (kit: Kit, user: TestUser, scopes: string[]) =>
  (await connect(kit, testClient(kit), user, scopes)).accessToken;

const LONG = Array.from({ length: 120_000 }, (_, i) =>
  String.fromCharCode(97 + (i % 26)),
).join("");

// The emoji's high surrogate sits at code unit 49,999, the first page's last.
const EMOJI_BODY = `${"a".repeat(49_999)}\u{1F600}${"b".repeat(100)}`;

const endsHigh = (s: string) => /[\uD800-\uDBFF]$/.test(s);

forEachServerEngine("the connector's read tools", (get) => {
  // Alice is an editor in t1, bob a member in t2.
  let orgNote: string;
  let t1Note: string;
  let t2Note: string;
  let deleted: string;
  let long: string;
  let emoji: string;
  let aliceBoth: string;
  let aliceOrg: string;
  let bobBoth: string;
  let bobTeam: string;

  beforeAll(async () => {
    const { deps, users, teams } = get();
    const as = (user: TestUser, fn: Parameters<typeof withUser>[2]) =>
      withUser(deps.db, user.id, fn);
    const create = (
      user: TestUser,
      target: Parameters<typeof createNote>[2],
      path: string,
      body: string,
    ) =>
      as(user, (trx) =>
        createNote(trx, user.actor, target, { path, title: path, body }),
      ) as Promise<{ id: string }>;
    orgNote = (
      await create(users.alice, { scope: "org" }, "org.md", "zephyr org text")
    ).id;
    t1Note = (
      await create(
        users.alice,
        { scope: "team", teamId: teams.t1 },
        "t1.md",
        "quokka team one",
      )
    ).id;
    t2Note = (
      await create(
        users.bob,
        { scope: "team", teamId: teams.t2 },
        "t2.md",
        "quokka team two",
      )
    ).id;
    deleted = (
      await create(
        users.alice,
        { scope: "team", teamId: teams.t1 },
        "gone.md",
        "gone",
      )
    ).id;
    await as(users.alice, (trx) => deleteNote(trx, users.alice.actor, deleted));
    long = (await create(users.alice, { scope: "org" }, "long.md", LONG)).id;
    emoji = (
      await create(
        users.alice,
        { scope: "team", teamId: teams.t1 },
        "emoji.md",
        EMOJI_BODY,
      )
    ).id;
    aliceBoth = await tokenFor(get(), users.alice, [ORG, TEAM]);
    aliceOrg = await tokenFor(get(), users.alice, [ORG]);
    bobBoth = await tokenFor(get(), users.bob, [ORG, TEAM]);
    bobTeam = await tokenFor(get(), users.bob, [TEAM]);
  });

  it("list_notes returns the organization's notes to an org-read token", async () => {
    const r = await callTool(get(), aliceOrg, "list_notes", { scope: "org" });
    expect(r.isError).toBe(false);
    const { notes, truncated } = r.structured as {
      notes: { id: string; path: string }[];
      truncated: boolean;
    };
    expect(truncated).toBe(false);
    expect(notes.map((n) => n.id)).toEqual([long, orgNote]);
    expect(Object.keys(notes[1] ?? {}).sort()).toEqual([
      "id",
      "path",
      "revision",
      "title",
      "updatedAt",
    ]);
  });

  it("list_notes on a team needs the team scope", async () => {
    const r = await callTool(get(), aliceOrg, "list_notes", {
      scope: "team",
      teamId: get().teams.t1,
    });
    expect(r.isError).toBe(true);
    expect(r.text).toBe(
      "This connection may not read team notes. Reconnect and approve that permission.",
    );
    const org = await callTool(get(), bobTeam, "list_notes", { scope: "org" });
    expect(org.text).toBe(
      "This connection may not read organization notes. Reconnect and approve that permission.",
    );
  });

  it("list_notes on another team is not found", async () => {
    const r = await callTool(get(), bobBoth, "list_notes", {
      scope: "team",
      teamId: get().teams.t1,
    });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("Not found.");
  });

  it("read_note returns the body and revision", async () => {
    const r = await callTool(get(), aliceBoth, "read_note", { id: t1Note });
    expect(r.isError).toBe(false);
    expect(r.structured).toMatchObject({
      id: t1Note,
      scope: "team",
      teamId: get().teams.t1,
      path: "t1.md",
      title: "t1.md",
      revision: 1,
      body: "quokka team one",
      offset: 0,
      truncated: false,
    });
    expect(r.structured).not.toHaveProperty("nextOffset");
  });

  it("read_note on another team's note, a deleted note, an unknown id and a malformed id all give the same result", async () => {
    const results = [
      await callTool(get(), bobBoth, "read_note", { id: t1Note }),
      await callTool(get(), aliceBoth, "read_note", { id: deleted }),
      await callTool(get(), aliceBoth, "read_note", { id: randomUUID() }),
      await callTool(get(), aliceBoth, "read_note", { id: "not-a-uuid" }),
    ];
    expect(results.every((r) => r.isError)).toBe(true);
    expect(new Set(results.map((r) => r.text)).size).toBe(1);
    expect(results[0]?.text).toBe("Not found.");
  });

  it("read_note on the caller's own personal note is not found", async () => {
    const kit = get();
    const { dek } = await setupPersonal(kit, kit.users.alice);
    await unlockAs(kit, kit.users.alice, dek);
    const title = "Personal title 7f3a";
    const created = await kit.request(kit.users.alice, "POST", "/api/notes", {
      scope: "personal",
      path: "mine.md",
      title,
      body: "private body",
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const r = await callTool(kit, aliceBoth, "read_note", { id });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("Not found.");
    expect(kit.log.lines.filter((l) => l.includes(title))).toEqual([]);
  });

  it("read_note on a team note without the team scope is not found", async () => {
    const r = await callTool(get(), aliceOrg, "read_note", { id: t1Note });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("Not found.");
  });

  it("read_note on an organization note without the organization scope is not found", async () => {
    const r = await callTool(get(), bobTeam, "read_note", { id: orgNote });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("Not found.");
  });

  it("read_note pages a long note", async () => {
    type Page = {
      body: string;
      truncated: boolean;
      nextOffset?: number;
    };
    const page = async (args: Record<string, unknown>) =>
      (await callTool(get(), aliceOrg, "read_note", { id: long, ...args }))
        .structured as Page;
    // A larger limit is capped.
    const first = await page({ limit: 1_000_000 });
    expect(first.body.length).toBe(50_000);
    expect(first.truncated).toBe(true);
    expect(first.nextOffset).toBe(50_000);
    const second = await page({ offset: first.nextOffset });
    expect(second.truncated).toBe(true);
    const third = await page({ offset: second.nextOffset });
    expect(third.truncated).toBe(false);
    expect(third).not.toHaveProperty("nextOffset");
    expect(first.body + second.body + third.body).toBe(LONG);
  });

  it("read_note never splits a character across pages", async () => {
    type Page = {
      body: string;
      offset: number;
      truncated: boolean;
      nextOffset?: number;
    };
    const page = async (args: Record<string, unknown>) =>
      (await callTool(get(), aliceBoth, "read_note", { id: emoji, ...args }))
        .structured as Page;
    const first = await page({});
    expect(first.body.length).toBe(49_999);
    expect(first.nextOffset).toBe(49_999);
    const second = await page({ offset: first.nextOffset });
    expect(second.truncated).toBe(false);
    expect(first.body + second.body).toBe(EMOJI_BODY);
    expect([first, second].some((p) => endsHigh(p.body))).toBe(false);
    // An offset inside the pair starts the page at the pair.
    const inside = await page({ offset: 50_000, limit: 10 });
    expect(inside.offset).toBe(49_999);
    expect(inside.body.startsWith("\u{1F600}")).toBe(true);
    // A limit of 1 on the pair returns the whole pair, so paging moves on.
    const one = await page({ offset: 49_999, limit: 1 });
    expect(one).toMatchObject({
      body: "\u{1F600}",
      truncated: true,
      nextOffset: 50_001,
    });
  });

  it("list_notes returns at most 200 notes", async () => {
    const { deps, users, teams } = get();
    const bob = users.bob;
    const seed = (from: number, to: number) =>
      withUser(deps.db, bob.id, async (trx) => {
        for (let i = from; i < to; i++) {
          await createNote(
            trx,
            bob.actor,
            { scope: "team", teamId: teams.t2 },
            {
              path: `cap-${String(i).padStart(3, "0")}.md`,
              title: "cap",
              body: "cap",
            },
          );
        }
      });
    const list = async () =>
      (
        await callTool(get(), bobTeam, "list_notes", {
          scope: "team",
          teamId: teams.t2,
        })
      ).structured as { notes: unknown[]; truncated: boolean };
    // t2 already holds one note, so 199 more make exactly 200.
    await seed(0, 199);
    expect(await list()).toMatchObject({ truncated: false });
    expect((await list()).notes).toHaveLength(200);
    await seed(199, 200);
    const capped = await list();
    expect(capped.notes).toHaveLength(200);
    expect(capped.truncated).toBe(true);
  });

  it("read_note with a wrong input type names the field", async () => {
    const r = await callTool(get(), aliceBoth, "read_note", { id: 5 });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("The input is not valid: id.");
  });

  it("search_notes finds a note in the caller's team and not in another's", async () => {
    const r = await callTool(get(), aliceBoth, "search_notes", {
      query: "quokka",
    });
    expect(r.isError).toBe(false);
    const { hits } = r.structured as { hits: { id: string }[] };
    expect(hits.map((h) => h.id)).toEqual([t1Note]);
    expect(hits.map((h) => h.id)).not.toContain(t2Note);
  });

  it("search_notes with only the team scope returns no organization hits", async () => {
    const both = await callTool(get(), bobBoth, "search_notes", {
      query: "zephyr",
    });
    expect((both.structured as { hits: unknown[] }).hits).toHaveLength(1);
    const r = await callTool(get(), bobTeam, "search_notes", {
      query: "zephyr",
    });
    expect(r.isError).toBe(false);
    expect(r.structured).toEqual({ hits: [] });
  });

  it("search_notes with only the team scope finds a team note that organization notes outrank", async () => {
    const { deps, users, teams } = get();
    const note = (
      user: TestUser,
      target: Parameters<typeof createNote>[2],
      body: string,
    ) =>
      withUser(deps.db, user.id, (trx) =>
        createNote(trx, user.actor, target, {
          path: `${randomUUID()}.md`,
          title: "rank",
          body,
        }),
      );
    for (let i = 0; i < 3; i++) {
      await note(users.alice, { scope: "org" }, "ocelotrank ocelotrank");
    }
    const t2 = await note(
      users.bob,
      { scope: "team", teamId: teams.t2 },
      "ocelotrank",
    );
    const r = await callTool(get(), bobTeam, "search_notes", {
      query: "ocelotrank",
      limit: 2,
    });
    expect(r.isError).toBe(false);
    expect((r.structured as { hits: { id: string }[] }).hits).toMatchObject([
      { id: t2.id },
    ]);
  });

  it("search_notes with only the organization scope returns no team hits", async () => {
    const r = await callTool(get(), aliceOrg, "search_notes", {
      query: "quokka",
    });
    expect(r.isError).toBe(false);
    expect(r.structured).toEqual({ hits: [] });
  });

  it("search_notes with no read scope returns no hits", async () => {
    const kit = get();
    const neither = await tokenFor(kit, kit.users.alice, ["offline_access"]);
    const r = await callTool(kit, neither, "search_notes", { query: "quokka" });
    expect(r.isError).toBe(false);
    expect(r.structured).toEqual({ hits: [] });
  });

  it("every note tool's description ends with UNTRUSTED_NOTE", async () => {
    const r = await postMcp(get(), aliceBoth, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    const raw = await r.text();
    const { result } = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw) as {
      result: {
        tools: {
          name: string;
          description: string;
          inputSchema: { properties?: object };
        }[];
      };
    };
    const byName = new Map(result.tools.map((t) => [t.name, t.description]));
    // The write tools answer with a stored title, which is note text too.
    for (const name of [
      "list_notes",
      "read_note",
      "search_notes",
      "create_note",
      "update_note",
    ]) {
      expect(byName.get(name)?.endsWith(UNTRUSTED_NOTE), name).toBe(true);
    }
    // The schema is still advertised, though tool() does the checking.
    const read = result.tools.find((t) => t.name === "read_note");
    expect(Object.keys(read?.inputSchema.properties ?? {})).toEqual([
      "id",
      "offset",
      "limit",
    ]);
  });

  it("an unexpected error says nothing", async () => {
    const kit = get();
    const handler = tool(kit.deps, "boom", z.object({}), async () => {
      throw new Error("relation app.notes does not exist");
    });
    const r = await handler({});
    expect(r).toEqual({
      isError: true,
      content: [{ type: "text", text: "Something went wrong." }],
    });
    const lines = kit.log.lines.filter((l) => l.includes("mcp boom"));
    expect(lines).toEqual(["error: mcp boom Error"]);
    expect(kit.log.text()).not.toContain("relation");
  });

  it("a serving failure is logged by name only", async () => {
    const kit = get();
    const before = kit.log.lines.length;
    // Valid JSON, but not a JSON-RPC message.
    const r = await postMcp(kit, aliceBoth, { jsonrpc: "2.0", nonsense: 1 });
    expect(r.status).toBe(400);
    const lines = kit.log.lines.slice(before);
    expect(lines.some((l) => l.startsWith("error: mcp "))).toBe(true);
    expect(lines.join("\n")).not.toContain("nonsense");
  });

  it("row-level security alone hides another team", async () => {
    const { deps, users, teams } = get();
    const forged = {
      ...users.bob.actor,
      teamIds: [...users.bob.actor.teamIds, teams.t1],
    };
    const notes = await withUser(deps.db, users.bob.id, (trx) =>
      listNotes(trx, forged, { scope: "team", teamId: teams.t1 }),
    );
    expect(notes).toEqual([]);
  });
});
