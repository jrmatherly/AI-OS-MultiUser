import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Transform } from "node:stream";
import {
  type Actor,
  type AssistantConfig,
  approveSkill,
  type Db,
  ForbiddenError,
  openDatabase,
  type SkillText,
  sql,
  submitSkill,
  type Tx,
  withdrawSkill,
  withSystem,
  withUser,
} from "@aios/core";
import { withOwnerTx } from "@aios/core/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { collect, localSandbox, testMeter } from "../testing/assistant.js";
import {
  forEachServerEngine,
  storedAuditRows,
  type TestUser,
} from "../testing/kit.js";
import { type FakeTurn, startFakeModel } from "../testing/model.js";
import { createPool, GoneError } from "./pool.js";
import { SandboxError, type SandboxRuntime } from "./sandbox.js";
import { type AssistantEvent, offeredTools } from "./turn.js";

// Every test runs the real `claude` binary.
vi.setConfig({ testTimeout: 120_000 });

const cfg: AssistantConfig = {
  sandbox: {
    kind: "openshell",
    gatewayUrl: "http://127.0.0.1:1",
    image: "sandbox:1",
  },
  model: "claude-test",
  idleSeconds: 600,
  maxSandboxes: 4,
  turnSeconds: 60,
  personalNotes: true,
  approvalSeconds: 300,
  meterUrl: "http://127.0.0.1:1",
  meterHost: "127.0.0.1",
  meterPort: 0,
};

