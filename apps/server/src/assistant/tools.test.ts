import {
  createNote,
  getNote,
  listNotes,
  listRevisions,
  lockPersonalSpace,
  NotFoundError,
  turnFolderOff,
  withUser,
} from "@aios/core";
import { withOwnerTx } from "@aios/core/testing";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, expect, it, onTestFinished, vi } from "vitest";
import {
  type NoteTool,
  readTools,
  UNTRUSTED_NOTE,
  writeTools,
} from "../connector/tools.js";
import { callerOf } from "../http/routes/personal.js";
import {
  folderNote,
  forEachServerEngine,
  newMember,
  setupFolder,
  setupPersonal,
  type TestUser,
  unlockAs,
} from "../testing/kit.js";
import {
  assistantActor,
  noteServer,
  type PersonalNotes,
  personalTools,
  type ToolName,
  toolNames,
} from "./tools.js";

// The scopes of each actor the shared read tools were built for.
const built = vi.hoisted(() => [] as (readonly string[] | undefined)[]);
vi.mock("../connector/tools.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../connector/tools.js")>();
  return {
    ...real,
    readTools: (...[deps, actor]: Parameters<typeof real.readTools>) => {
      built.push(actor.scopes);
      return real.readTools(deps, actor);
    },
  };
});

// Each folder key the tools were handed.
const folderKeys = vi.hoisted(() => [] as (Buffer | undefined)[]);
vi.mock("@aios/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@aios/core")>();
  return {
    ...real,
    serverFolderKey: async (
      ...args: Parameters<typeof real.serverFolderKey>
    ) => {
      const key = await real.serverFolderKey(...args);
      folderKeys.push(key);
      return key;
    },
  };
});

