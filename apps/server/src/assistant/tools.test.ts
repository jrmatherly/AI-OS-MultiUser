import { createNote, withUser } from "@aios/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, expect, it } from "vitest";
import { type NoteTool, readTools } from "../connector/tools.js";
import {
  forEachServerEngine,
  setupPersonal,
  type TestUser,
  unlockAs,
} from "../testing/kit.js";
import { assistantActor, noteServer } from "./tools.js";

forEachServerEngine("the assistant's note tools", (get) => {
  // Alice is an editor in t1, bob a member in t2.
  let t1Note: string;
  let t2Note: string;
  let alicePersonal: string;

  const handlerOf = (user: TestUser, name: NoteTool["name"]) => {
    const found = readTools(get().deps, assistantActor(user.actor)).find(
      (t) => t.name === name,
    );
    if (found === undefined) throw new Error(`no tool ${name}`);
    return found.handler;
  };

  beforeAll(async () => {
    const kit = get();
    const { deps, users, teams } = kit;
    const create = (
      user: TestUser,
      target: Parameters<typeof createNote>[2],
      path: string,
      body: string,
    ) =>
      withUser(deps.db, user.id, (trx) =>
        createNote(trx, user.actor, target, { path, title: path, body }),
      ) as Promise<{ id: string }>;
    await create(users.alice, { scope: "org" }, "org.md", "org text");
    t1Note = (
      await create(
        users.alice,
        { scope: "team", teamId: teams.t1 },
        "t1.md",
        "aliceteamword",
      )
    ).id;
    t2Note = (
      await create(
        users.bob,
        { scope: "team", teamId: teams.t2 },
        "t2.md",
        "bobteamword",
      )
    ).id;
    const { dek } = await setupPersonal(kit, users.alice);
    await unlockAs(kit, users.alice, dek);
    const created = await kit.request(users.alice, "POST", "/api/notes", {
      scope: "personal",
      path: "mine.md",
      title: "mine",
      body: "canarypersonal",
    });
    expect(created.status).toBe(201);
    alicePersonal = ((await created.json()) as { id: string }).id;
  });

  it("read_note serves alice her team's note and refuses bob's team's", async () => {
    const { users } = get();
    expect(
      (await handlerOf(users.alice, "read_note")({ id: t1Note })).isError,
    ).toBeFalsy();
    const refused = await handlerOf(users.alice, "read_note")({ id: t2Note });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).not.toContain("bobteamword");
  });

  it("read_note refuses the caller's own personal note", async () => {
    const r = await handlerOf(
      get().users.alice,
      "read_note",
    )({
      id: alicePersonal,
    });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).not.toContain("canarypersonal");
  });

  it("search_notes returns no personal hit", async () => {
    const r = await handlerOf(
      get().users.alice,
      "search_notes",
    )({
      query: "canarypersonal",
    });
    expect(r.structuredContent).toEqual({ hits: [] });
  });

  it("list_notes of another team is refused", async () => {
    const r = await handlerOf(
      get().users.alice,
      "list_notes",
    )({
      scope: "team",
      teamId: get().teams.t2,
    });
    expect(r.isError).toBe(true);
  });

  it("the assistant has exactly three tools", () => {
    const { deps, users } = get();
    expect(
      readTools(deps, assistantActor(users.alice.actor)).map((t) => t.name),
    ).toEqual(["list_notes", "read_note", "search_notes"]);
  });

  it("assistantActor keeps the two read scopes and nothing else", () => {
    const a = assistantActor({
      ...get().users.alice.actor,
      scopes: ["notes:write", "notes:personal:read"],
      client: "x",
    });
    expect(a.scopes).toEqual(["notes:org:read", "notes:team:read"]);
    expect(a.client).toBe("assistant");
  });

  it("noteServer reports each call's outcome", async () => {
    const { deps, users } = get();
    const calls: [string, string][] = [];
    const server = noteServer(deps, users.alice.actor, (name, outcome) =>
      calls.push([name, outcome]),
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.instance.connect(serverSide);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientSide);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual([
        "list_notes",
        "read_note",
        "search_notes",
      ]);
      await client.callTool({ name: "read_note", arguments: { id: t1Note } });
      await client.callTool({ name: "read_note", arguments: { id: t2Note } });
    } finally {
      await client.close();
    }
    expect(calls).toEqual([
      ["read_note", "ok"],
      ["read_note", "refused"],
    ]);
  });
});