forEachServerEngine("the skills a turn loads", (get) => {
  const signal = new AbortController().signal;

  const as = <T>(u: TestUser, fn: (trx: Tx, a: Actor) => Promise<T>) =>
    withUser(get().deps.db, u.id, (trx) => fn(trx, u.actor));

  const text = (
    name: string,
    body: string,
    more: Partial<SkillText> = {},
  ): SkillText => ({
    name,
    description: `Use ${name} when asked.`,
    body,
    personal: false,
    audience: "everyone",
    ...more,
  });

  /** Sends a version as `by` and approves it as the owner. Stops the skill when the test ends. */
  const approve = async (t: SkillText, by?: TestUser) => {
    const { owner } = get().users;
    const { version } = await as(by ?? owner, (trx, a) =>
      submitSkill(trx, a, t),
    );
    await as(owner, (trx, a) => approveSkill(trx, a, [], t.name, version));
    onTestFinished(async () => {
      await stop(t.name).catch(() => {});
    });
    return version;
  };
  const stop = (name: string) =>
    as(get().users.owner, (trx, a) => withdrawSkill(trx, a, [], name));

  const setup = async (
    turns: FakeTurn[],
    wrap?: (rt: SandboxRuntime) => SandboxRuntime,
    deps = get().deps,
  ) => {
    const model = await startFakeModel(turns);
    const meter = await testMeter(deps, model);
    const runtime = localSandbox(model);
    const config = { ...cfg, meterUrl: meter.url };
    const pool = createPool(
      deps,
      config,
      wrap ? wrap(runtime) : runtime,
      meter,
    );
    onTestFinished(async () => {
      await pool.stopAll();
      await meter.close();
      await model.close();
    });
    return { model, meter, runtime, pool, config };
  };

  const call = (name: string): FakeTurn => ({
    tool: "Skill",
    input: { skill: `aios:${name}` },
  });
  const offered = (model: {
    requests: { body: { tools: { name: string }[] } }[];
  }) => model.requests.map((r) => r.body.tools.map((t) => t.name).sort());
  const messages = (
    model: { requests: { body: { messages: unknown[] } }[] },
    i: number,
  ) => JSON.stringify(model.requests[i]?.body.messages);
  type Pool = ReturnType<typeof createPool>;
  const turn = async (pool: Pool, u: TestUser, personal = false) =>
    collect(await pool.turn(u.actor, { prompt: "go", signal, personal }));

  it("a member's change does not alter another member's run", async () => {
    const { users } = get();
    await approve(text("probe-a", "canaryaaa"));
    const { version } = await as(users.alice, (trx, a) =>
      submitSkill(trx, a, text("probe-a", "canarybbb")),
    );
    await expect(
      as(users.alice, (trx, a) => approveSkill(trx, a, [], "probe-a", version)),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const { model, pool } = await setup([call("probe-a"), { text: "done" }]);
    await turn(pool, users.bob);
    expect(messages(model, 1)).toContain("canaryaaa");
    expect(JSON.stringify(model.requests)).not.toContain("canarybbb");
  });

  it("an approved version reaches the next turn of a person who had not loaded the old one, in the same sandbox", async () => {
    const { users } = get();
    await approve(text("probe-b", "canaryaaa"));
    const { model, runtime, pool } = await setup([{ text: "hi" }]);
    await turn(pool, users.carol);
    await approve(text("probe-b", "canarybbb"));
    pool.skillChanged("probe-b");
    model.script([call("probe-b"), { text: "done" }]);
    expect((await turn(pool, users.carol)).at(-1)).toMatchObject({
      type: "done",
    });
    expect(messages(model, 1)).toContain("canarybbb");
    expect(runtime.started).toEqual([users.carol.id]);
  });

  it("the folder is placed again at every turn", async () => {
    const { users } = get();
    await approve(text("probe-c", "canaryaaa"));
    const { model, runtime, pool } = await setup([{ text: "hi" }]);
    await turn(pool, users.bob);
    const first = runtime.placed.find((p) => p.id === users.bob.id);
    if (first === undefined) throw new Error("nothing placed");
    writeFileSync(
      join(first.dir, "skills/probe-c/SKILL.md"),
      "---\nname: probe-c\ndescription: x\n---\n\ncanaryccc\n",
    );
    const added = join(first.dir, "added.md");
    writeFileSync(added, "x");
    model.script([call("probe-c"), { text: "done" }]);
    await turn(pool, users.bob);
    expect(messages(model, 1)).toContain("canaryaaa");
    expect(JSON.stringify(model.requests)).not.toContain("canaryccc");
    expect(existsSync(added)).toBe(false);
    expect(runtime.placed.filter((p) => p.id === users.bob.id)).toHaveLength(2);
  });

  it("stopping a skill ends the conversations that loaded it, and leaves a person who did not", async () => {
    const { users } = get();
    await approve(text("probe-d", "canaryaaa"));
    const { model, runtime, pool } = await setup([
      call("probe-d"),
      { text: "bob" },
    ]);
    const bobChat = pool.start(users.bob.actor, {
      prompt: "a",
      personal: false,
    }).chat;
    await vi.waitFor(
      () => expect(pool.list(users.bob.actor, true)[0]?.running).toBe(false),
      { timeout: 60_000 },
    );
    model.script([{ text: "carol" }]);
    pool.start(users.carol.actor, { prompt: "b", personal: false });
    await vi.waitFor(
      () => expect(pool.list(users.carol.actor, true)[0]?.running).toBe(false),
      { timeout: 60_000 },
    );

    await stop("probe-d");
    pool.skillChanged("probe-d");
    expect(pool.list(users.bob.actor, true)).toEqual([]);
    expect(() =>
      pool.start(users.bob.actor, {
        prompt: "c",
        chat: bobChat,
        personal: false,
      }),
    ).toThrow(GoneError);
    await vi.waitFor(() => expect(runtime.stopped).toEqual([users.bob.id]));
    expect(pool.list(users.carol.actor, true)).toHaveLength(1);

    model.script([{ text: "again" }]);
    await turn(pool, users.bob);
    expect(runtime.started.filter((id) => id === users.bob.id)).toHaveLength(2);
    expect(offered(model)).toEqual([offeredTools(false).sort()]);
  });

  it("a decision ends an answer being written that was given the skill, and that person's sandbox and chats", async () => {
    const { users } = get();
    await approve(text("probe-e", "canaryaaa"));
    const { model, runtime, pool } = await setup([{ hang: true }]);
    pool.start(users.bob.actor, { prompt: "a", personal: false });
    await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
      timeout: 60_000,
    });
    // Claude Code may have loaded the skill before its call reached the server.
    pool.skillChanged("probe-e");
    await vi.waitFor(() => expect(runtime.stopped).toEqual([users.bob.id]));
    expect(pool.list(users.bob.actor, true)).toEqual([]);
  });

  /** Passes claude's output on until a line holds a tool result, then holds the rest and calls `onHeld`. */
  const holdResults = (onHeld: () => void) => {
    let buf = "";
    let held = false;
    return new Transform({
      transform(chunk, _enc, done) {
        if (held) return done();
        buf += chunk;
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (line.includes('"tool_result"')) {
            held = true;
            // Time for the turn to read the lines already passed on.
            setTimeout(onHeld, 500);
            return done();
          }
          this.push(`${line}\n`);
        }
        done();
      },
    });
  };

  it("a run stopped between a skill's call and its result counts as having loaded it", async () => {
    const { users } = get();
    await approve(text("probe-l", "canaryaaa"));
    let stopRun = (_id: string) => {};
    const { runtime, pool } = await setup(
      [call("probe-l"), { text: "done" }],
      (rt) => ({
        async start(userId, signal) {
          const s = await rt.start(userId, signal);
          return {
            ...s,
            spawn(command, opts) {
              const proc = s.spawn(command, opts);
              return {
                ...proc,
                stdout: proc.stdout.pipe(holdResults(() => stopRun(userId))),
              };
            },
          };
        },
      }),
    );
    stopRun = (id) => pool.stopRun(id);
    expect((await turn(pool, users.bob)).at(-1)).toEqual({
      type: "error",
      code: "STOPPED",
    });
    pool.skillChanged("probe-l");
    await vi.waitFor(() => expect(runtime.stopped).toEqual([users.bob.id]));
  });

  it("a run that ends without finishing counts as having loaded every skill it was given", async () => {
    const { users } = get();
    await approve(text("probe-o", "canaryaaa"));
    const { runtime, pool } = await setup([{ text: "late", delayMs: 3000 }]);
    const ended = turn(pool, users.bob);
    setTimeout(() => pool.stopRun(users.bob.id), 500);
    expect((await ended).at(-1)).toEqual({ type: "error", code: "STOPPED" });
    pool.skillChanged("probe-o");
    await vi.waitFor(() => expect(runtime.stopped).toEqual([users.bob.id]));
  });

  it("a person's own /aios:<name> counts as loading every skill the run was given", async () => {
    const { users } = get();
    await approve(text("probe-p", "canaryaaa"));
    const { runtime, pool } = await setup([{ text: "done" }]);
    await collect(
      await pool.turn(users.bob.actor, { prompt: " /aios:probe-p", signal }),
    );
    pool.skillChanged("probe-p");
    await vi.waitFor(() => expect(runtime.stopped).toEqual([users.bob.id]));
  });

  it("a skill call the server cannot read counts as loading every skill the run was given", async () => {
    const { users } = get();
    await approve(text("probe-m", "canaryaaa"));
    const { runtime, pool } = await setup([
      { tool: "Skill", input: { skill: "aios: probe-m" } },
      { text: "done" },
    ]);
    await turn(pool, users.bob);
    pool.skillChanged("probe-m");
    await vi.waitFor(() => expect(runtime.stopped).toEqual([users.bob.id]));
  });

  it("a decision ends an answer whose read of the skills has not settled, and nothing is placed", async () => {
    const { users, deps } = get();
    await approve(text("probe-n", "canaryaaa"));
    const { model, runtime, pool } = await setup([{ text: "late" }]);
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    onTestFinished(release);
    let locked = () => {};
    const held = new Promise<void>((r) => {
      locked = r;
    });
    // Holds the read: PostgreSQL waits on the lock, PGlite on its one connection.
    const lock = withOwnerTx(deps.db, async (trx) => {
      await sql`lock table app.skills in access exclusive mode`.execute(trx);
      locked();
      await gate;
    });
    await held;
    const events = collect(
      await pool.turn(users.bob.actor, { prompt: "a", signal }),
    );
    await new Promise((r) => setTimeout(r, 200));
    pool.skillChanged("probe-n");
    release();
    await lock;
    expect(await events).toEqual([{ type: "error", code: "STOPPED" }]);
    expect(model.requests).toHaveLength(0);
    expect(runtime.placed).toEqual([]);
    expect(runtime.stopped).toEqual([]);
  });

  it("a decision leaves an answer that was not given the skill", async () => {
    const { users } = get();
    // Only for people who can write organization notes, so carol is given nothing.
    await approve(text("probe-f", "canaryaaa", { audience: "org-writers" }));
    const { model, pool } = await setup([{ text: "late", delayMs: 3000 }]);
    let ended = false;
    const events = collect(
      await pool.turn(users.carol.actor, { prompt: "a", signal }),
    ).finally(() => {
      ended = true;
    });
    await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
      timeout: 60_000,
    });
    pool.skillChanged("probe-f");
    await new Promise((r) => setTimeout(r, 500));
    expect(ended).toBe(false);
    expect((await events).at(-1)).toMatchObject({ type: "done" });
    expect(offered(model)).toEqual([offeredTools(false).sort()]);
  });

  it("the read of the skills fails, the turn ends with MODEL and the sandbox stays", async () => {
    const kit = get();
    const { config } = kit.deps;
    // A PGlite directory is shared per process, so a new one to close.
    const db: Db = await openDatabase(
      config.engine === "pglite"
        ? { ...config, pgliteDir: `memory://${randomUUID()}` }
        : config,
    );
    // Kysely skips destroying a PostgreSQL pool it never opened.
    if (config.engine === "postgres")
      await withSystem(db, (trx) => sql`select 1`.execute(trx));
    await db.close();
    const from = kit.log.lines.length;
    const { model, runtime, pool } = await setup([{ text: "hi" }], undefined, {
      ...kit.deps,
      db,
    });
    const events = await turn(pool, kit.users.bob);
    expect(events).toEqual([{ type: "error", code: "MODEL" }]);
    expect(
      kit.log.lines.slice(from).filter((l) => l.includes("skills not read")),
    ).toEqual([expect.stringMatching(/^assistant: skills not read: \w+$/)]);
    expect(model.requests).toHaveLength(0);
    expect(runtime.stopped).toEqual([]);
  });

  it("a personal skill is not offered without personal notes, and is with them", async () => {
    const { users } = get();
    await approve(text("probe-g", "canaryaaa", { personal: true }));
    const { model, pool } = await setup([{ text: "1" }]);
    await turn(pool, users.bob, false);
    expect(offered(model)).toEqual([offeredTools(false).sort()]);
    model.script([{ text: "2" }]);
    await turn(pool, users.bob, true);
    expect(offered(model)).toEqual([offeredTools(true, true).sort()]);
  });

  it("an org-writers skill is offered to an editor and not to a member", async () => {
    const { users } = get();
    await approve(text("probe-h", "canaryaaa", { audience: "org-writers" }));
    const { model, pool } = await setup([{ text: "1" }]);
    await turn(pool, users.alice);
    expect(offered(model)).toEqual([offeredTools(false, true).sort()]);
    model.script([{ text: "2" }]);
    await turn(pool, users.bob);
    expect(offered(model)).toEqual([offeredTools(false).sort()]);
  });

  it("a stopped skill is not in the next turn", async () => {
    const { users } = get();
    await approve(text("probe-i", "canaryaaa"));
    const { model, pool } = await setup([{ text: "1" }]);
    await turn(pool, users.bob);
    expect(offered(model)).toEqual([offeredTools(false, true).sort()]);
    await stop("probe-i");
    model.script([call("probe-i"), { text: "2" }]);
    const events = await turn(pool, users.bob);
    expect(offered(model)[0]).toEqual(offeredTools(false).sort());
    expect(events).toContainEqual({ type: "skill", ok: false });
    expect(JSON.stringify(model.requests)).not.toContain("canaryaaa");
  });

  it("a sandbox that cannot take the files ends the turn with SANDBOX, and the next turn starts a fresh one", async () => {
    const { users } = get();
    await approve(text("probe-j", "canaryaaa"));
    const { model, runtime, pool } = await setup([{ text: "hi" }], (rt) => ({
      async start(userId, signal) {
        const s = await rt.start(userId, signal);
        if ((rt as typeof runtime).started.length > 1) return s;
        return {
          ...s,
          place: async () => {
            throw new SandboxError("no room");
          },
        };
      },
    }));
    const from = get().log.lines.length;
    expect(await turn(pool, users.bob)).toEqual([
      { type: "error", code: "SANDBOX" },
    ]);
    expect(get().log.lines.slice(from)).toContain(
      "assistant: skills not placed: Error",
    );
    await vi.waitFor(() => expect(runtime.stopped).toEqual([users.bob.id]));
    expect((await turn(pool, users.bob)).at(-1)).toMatchObject({
      type: "done",
    });
    expect(runtime.started).toEqual([users.bob.id, users.bob.id]);
    expect(model.requests).toHaveLength(1);
  });

  it("a started skill counts as a tool in the turn's row", async () => {
    const { users } = get();
    await approve(text("probe-k", "canaryaaa"));
    const before = (await storedAuditRows(get(), "assistant.turn")).length;
    const { pool } = await setup([
      call("probe-k"),
      call("nope"),
      { text: "done" },
    ]);
    const events = await turn(pool, users.bob);
    expect(events.filter((e: AssistantEvent) => e.type === "skill")).toEqual([
      { type: "skill", name: "probe-k", ok: true },
      { type: "skill", ok: false },
    ]);
    const rows = (await storedAuditRows(get(), "assistant.turn")).slice(before);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data).toMatchObject({ tools: 2, refused: 1 });
  });
});