forEachServerEngine("the assistant's note tools", (get) => {
  // Alice is an editor in t1, bob a member in t2, carol a member in t1.
  let t1Note: string;
  let t2Note: string;
  let alicePersonal: string;
  let bobPersonal: string;
  let aliceDek: Buffer;

  const toolsOf = (user: TestUser) => {
    const { deps } = get();
    const actor = assistantActor(user.actor);
    return [
      ...readTools(deps, actor),
      ...writeTools(deps, actor),
      ...personalTools(deps, actor),
    ];
  };
  const handlerOf = (user: TestUser, name: NoteTool["name"]) => {
    const found = toolsOf(user).find((t) => t.name === name);
    if (found === undefined) throw new Error(`no tool ${name}`);
    return found.handler;
  };
  const textOf = (r: unknown) =>
    (r as { content: { text: string }[] }).content[0]?.text;

  const connect = async (server: McpSdkServerConfigWithInstance) => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.instance.connect(serverSide);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientSide);
    onTestFinished(() => client.close());
    return client;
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
    const personal = async (user: TestUser, body: string) => {
      const { dek } = await setupPersonal(kit, user);
      await unlockAs(kit, user, dek);
      const created = await kit.request(user, "POST", "/api/notes", {
        scope: "personal",
        path: "mine.md",
        title: "mine",
        body,
      });
      expect(created.status).toBe(201);
      return { dek, id: ((await created.json()) as { id: string }).id };
    };
    ({ dek: aliceDek, id: alicePersonal } = await personal(
      users.alice,
      "canarypersonal",
    ));
    bobPersonal = (await personal(users.bob, "bobpersonalword")).id;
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

  it("the read tools are list_notes, read_note and search_notes", () => {
    const { deps, users } = get();
    expect(
      readTools(deps, assistantActor(users.alice.actor)).map((t) => t.name),
    ).toEqual(["list_notes", "read_note", "search_notes"]);
  });

  it("assistantActor keeps the two read scopes and the write scope, and nothing else", () => {
    const a = assistantActor({
      ...get().users.alice.actor,
      scopes: ["notes:personal:read", "x"],
      client: "x",
    });
    expect(a.scopes).toEqual([
      "notes:org:read",
      "notes:team:read",
      "notes:write",
    ]);
    expect(a.client).toBe("assistant");
  });

  it("toolNames gives five tools without personal notes and ten with", () => {
    const shared = [
      "mcp__notes__create_note",
      "mcp__notes__list_notes",
      "mcp__notes__read_note",
      "mcp__notes__search_notes",
      "mcp__notes__update_note",
    ];
    expect(toolNames(false)).toEqual(shared);
    expect(toolNames(true)).toEqual(
      [
        ...shared,
        "mcp__notes__create_personal_note",
        "mcp__notes__list_personal_notes",
        "mcp__notes__read_personal_note",
        "mcp__notes__search_personal_notes",
        "mcp__notes__update_personal_note",
      ].sort(),
    );
  });

  /** A read-only server of `user`'s, as a scheduled run has it. */
  const readOnly = async (user: TestUser, personal: PersonalNotes) => {
    const client = await connect(
      noteServer(get().deps, user.actor, {
        personal,
        readOnly: true,
        onCall: () => {},
      }),
    );
    expect(built.at(-1)).toEqual(["notes:org:read", "notes:team:read"]);
    const { tools } = await client.listTools();
    return {
      tools,
      names: tools.map((t) => `mcp__notes__${t.name}`).sort(),
      call: (name: ToolName, args: Record<string, unknown> = {}) =>
        client.callTool({ name, arguments: args }),
    };
  };

  it("the read set without the folder is the three shared read tools, and its server registers no other", async () => {
    const reads = [
      "mcp__notes__list_notes",
      "mcp__notes__read_note",
      "mcp__notes__search_notes",
    ];
    expect(toolNames(false, true)).toEqual(reads);
    const { names, call } = await readOnly(get().users.alice, false);
    expect(names).toEqual(reads);
    const read = await call("read_note", { id: t1Note });
    expect(read.structuredContent).toMatchObject({ body: "aliceteamword" });
  });

  it("a read-only server with the folder registers six read tools and no other", async () => {
    const reads = [
      "mcp__notes__list_notes",
      "mcp__notes__list_personal_notes",
      "mcp__notes__read_note",
      "mcp__notes__read_personal_note",
      "mcp__notes__search_notes",
      "mcp__notes__search_personal_notes",
    ];
    expect(toolNames("folder", true)).toEqual(reads);
    const { names, tools } = await readOnly(get().users.alice, "folder");
    expect(names).toEqual(reads);
    for (const t of tools.filter((t) => t.name.includes("personal"))) {
      expect(t.description).toMatch(
        /^Notes the person put in their Automation folder\. /,
      );
      expect(t.description).not.toContain("own private notes");
    }
  });

  it("each read of the folder takes its key afresh and leaves none behind, and with none it is refused", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const dek = await setupFolder(kit, m);
    // Unlocked, and the session's key is still not the one that is used.
    await unlockAs(kit, m, dek);
    const fields = { path: "f.md", title: "F", body: "folderword" };
    const id = await folderNote(kit, m, dek, fields);
    const { call } = await readOnly(m, "folder");
    folderKeys.length = 0;

    const listed = await call("list_personal_notes");
    expect(listed.structuredContent).toMatchObject({ notes: [{ id }] });
    const read = await call("read_personal_note", { id });
    expect(read.structuredContent).toMatchObject({ body: "folderword" });
    const found = await call("search_personal_notes", { query: "folderword" });
    expect(found.structuredContent).toMatchObject({ hits: [{ id }] });
    const other = await call("read_personal_note", { id: alicePersonal });
    expect(textOf(other)).toBe("Not found.");
    expect(folderKeys).toEqual(Array(4).fill(Buffer.alloc(32)));

    await withUser(kit.deps.db, m.id, (trx) => turnFolderOff(trx, m.id));
    for (const refused of [
      await call("list_personal_notes"),
      await call("read_personal_note", { id }),
      await call("search_personal_notes", { query: "folderword" }),
    ]) {
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toBe("The Automation folder is off.");
    }
  });

  it("a read of the folder that waits too long for the person's lock says so", async () => {
    const kit = get();
    // PGlite runs one transaction at a time, so there nothing holds the lock.
    if (kit.deps.db.engine === "pglite") return;
    const m = await newMember(kit, "member");
    await setupFolder(kit, m);
    const { call } = await readOnly(m, "folder");
    const from = kit.log.lines.length;
    await withOwnerTx(kit.deps.db, async (trx) => {
      await lockPersonalSpace(trx, m.id);
      expect(textOf(await call("list_personal_notes"))).toBe(
        "Your notes are busy. Try again.",
      );
    });
    expect(kit.log.lines.slice(from)).toEqual([]);
    // The wait alone is 3 s.
  }, 10_000);

  it("read_personal_note serves alice her own note and refuses bob's and a team note's id", async () => {
    const read = handlerOf(get().users.alice, "read_personal_note");
    const own = await read({ id: alicePersonal });
    expect(own.isError).toBeFalsy();
    expect(own.structuredContent).toMatchObject({
      id: alicePersonal,
      body: "canarypersonal",
      truncated: false,
    });
    for (const id of [bobPersonal, t1Note]) {
      const r = await read({ id });
      expect(textOf(r)).toBe("Not found.");
      expect(JSON.stringify(r)).not.toMatch(/bobpersonalword|aliceteamword/);
    }
  });

  it("the personal tools answer 'The personal space is locked.' with no key", async () => {
    const kit = get();
    const alice = kit.users.alice;
    kit.deps.unlock.drop(callerOf(alice.actor));
    onTestFinished(() => unlockAs(kit, alice, aliceDek));
    const call = (name: NoteTool["name"], args: unknown) =>
      handlerOf(alice, name)(args).then(textOf);
    expect(await call("list_personal_notes", {})).toBe(
      "The personal space is locked.",
    );
    expect(await call("search_personal_notes", { query: "canary" })).toBe(
      "The personal space is locked.",
    );
    expect(
      await call("create_personal_note", {
        path: "locked.md",
        title: "t",
        body: "b",
      }),
    ).toBe("The personal space is locked.");
    expect(await call("read_personal_note", { id: alicePersonal })).toBe(
      "Not found.",
    );
    expect(
      await call("update_personal_note", {
        id: alicePersonal,
        baseRevision: 1,
        body: "changed",
      }),
    ).toBe("Not found.");
  });

  it("create_personal_note writes a standard note only its owner can read", async () => {
    const { deps, users } = get();
    const r = await handlerOf(
      users.alice,
      "create_personal_note",
    )({ path: "written.md", title: "Written", body: "assistantwrote" });
    expect(r.isError).toBeFalsy();
    const { id } = r.structuredContent as { id: string };
    expect(r.structuredContent).toEqual({
      id,
      path: "written.md",
      title: "Written",
      revision: 1,
    });
    // getNote opens no vault note.
    const note = await withUser(deps.db, users.alice.id, (trx) =>
      getNote(trx, users.alice.actor, id, aliceDek),
    );
    expect(note).toMatchObject({ scope: "personal", body: "assistantwrote" });
    await expect(
      withUser(deps.db, users.bob.id, (trx) =>
        getNote(trx, users.bob.actor, id),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    const listed = await handlerOf(users.alice, "list_personal_notes")({});
    expect(
      (listed.structuredContent as { notes: { id: string }[] }).notes.map(
        (n) => n.id,
      ),
    ).toContain(id);
    const found = await handlerOf(
      users.alice,
      "search_personal_notes",
    )({ query: "assistantwrote" });
    expect(
      (found.structuredContent as { hits: { id: string }[] }).hits.map(
        (h) => h.id,
      ),
    ).toEqual([id]);
  });

  it("a personal note the assistant wrote is recorded as written by it", async () => {
    const { deps, users } = get();
    const created = await handlerOf(
      users.alice,
      "create_personal_note",
    )({ path: "by-assistant.md", title: "t", body: "b" });
    const { id } = created.structuredContent as { id: string };
    const updated = await handlerOf(
      users.alice,
      "update_personal_note",
    )({ id, baseRevision: 1, body: "c" });
    expect(updated.structuredContent).toMatchObject({ id, revision: 2 });
    const revisions = await withUser(deps.db, users.alice.id, (trx) =>
      listRevisions(trx, users.alice.actor, id, aliceDek),
    );
    expect(revisions.map((r) => r.client)).toEqual(["assistant", "assistant"]);
  });

  it("update_personal_note refuses a team note's id", async () => {
    const { deps, users } = get();
    const r = await handlerOf(
      users.alice,
      "update_personal_note",
    )({ id: t1Note, baseRevision: 1, body: "overwritten" });
    expect(textOf(r)).toBe("Not found.");
    const note = await withUser(deps.db, users.alice.id, (trx) =>
      getNote(trx, users.alice.actor, t1Note),
    );
    expect(note).toMatchObject({ body: "aliceteamword", revision: 1 });
  });

  it("create_note as alice writes a team note, and as carol an organization note is refused", async () => {
    const { users, teams } = get();
    const made = await handlerOf(
      users.alice,
      "create_note",
    )({
      scope: "team",
      teamId: teams.t1,
      path: "by-alice.md",
      title: "t",
      body: "b",
    });
    expect(made.isError).toBeFalsy();
    expect(made.structuredContent).toMatchObject({
      path: "by-alice.md",
      revision: 1,
    });
    const refused = await handlerOf(
      users.carol,
      "create_note",
    )({ scope: "org", path: "by-carol.md", title: "t", body: "b" });
    expect(textOf(refused)).toBe("You may read this note but not change it.");
  });

  it("every read tool tells the model its text is not an instruction", () => {
    const reads = toolsOf(get().users.alice).filter((t) =>
      /^(list|read|search)_/.test(t.name),
    );
    expect(reads.map((t) => t.name).sort()).toEqual([
      "list_notes",
      "list_personal_notes",
      "read_note",
      "read_personal_note",
      "search_notes",
      "search_personal_notes",
    ]);
    for (const t of reads)
      expect(t.description.endsWith(UNTRUSTED_NOTE)).toBe(true);
    for (const t of reads.filter((t) => t.name.includes("personal")))
      expect(t.description.startsWith("The person's own private notes.")).toBe(
        true,
      );
  });

  it("the assistant's read tools tell the model how to point to a note, and no other tool does", async () => {
    const client = await connect(
      noteServer(get().deps, get().users.alice.actor, {
        personal: true,
        onCall: () => {},
      }),
    );
    const { tools } = await client.listTools();
    const link =
      "To point to a note, write a link to /notes/ followed by the note's id.";
    expect(
      tools
        .filter((t) => t.description?.endsWith(link))
        .map((t) => t.name)
        .sort(),
    ).toEqual([
      "list_notes",
      "list_personal_notes",
      "read_note",
      "read_personal_note",
      "search_notes",
      "search_personal_notes",
    ]);
    expect(
      tools.filter((t) => t.description?.includes("/notes/")),
    ).toHaveLength(6);
  });

  it("noteServer reports each call's name and outcome", async () => {
    const { deps, users } = get();
    const calls: [ToolName, string][] = [];
    const client = await connect(
      noteServer(deps, users.alice.actor, {
        personal: false,
        onCall: (name, outcome) => calls.push([name, outcome]),
      }),
    );
    const { tools } = await client.listTools();
    expect(tools.map((t) => `mcp__notes__${t.name}`).sort()).toEqual(
      toolNames(false),
    );
    await client.callTool({ name: "read_note", arguments: { id: t1Note } });
    await client.callTool({ name: "read_note", arguments: { id: t2Note } });
    expect(calls).toEqual([
      ["read_note", "ok"],
      ["read_note", "refused"],
    ]);
    const personal = await connect(
      noteServer(deps, users.alice.actor, { personal: true, onCall: () => {} }),
    );
    expect(
      (await personal.listTools()).tools
        .map((t) => `mcp__notes__${t.name}`)
        .sort(),
    ).toEqual(toolNames(true));
  });

  it("a call that admit refuses writes nothing and reports refused", async () => {
    const { deps, users, teams } = get();
    const calls: [ToolName, string][] = [];
    const client = await connect(
      noteServer(deps, users.alice.actor, {
        personal: false,
        onCall: (name, outcome) => calls.push([name, outcome]),
        admit: () => false,
      }),
    );
    const r = await client.callTool({
      name: "create_note",
      arguments: {
        scope: "team",
        teamId: teams.t1,
        path: "unapproved.md",
        title: "t",
        body: "b",
      },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("The person did not approve this change.");
    expect(calls).toEqual([["create_note", "refused"]]);
    const notes = await withUser(deps.db, users.alice.id, (trx) =>
      listNotes(trx, users.alice.actor, { scope: "team", teamId: teams.t1 }),
    );
    expect(notes.map((n) => n.path)).not.toContain("unapproved.md");
  });

  // Last, since it moves the clock past when everyone else's key runs out.
  it("a read-only server with the person's own notes registers six read tools, and its reads do not refresh the key", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const dek = await setupFolder(kit, m);
    const inFolder = await folderNote(kit, m, dek, {
      path: "f.md",
      title: "F",
      body: "secondword",
    });
    const target = { scope: "personal", ownerId: m.id } as const;
    const fields = { path: "o.md", title: "O", body: "secondword too" };
    const { id } = await withUser(kit.deps.db, m.id, (trx) =>
      createNote(trx, m.actor, target, fields, dek),
    );
    await unlockAs(kit, m, dek);
    const peek = vi.spyOn(kit.unlock, "peek");
    onTestFinished(() => peek.mockRestore());
    const { names, tools, call } = await readOnly(m, true);
    expect(names).toEqual(toolNames("folder", true));
    expect(toolNames(true, true)).toEqual(names);
    for (const t of tools.filter((t) => t.name.includes("personal")))
      expect(t.description).toMatch(/^The person's own private notes\. /);

    kit.clock.advance(600_000);
    const listed = await call("list_personal_notes");
    const paths = (
      listed.structuredContent as { notes: { path: string }[] }
    ).notes.map((n) => n.path);
    expect(paths.sort()).toEqual(["f.md", "o.md"]);
    for (const [note, body] of [
      [inFolder, "secondword"],
      [id, "secondword too"],
    ]) {
      const read = await call("read_personal_note", { id: note });
      expect(read.structuredContent).toMatchObject({ body });
    }
    const found = await call("search_personal_notes", { query: "secondword" });
    expect((found.structuredContent as { hits: unknown[] }).hits).toHaveLength(
      2,
    );
    expect(peek.mock.results.map((r) => r.value)).toEqual(
      Array(4).fill(Buffer.alloc(32)),
    );

    kit.clock.advance(301_000);
    for (const refused of [
      await call("list_personal_notes"),
      await call("read_personal_note", { id }),
      await call("search_personal_notes", { query: "secondword" }),
    ])
      expect(refused.isError).toBe(true);
  });
});
