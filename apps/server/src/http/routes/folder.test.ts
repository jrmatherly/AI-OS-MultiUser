import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  type AssistantConfig,
  claimNow,
  createSchedule,
  finishRun,
  lockPersonalSpace,
  noticeFacts,
  recordTold,
  withUser,
} from "@aios/core";
import { asOwner, sql } from "@aios/core/testing";
import { expect, it, onTestFinished } from "vitest";
import {
  folderNote,
  forEachServerEngine,
  newMember,
  setupFolder,
  setupPersonal,
  signIn,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../../testing/kit.js";
import { callTool } from "../../testing/mcp.js";
import { connect, testClient } from "../../testing/oauth.js";

const cfg: AssistantConfig = {
  gatewayUrl: "http://127.0.0.1:1",
  image: "sandbox:1",
  model: "claude-test",
  idleSeconds: 600,
  maxSandboxes: 4,
  turnSeconds: 300,
  personalNotes: true,
  modelOperator: "Example",
  approvalSeconds: 300,
  meterUrl: "http://127.0.0.1:1",
  meterHost: "127.0.0.1",
  meterPort: 0,
  backgroundRuns: 2,
};
const factsOf = (c: AssistantConfig) => {
  const facts = noticeFacts(c);
  if (facts === null) throw new Error("no notice");
  return facts;
};
const NOTICE = factsOf(cfg);
const OTHER: AssistantConfig = { ...cfg, modelOperator: "Other" };
const FOLDER = "/api/personal/automation";

type User = Pick<TestUser, "headers"> | null;

forEachServerEngine(
  "the Automation folder's routes",
  (get) => {
    const req = (user: User, method: string, path: string, body?: unknown) =>
      get().request(user, method, path, body);
    /** The status, with the code of a refusal. */
    const said = async (r: Response) => {
      const text = await r.text();
      const code = r.ok ? undefined : JSON.parse(text).error.code;
      return code === undefined ? [r.status] : [r.status, code];
    };
    const answer = async (...args: Parameters<typeof req>) =>
      said(await req(...args));

    const state = async (user: User) => {
      const r = await req(user, "GET", FOLDER);
      expect(r.status).toBe(200);
      return (await r.json()) as { state: string };
    };
    const on = (user: User, version = NOTICE.version) =>
      answer(user, "POST", FOLDER, { version });
    const off = (user: User) => answer(user, "DELETE", FOLDER);
    const move = (user: User, id: string, to: string) =>
      answer(user, "POST", `/api/notes/${id}/move`, { to });
    const write = (user: User, more: object = {}) =>
      req(user, "POST", "/api/notes", {
        scope: "personal",
        path: `${randomUUID()}.md`,
        title: "Title",
        body: "text",
        ...more,
      });
    const made = async (user: User, more: object = {}) => {
      const r = await write(user, more);
      expect(r.status).toBe(201);
      return (await r.json()) as { id: string; automation?: true };
    };
    const list = async (user: User) => {
      const r = await req(user, "GET", "/api/notes?scope=personal");
      return ((await r.json()) as { notes: { id: string }[] }).notes;
    };

    /** Another deployment's settings, until the test ends. */
    const configure = (c: AssistantConfig) => {
      const { config } = get().deps;
      config.assistant = c;
      onTestFinished(() => {
        config.assistant = cfg;
      });
    };
    const { backgroundRuns: _, ...noRuns } = cfg;
    const UNAVAILABLE = [noRuns, { ...cfg, personalNotes: false }];

    /** A new member with an unlocked personal space, and the folder off. */
    const person = async (role: "member" | "admin" = "member") => {
      const m = await newMember(get(), role);
      const { dek } = await setupPersonal(get(), m);
      await unlockAs(get(), m, dek);
      return { ...m, dek };
    };
    /** The same person's other session, which holds no key. */
    const locked = async (m: TestUser) => ({
      headers: await signIn(get(), m.email, m.password),
    });
    const rowsOf = async (type: string, m: TestUser) =>
      (await storedAuditRows(get(), type)).filter((r) => r.actorId === m.id);
    const row = (m: TestUser, data: object = {}) => ({
      actorId: m.id,
      subjectId: m.id,
      data,
    });
    const copies = async (m: TestUser) =>
      (
        await asOwner(
          get().deps.db,
          sql<{ own: string; server: boolean }>`
            select encode(own, 'hex') as own, server is not null as server
            from app.automation_keys where user_id = ${m.id}`,
        )
      ).rows;

    /** The stored answer of a run of `m`'s that read the folder. */
    const folderAnswer = (m: TestUser) => {
      const { deps, clock } = get();
      const pepper = deps.config.personalKeyPepper;
      clock.advance(1);
      const now = clock.now();
      return withUser(deps.db, m.id, async (trx) => {
        const input = {
          name: "Morning brief",
          prompt: "What changed?",
          mail: false,
          at: "07:00",
          days: [1],
          zone: "UTC",
        };
        const s = await createSchedule(trx, pepper, m.id, input, now);
        const { runId } = await claimNow(trx, m.id, s.id, now, randomUUID());
        const end = {
          outcome: "done",
          answer: "Lead.",
          readFolder: true,
        } as const;
        await finishRun(trx, pepper, m.id, runId, end, now);
        return `/api/schedules/runs/${runId}`;
      });
    };

    it("the folder is turned on, holds a note, and is turned off", async () => {
      const m = await person();
      expect(await state(m)).toEqual({
        state: "off",
        empty: true,
        notice: NOTICE,
      });
      expect(await on(m)).toEqual([204]);
      expect(await state(m)).toMatchObject({ state: "on", empty: true });
      expect((await made(m, { automation: true })).automation).toBe(true);
      expect(await state(m)).toMatchObject({ state: "on", empty: false });

      const { id } = await made(m);
      const moved = await req(m, "POST", `/api/notes/${id}/move`, {
        to: "automation",
      });
      expect(moved.status).toBe(200);
      expect(await moved.json()).toMatchObject({
        id,
        body: "text",
        automation: true,
      });
      const out = await req(m, "POST", `/api/notes/${id}/move`, {
        to: "standard",
      });
      expect(await out.json()).not.toHaveProperty("automation");

      expect(await off(m)).toEqual([204]);
      expect(await state(m)).toMatchObject({ state: "off", empty: false });
      const refused = [409, "FOLDER_OFF"];
      expect(await move(m, id, "automation")).toEqual(refused);
      expect(await said(await write(m, { automation: true }))).toEqual(refused);
      expect(await list(m)).toHaveLength(2);
    });

    it("the folder is not there with scheduled runs off, and with personal notes off", async () => {
      for (const c of UNAVAILABLE) {
        const m = await person();
        const { id } = await made(m);
        expect(await on(m)).toEqual([204]);
        configure(c);
        expect(await state(m)).toEqual({
          state: "unavailable",
          empty: true,
          notice: c.personalNotes ? NOTICE : null,
        });
        const gone = [404, "NOT_FOUND"];
        expect(await on(m)).toEqual(gone);
        expect(await move(m, id, "automation")).toEqual(gone);
        expect(await said(await write(m, { automation: true }))).toEqual(gone);
        expect(await list(m)).toHaveLength(1);
        expect((await copies(m))[0]?.server).toBe(true);
        expect(await off(m)).toEqual([204]);
        expect((await copies(m))[0]?.server).toBe(false);
        configure(cfg);
      }
    });

    it("a note that is in the folder then still opens, saves, exports, moves out and is deleted", async () => {
      for (const c of [...UNAVAILABLE, OTHER, cfg]) {
        const m = await person();
        expect(await on(m)).toEqual([204]);
        const ids = [];
        for (const path of ["one.md", "two.md"]) {
          ids.push((await made(m, { path, automation: true })).id);
        }
        const [one, two] = ids as [string, string];
        if (c === cfg) await off(m);
        configure(c);
        expect((await state(m)).state).not.toBe("on");
        expect(await answer(m, "GET", `/api/notes/${one}`)).toEqual([200]);
        const saved = { baseRevision: 1, body: "newer" };
        expect(await answer(m, "PUT", `/api/notes/${one}`, saved)).toEqual([
          200,
        ]);
        const zip = await req(m, "POST", "/api/export", {
          scope: "personal",
          dek: m.dek.toString("base64"),
        });
        expect(zip.status).toBe(200);
        expect(await zip.text()).toContain("one.md");
        expect(await move(m, one, "standard")).toEqual([200]);
        expect(await answer(m, "DELETE", `/api/notes/${two}`)).toEqual([204]);
        expect(await list(m)).toEqual([
          expect.not.objectContaining({ automation: true }),
        ]);
        configure(cfg);
      }
    });

    it("turning it on asks for the notice of now and an unlocked space", async () => {
      const m = await person();
      expect(await on(m, "0".repeat(64))).toEqual([409, "NOTICE_CHANGED"]);
      expect(await answer(m, "POST", FOLDER, {})).toEqual([
        400,
        "INVALID_INPUT",
      ]);
      const { id } = await made(m);
      const other = await locked(m);
      expect(await on(other)).toEqual([423, "PERSONAL_LOCKED"]);
      // Locked comes before off, as it does for any note.
      expect(await move(other, id, "automation")).toEqual([404, "NOT_FOUND"]);
      expect(await said(await write(other, { automation: true }))).toEqual([
        423,
        "PERSONAL_LOCKED",
      ]);
      // A key that a new one has replaced opens nothing, so it is as good as none.
      get().unlock.set(
        { kind: "session", userId: m.id, sessionId: m.actor.sessionId },
        randomBytes(32),
      );
      expect(await on(m)).toEqual([423, "PERSONAL_LOCKED"]);
      expect(await state(m)).toMatchObject({ state: "off" });
      expect(await copies(m)).toEqual([]);
      expect(await rowsOf("assistant.notice", m)).toEqual([]);
      expect(await rowsOf("personal.folder-on", m)).toEqual([]);
      await unlockAs(get(), m, m.dek);
      expect(await on(m)).toEqual([204]);
      expect(await on(other)).toEqual([423, "PERSONAL_LOCKED"]);
    });

    it("a changed notice closes it until the person agrees again, and agreeing keeps the key", async () => {
      const m = await person();
      const { id } = await made(m);
      expect(await on(m)).toEqual([204]);
      const before = await copies(m);
      configure(OTHER);
      const notice = factsOf(OTHER);
      expect(await state(m)).toEqual({ state: "agree", empty: true, notice });
      const refused = [409, "FOLDER_OFF"];
      expect(await move(m, id, "automation")).toEqual(refused);
      expect(await said(await write(m, { automation: true }))).toEqual(refused);
      expect(await state(m)).toMatchObject({ empty: true });
      expect(await on(m)).toEqual([409, "NOTICE_CHANGED"]);
      expect(await on(m, notice.version)).toEqual([204]);
      expect(await state(m)).toMatchObject({ state: "on" });
      expect(await copies(m)).toEqual(before);
      expect(await move(m, id, "automation")).toEqual([200]);
      expect(await rowsOf("personal.folder-on", m)).toHaveLength(1);
      expect(await rowsOf("assistant.notice", m)).toEqual([
        row(m, NOTICE),
        row(m, notice),
      ]);
    });

    it("turning it off works while locked", async () => {
      const m = await person();
      expect(await on(m)).toEqual([204]);
      const other = await locked(m);
      expect(await off(other)).toEqual([204]);
      expect(await state(other)).toMatchObject({ state: "off" });
      expect((await copies(m))[0]?.server).toBe(false);
    });

    it("someone with no personal space reads off and empty, and cannot turn it on", async () => {
      const m = await newMember(get(), "member");
      expect(await state(m)).toMatchObject({ state: "off", empty: true });
      expect(await on(m)).toEqual([409, "PERSONAL_NOT_CONFIGURED"]);
      expect(await off(m)).toEqual([204]);
      expect(await rowsOf("assistant.notice", m)).toEqual([]);
      expect(await rowsOf("personal.folder-off", m)).toEqual([]);
    });

    it("a session alone cannot read the folder", async () => {
      const m = await person();
      expect(await on(m)).toEqual([204]);
      const { id } = await made(m, { automation: true });
      const run = await folderAnswer(m);
      const other = await locked(m);
      // What it learns is this and no more.
      expect(await state(other)).toEqual({
        state: "on",
        empty: false,
        notice: NOTICE,
      });
      const personal = "/api/notes?scope=personal";
      expect(await answer(other, "GET", personal)).toEqual([
        423,
        "PERSONAL_LOCKED",
      ]);
      expect(await answer(other, "GET", `/api/notes/${id}`)).toEqual([
        404,
        "NOT_FOUND",
      ]);
      for (const to of ["automation", "standard"]) {
        expect(await move(other, id, to)).toEqual([404, "NOT_FOUND"]);
      }
      expect(await answer(other, "GET", run)).toEqual([423, "PERSONAL_LOCKED"]);
      await unlockAs(get(), other, m.dek);
      for (const path of [personal, `/api/notes/${id}`, run]) {
        expect(await answer(other, "GET", path)).toEqual([200]);
      }
    });

    it("over plain HTTP the folder's routes are refused, and a note does not move", async () => {
      const m = await person();
      expect(await on(m)).toEqual([204]);
      const { id } = await made(m);
      const { config } = get().deps;
      const { publicUrl } = config;
      config.publicUrl = "http://aios.example.com";
      onTestFinished(() => {
        config.publicUrl = publicUrl;
      });
      const plain = async (method: string, path: string, body?: object) =>
        said(
          await get().app.request(`http://aios.example.com${path}`, {
            method,
            headers: {
              cookie: m.headers.get("cookie") ?? "",
              origin: new URL(publicUrl).origin,
              "content-type": "application/json",
            },
            ...(body && { body: JSON.stringify(body) }),
          }),
        );
      const insecure = [400, "INSECURE_ORIGIN"];
      expect(await plain("GET", FOLDER)).toEqual(insecure);
      expect(await plain("POST", FOLDER, { version: NOTICE.version })).toEqual(
        insecure,
      );
      expect(await plain("DELETE", FOLDER)).toEqual(insecure);
      expect(
        await plain("POST", `/api/notes/${id}/move`, { to: "automation" }),
      ).toEqual([404, "NOT_FOUND"]);
    });

    it("a revoked session that the cookie cache still accepts reaches none of them", async () => {
      const kit = get();
      const m = await person();
      const { id } = await made(m);
      await kit.auth.api.revokeUserSessions({
        body: { userId: m.id },
        headers: kit.users.admin.headers,
      });
      const gone = [401, "UNAUTHENTICATED"];
      expect(await answer(m, "GET", FOLDER)).toEqual(gone);
      expect(await on(m)).toEqual(gone);
      expect(await off(m)).toEqual(gone);
      expect(await move(m, id, "automation")).toEqual(gone);
    });

    it("another person's folder, note and answer are 404", async () => {
      const m = await person();
      expect(await on(m)).toEqual([204]);
      const { id } = await made(m, { automation: true });
      const run = await folderAnswer(m);
      for (const role of ["member", "admin"] as const) {
        const other = await person(role);
        expect(await on(other)).toEqual([204]);
        expect(await list(other)).toEqual([]);
        // Theirs, which is on and empty.
        expect(await state(other)).toMatchObject({ state: "on", empty: true });
        const hidden = [404, "NOT_FOUND"];
        expect(await answer(other, "GET", `${FOLDER}/${m.id}`)).toEqual(hidden);
        expect(await answer(other, "GET", `/api/notes/${id}`)).toEqual(hidden);
        for (const to of ["automation", "standard"]) {
          expect(await move(other, id, to)).toEqual(hidden);
        }
        expect(await answer(other, "GET", run)).toEqual(hidden);
        expect(await off(other)).toEqual([204]);
      }
      expect(await state(m)).toMatchObject({ state: "on", empty: false });
    });

    it("a connector token opens no folder note", async () => {
      const kit = get();
      const m = await person();
      expect(await on(m)).toEqual([204]);
      const { id } = await made(m, { automation: true });
      const { accessToken } = await connect(kit, testClient(kit), m, [
        "notes:org:read",
        "offline_access",
      ]);
      const read = await callTool(kit, accessToken, "read_note", { id });
      expect(read).toMatchObject({ isError: true, text: "Not found." });
      for (const [method, path] of [
        ["GET", FOLDER],
        ["DELETE", FOLDER],
        ["GET", `/api/notes/${id}`],
        ["POST", `/api/notes/${id}/move`],
      ] as const) {
        const r = await kit.app.request(`${kit.deps.config.publicUrl}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${accessToken}`,
            origin: kit.deps.config.publicUrl,
          },
        });
        expect([path, r.status]).toEqual([path, 401]);
      }
    });

    it("only a personal note goes in, by its own id, and nowhere but in or out", async () => {
      const m = await person("admin");
      expect(await on(m)).toEqual([204]);
      for (const more of [
        { scope: "org", automation: true },
        { scope: "team", teamId: get().teams.t1, automation: true },
        { automation: "yes" },
      ]) {
        expect(await said(await write(m, more))).toEqual([
          400,
          "INVALID_INPUT",
        ]);
      }
      const { id } = await made(m, { scope: "org" });
      for (const other of [id, randomUUID(), "x"]) {
        expect(await move(m, other, "automation")).toEqual([404, "NOT_FOUND"]);
      }
      const mine = await made(m);
      expect(await move(m, mine.id, "vault")).toEqual([400, "INVALID_INPUT"]);
    });

    it("on and off are one audit row each, a second press is none, a move is none, agreeing leaves the row the chat leaves, and no row holds a title, a path or a note's id", async () => {
      const kit = get();
      const m = await person();
      const chat = await person();
      const from = kit.log.lines.length;
      for (const press of [on, on]) expect(await press(m)).toEqual([204]);
      const text = {
        path: "path-canary.md",
        title: "title-canary",
        body: "body-canary",
      };
      const { id } = await made(m, { ...text, automation: true });
      const audited = async () =>
        (
          await asOwner(
            kit.deps.db,
            sql<{ row: string }>`select a::text as row from app.audit_log a`,
          )
        ).rows.map((r) => r.row);
      const before = await audited();
      expect(await move(m, id, "standard")).toEqual([200]);
      expect(await move(m, id, "automation")).toEqual([200]);
      expect(await audited()).toEqual(before);
      for (const press of [off, off]) expect(await press(m)).toEqual([204]);
      expect(await move(m, id, "automation")).toEqual([409, "FOLDER_OFF"]);
      expect(await rowsOf("personal.folder-on", m)).toEqual([row(m)]);
      expect(await rowsOf("personal.folder-off", m)).toEqual([row(m)]);

      const { version } = NOTICE;
      expect(
        await answer(chat, "POST", "/api/assistant/notice", { version }),
      ).toEqual([204]);
      expect(await rowsOf("assistant.notice", chat)).toEqual([
        row(chat, NOTICE),
      ]);
      expect(await rowsOf("assistant.notice", m)).toEqual([row(m, NOTICE)]);
      expect(await answer(m, "GET", `/api/notes/${id}`)).toEqual([200]);
      await req(m, "GET", `/notes/${id}/edit`);

      // Agreed to in the chat, so turning the folder on adds no second row.
      expect(await on(chat)).toEqual([204]);
      expect(await rowsOf("assistant.notice", chat)).toHaveLength(1);

      const lines = kit.log.lines.slice(from);
      const all = [...lines, ...(await audited())].join("\n");
      for (const s of [id, "path-canary", "title-canary", "body-canary"]) {
        expect(all).not.toContain(s);
      }
      expect(all).not.toMatch(/\/move|POST \/api\/notes\/|note.moved/);
      for (const path of ["/api/notes/:id", "/notes/:id/edit"]) {
        expect(lines.filter((l) => l.startsWith(`GET ${path} `))).toHaveLength(
          1,
        );
      }
      // Each audit row has its line, so the search above looked at a real log.
      for (const type of ["folder-on", "folder-off"]) {
        expect(
          lines.filter(
            (l) => l.includes(`personal.${type}`) && l.includes(m.id),
          ),
        ).toHaveLength(1);
      }
    });

    it("two presses at once of on or off leave one audit row", async () => {
      const { deps } = get();
      const m = await person();
      const twice = async (press: () => Promise<unknown>) => {
        let both: Promise<unknown[]> | undefined;
        // Held, so both presses are under way before either is through.
        await withUser(deps.db, m.id, async (trx) => {
          await lockPersonalSpace(trx, m.id);
          both = Promise.all([press(), press()]);
          await delay(300);
        });
        expect(await both).toEqual([[204], [204]]);
      };
      await twice(() => on(m));
      expect(await rowsOf("personal.folder-on", m)).toHaveLength(1);
      expect(await rowsOf("assistant.notice", m)).toHaveLength(1);
      await twice(() => off(m));
      expect(await rowsOf("personal.folder-off", m)).toHaveLength(1);
    });

    it("turning it on is one transaction: when its last row fails, no key, agreement, audit row or log line is left", async () => {
      const kit = get();
      const m = await person();
      const { db } = kit.deps;
      await asOwner(
        db,
        sql`alter table app.audit_log add constraint test_no_on
          check (type <> 'personal.folder-on') not valid`,
      );
      const from = kit.log.lines.length;
      try {
        expect(await on(m)).toEqual([500, "INTERNAL"]);
      } finally {
        await asOwner(
          db,
          sql`alter table app.audit_log drop constraint test_no_on`,
        );
      }
      expect(await copies(m)).toEqual([]);
      const agreed = await asOwner(
        db,
        sql`select 1 from app.assistant_notices where user_id = ${m.id}`,
      );
      expect(agreed.rows).toEqual([]);
      expect(await rowsOf("assistant.notice", m)).toEqual([]);
      expect(kit.log.lines.slice(from).join("\n")).not.toContain(m.id);
    });

    it("the schedules say how the folder stands", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const folder = async () => {
        const r = await req(m, "GET", "/api/schedules");
        expect(r.status).toBe(200);
        return ((await r.json()) as { folder: object }).folder;
      };
      expect(await folder()).toEqual({ state: "off", empty: true });
      const dek = await setupFolder(kit, m);
      expect(await folder()).toEqual({ state: "agree", empty: true });
      await withUser(kit.deps.db, m.id, (trx) => recordTold(trx, m.id, NOTICE));
      await folderNote(kit, m, dek, { path: "a.md", title: "A", body: "a" });
      expect(await folder()).toEqual({ state: "on", empty: false });
      configure({ ...cfg, personalNotes: false });
      expect(await folder()).toEqual({ state: "unavailable", empty: false });
    });
  },
  {
    config: { assistant: cfg },
    // Nothing here starts a run.
    assistantRuntime: {
      start: () => Promise.reject(new Error("no sandbox here")),
    },
  },
);
