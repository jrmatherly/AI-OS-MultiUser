import { randomUUID } from "node:crypto";
import dns from "node:dns";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { globalAgent } from "node:https";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import {
  type AssistantConfig,
  ConfigError,
  type Db,
  latestMigration,
  loadConfig,
  openDatabase,
  type RawBuilder,
  sql,
  withSystem,
} from "@aios/core";
import { asBareApp, withOwnerTx } from "@aios/core/testing";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { TURN_HEADER } from "../assistant/meter.js";
import { buildDeps } from "../main.js";
import { TEST_METER_KEY, TEST_MODEL_KEY } from "../testing/assistant.js";
import { certificate } from "../testing/certificate.js";
import {
  auditRows,
  countUsersWithEmail,
  forEachServerEngine,
  type Kit,
  signIn,
} from "../testing/kit.js";
import { startFakeModel } from "../testing/model.js";
import { createApp } from "./app.js";
import { requireFreshSession, requireMember } from "./session.js";

type Signed = { id: string; email: string; password: string; headers: Headers };

const INTERNAL = {
  error: { code: "INTERNAL", message: "Something went wrong" },
};

const assistantConfig: AssistantConfig = {
  sandbox: {
    kind: "openshell",
    gatewayUrl: "http://127.0.0.1:1",
    image: "sandbox:1",
  },
  model: "claude-test",
  modelBaseUrl: "https://models.invalid",
  idleSeconds: 600,
  maxSandboxes: 4,
  turnSeconds: 60,
  personalNotes: false,
  approvalSeconds: 300,
  meterUrl: "http://127.0.0.1:1",
  meterHost: "127.0.0.1",
  meterPort: 0,
};

/** A member made for one test, so the kit's users stay as they are. */
async function newMember(
  kit: Kit,
  name: string,
  role: "member" | "editor" = "member",
): Promise<Signed> {
  const email = `${name}@example.com`;
  const password = `${name}-password-1`;
  const { user } = await kit.auth.api.createUser({
    body: { email, password, name },
  });
  await kit.auth.api.addMember({
    body: { userId: user.id, role, organizationId: kit.organizationId },
  });
  return {
    id: user.id,
    email,
    password,
    headers: await signIn(kit, email, password),
  };
}

/** The request cookie a response's set-cookie headers make. */
const cookieOf = (r: Response) =>
  new Headers({
    cookie: r.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; "),
  });

const codeOf = async (r: Response) =>
  ((await r.json()) as { error: { code: string } }).error.code;

// PGlite has no connection to stall, so this one runs without an engine.
describe("a deployed config with a database that accepts and never answers", () => {
  const held: Socket[] = [];
  const stalled = createServer((s) => held.push(s));
  let db: Db;
  let deps: ReturnType<typeof buildDeps>;
  let answerAfterMs = 0;
  beforeAll(async () => {
    vi.spyOn(dns, "lookup").mockImplementation(((
      _host: string,
      _options: object,
      found: (e: null, addresses: dns.LookupAddress[]) => void,
    ) =>
      setTimeout(
        () => found(null, [{ address: "127.0.0.1", family: 4 }]),
        answerAfterMs,
      )) as never);
    await new Promise<void>((done) => stalled.listen(0, "127.0.0.1", done));
    const address = stalled.address();
    if (address === null || typeof address === "string") throw new Error();
    const url = `postgres://aios_app:x@db.test:${address.port}/aios`;
    const config = loadConfig({
      PUBLIC_URL: "https://localhost:8443",
      DATABASE_URL: url,
      AUTH_DATABASE_URL: url,
      BETTER_AUTH_SECRETS: "1:test-only-secret-not-for-deployment-0123456789",
      PERSONAL_KEY_PEPPER: Buffer.alloc(32).toString("base64"),
    });
    db = await openDatabase(config);
    deps = buildDeps(config, db, () => {});
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    deps.unlock.stop();
    for (const s of held) s.destroy();
    await db.close();
    stalled.close();
  });

  it("readyz answers 503 within the connect timeout", async () => {
    const start = performance.now();
    const r = await createApp(deps).request("/readyz");
    expect(r.status).toBe(503);
    expect(performance.now() - start).toBeLessThan(10_000);
  }, 15_000);

  // glibc's resolver waits 5 seconds before it asks again.
  it("a connection outlasts one lost DNS answer", async () => {
    answerAfterMs = 5_100;
    held.length = 0;
    await createApp(deps).request("/readyz");
    expect(held).toHaveLength(1);
  }, 15_000);
});

forEachServerEngine("http app", (get) => {
  // Test-only routes, mounted before the first request builds the router.
  beforeAll(() => {
    const { app, deps } = get();
    app.get("/api/test/fresh", requireFreshSession(deps), (c) =>
      c.json({ ok: true }),
    );
    app.get("/api/test/cached", requireMember(deps), (c) =>
      c.json({ ok: true }),
    );
    // A route added after createApp, for the password-change hold.
    app.get("/api/test/later", requireMember(deps), (c) =>
      c.json({ ok: true }),
    );
    app.get("/api/test/db-error", async () => {
      await withSystem(deps.db, (trx) =>
        sql`select * from app.no_such_table_marker`.execute(trx),
      );
      return new Response("unreachable");
    });
  });

  it("health endpoints answer 200", async () => {
    const kit = get();
    for (const path of ["/healthz", "/startupz", "/readyz"]) {
      const r = await kit.request(null, "GET", path);
      expect({ path, status: r.status, body: await r.json() }).toEqual({
        path,
        status: 200,
        body: { ok: true },
      });
    }
  });

  it("createApp with webRoot serves that folder", async () => {
    const webRoot = await mkdtemp(join(tmpdir(), "aios-web-"));
    try {
      await writeFile(join(webRoot, "index.html"), "<p>from webRoot</p>");
      const app = createApp(get().deps, { webRoot });
      for (const path of ["/", "/notes/x"]) {
        const r = await app.request(path);
        expect({ path, status: r.status, body: await r.text() }).toEqual({
          path,
          status: 200,
          body: "<p>from webRoot</p>",
        });
      }
    } finally {
      await rm(webRoot, { recursive: true, force: true });
    }
  });

  describe("with a closed database", () => {
    let db: Db;
    // Opening a fresh PGlite is CPU-bound, so it runs under the hook timeout.
    beforeAll(async () => {
      const { config } = get().deps;
      // A PGlite directory is shared per process, so a new one to close.
      db = await openDatabase(
        config.engine === "pglite"
          ? { ...config, pgliteDir: `memory://${randomUUID()}` }
          : config,
      );
      // Kysely skips destroying a PostgreSQL pool it never opened.
      if (config.engine === "postgres") {
        await withSystem(db, (trx) => sql`select 1`.execute(trx));
      }
      await db.close();
    });

    it("readyz is 503 when the database is closed", async () => {
      const r = await createApp({ ...get().deps, db }).request("/readyz");
      expect(r.status).toBe(503);
    });
  });

  it("readyz is 503 while the database lacks the last migration", async () => {
    const kit = get();
    // The session user owns the migrations table on both engines. Local, so PGlite's session role returns after.
    const asTableOwner = (query: RawBuilder<unknown>) =>
      withOwnerTx(kit.deps.db, async (trx) => {
        await sql`set local role none`.execute(trx);
        await query.execute(trx);
      });
    await asTableOwner(
      sql`delete from public.aios_migrations where name = ${latestMigration}`,
    );
    try {
      expect((await kit.request(null, "GET", "/readyz")).status).toBe(503);
    } finally {
      await asTableOwner(
        sql`insert into public.aios_migrations (name) values (${latestMigration})`,
      );
    }
    expect((await kit.request(null, "GET", "/readyz")).status).toBe(200);
  });

  it("the session role is back after the migrations-table test", async () => {
    const { db, config } = get().deps;
    const r = await asBareApp(db, sql<{ u: string }>`select current_user as u`);
    expect(r.rows).toEqual([
      { u: config.engine === "pglite" ? "aios_embedded" : "aios_app" },
    ]);
  });

  it("an anonymous request to /api/me is 401", async () => {
    const r = await get().request(null, "GET", "/api/me");
    expect(r.status).toBe(401);
    expect(await codeOf(r)).toBe("UNAUTHENTICATED");
  });

  it("a signed-in non-member is 403 NOT_A_MEMBER", async () => {
    const kit = get();
    const r = await kit.request(kit.users.mallory, "GET", "/api/me");
    expect(r.status).toBe(403);
    expect(await codeOf(r)).toBe("NOT_A_MEMBER");
  });

  it("requireFreshSession rejects a revoked session that the cookie cache still accepts", async () => {
    const kit = get();
    const dave = await newMember(kit, "dave");
    expect((await kit.request(dave, "GET", "/api/test/fresh")).status).toBe(
      200,
    );
    await kit.auth.api.revokeUserSessions({
      body: { userId: dave.id },
      headers: kit.users.admin.headers,
    });
    expect((await kit.request(dave, "GET", "/api/test/cached")).status).toBe(
      200,
    );
    expect((await kit.request(dave, "GET", "/api/test/fresh")).status).toBe(
      401,
    );
  });

  it("note and search routes reject a revoked session that the cookie cache still accepts", async () => {
    const kit = get();
    const fay = await newMember(kit, "fay");
    expect((await kit.request(fay, "GET", "/api/notes?scope=org")).status).toBe(
      200,
    );
    await kit.auth.api.revokeUserSessions({
      body: { userId: fay.id },
      headers: kit.users.admin.headers,
    });
    expect((await kit.request(fay, "GET", "/api/test/cached")).status).toBe(
      200,
    );
    for (const [method, path, body] of [
      ["GET", "/api/notes?scope=org", undefined],
      ["POST", "/api/search", { q: "x" }],
    ] as const) {
      expect({
        path,
        status: (await kit.request(fay, method, path, body)).status,
      }).toEqual({
        path,
        status: 401,
      });
    }
  });

  it("requireFreshSession rejects a session with impersonatedBy set", async () => {
    const kit = get();
    const ed = await newMember(kit, "ed");
    const session = await kit.auth.api.getSession({ headers: ed.headers });
    if (session === null) throw new Error("test: no session");
    await (await kit.auth.$context).adapter.update({
      model: "session",
      where: [{ field: "id", value: session.session.id }],
      update: { impersonatedBy: kit.users.admin.id },
    });
    expect((await kit.request(ed, "GET", "/api/test/fresh")).status).toBe(401);
  });

  it("a member removed from t1 loses t1 on the next request with the same cookie", async () => {
    const kit = get();
    const erin = await newMember(kit, "erin");
    const admin = kit.users.admin.headers;
    await kit.auth.api.addTeamMember({
      body: { teamId: kit.teams.t1, userId: erin.id },
      headers: admin,
    });
    const teams = async () =>
      (
        (await (await kit.request(erin, "GET", "/api/me")).json()) as {
          teams: { id: string }[];
        }
      ).teams.map((t) => t.id);
    expect(await teams()).toEqual([kit.teams.t1]);
    await kit.auth.api.removeTeamMember({
      body: { teamId: kit.teams.t1, userId: erin.id },
      headers: admin,
    });
    expect(await teams()).toEqual([]);
  });

  it("a user who must change their password is held at 403 PASSWORD_CHANGE_REQUIRED", async () => {
    const kit = get();
    const frank = await newMember(kit, "frank");
    const reset = await kit.request(
      kit.users.admin,
      "POST",
      `/api/admin/users/${frank.id}/reset-password`,
    );
    expect(reset.status).toBe(200);
    expect(reset.headers.get("cache-control")).toBe("no-store");
    const { temporaryPassword } = (await reset.json()) as {
      temporaryPassword: string;
    };
    const held = { headers: await signIn(kit, frank.email, temporaryPassword) };

    const me = await kit.request(held, "GET", "/api/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ mustChangePassword: true });
    for (const path of ["/api/admin/invites", "/api/test/later"]) {
      const r = await kit.request(held, "GET", path);
      expect({ path, status: r.status, code: await codeOf(r) }).toEqual({
        path,
        status: 403,
        code: "PASSWORD_CHANGE_REQUIRED",
      });
    }

    const changed = await kit.request(
      held,
      "POST",
      "/api/auth/change-password",
      {
        currentPassword: temporaryPassword,
        newPassword: "frank-new-password-1",
      },
    );
    expect(changed.status).toBe(200);
    // The change replaced the session. The new cookie's cached session still
    // says the flag is set.
    const freed = { headers: cookieOf(changed) };
    expect((await kit.request(freed, "GET", "/api/test/later")).status).toBe(
      200,
    );
    // A member, no longer held, is told the admin route is not there.
    expect((await kit.request(freed, "GET", "/api/admin/invites")).status).toBe(
      404,
    );
    expect(
      await (await kit.request(freed, "GET", "/api/me")).json(),
    ).toMatchObject({ mustChangePassword: false });
  });

  it("a POST from another origin is refused", async () => {
    const kit = get();
    for (const origin of ["https://evil.example", undefined]) {
      const r = await kit.app.request(
        `${kit.deps.config.publicUrl}/api/admin/invites`,
        {
          method: "POST",
          headers: {
            cookie: kit.users.admin.headers.get("cookie") ?? "",
            "content-type": "application/json",
            ...(origin && { origin }),
          },
          body: JSON.stringify({ email: "evil@example.com", role: "member" }),
        },
      );
      expect({ origin, status: r.status, code: await codeOf(r) }).toEqual({
        origin,
        status: 403,
        code: "BAD_ORIGIN",
      });
    }
  });

  it("the sign-in options list password and each provider", async () => {
    const kit = get();
    const provider = (id: string, label: string) => ({
      id,
      label,
      issuer: `https://${id}.example.com`,
      clientId: "client",
      clientSecret: "secret-not-sent",
      domains: ["example.com"],
      join: "invite" as const,
      defaultRole: "member" as const,
      trusted: false,
    });
    const config = {
      ...kit.deps.config,
      oidcProviders: [
        provider("entra", "Microsoft"),
        provider("kc", "Keycloak"),
      ],
    };
    const r = await createApp({ ...kit.deps, config }).request(
      "/api/sign-in-options",
    );
    expect(await r.json()).toEqual({
      password: true,
      providers: [
        { id: "entra", label: "Microsoft" },
        { id: "kc", label: "Keycloak" },
      ],
      passkey: false,
    });
  });

  it("an administrator creates an invitation over HTTP and a member gets 404", async () => {
    const kit = get();
    const created = await kit.request(
      kit.users.admin,
      "POST",
      "/api/admin/invites",
      {
        email: "http-invitee@example.com",
        role: "member",
      },
    );
    expect(created.status).toBe(201);
    const { id, link } = (await created.json()) as { id: string; link: string };
    expect(link).toBe(`${kit.deps.config.publicUrl}/invite/${id}`);

    const list = await kit.request(
      kit.users.admin,
      "GET",
      "/api/admin/invites",
    );
    const { invites } = (await list.json()) as { invites: { id: string }[] };
    expect(invites.map((i) => i.id)).toContain(id);

    for (const method of ["GET", "POST"]) {
      const body =
        method === "POST"
          ? { email: "by-bob@example.com", role: "member" }
          : undefined;
      const r = await kit.request(
        kit.users.bob,
        method,
        "/api/admin/invites",
        body,
      );
      expect({ method, status: r.status }).toEqual({ method, status: 404 });
    }
  });

  it("inviting the same address twice answers ALREADY_INVITED, and an unknown team TEAM_NOT_FOUND", async () => {
    const kit = get();
    const invite = (body: object) =>
      kit.request(kit.users.admin, "POST", "/api/admin/invites", body);
    const body = { email: "twice@example.com", role: "member" };
    expect((await invite(body)).status).toBe(201);
    const again = await invite(body);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({
      error: {
        code: "ALREADY_INVITED",
        message:
          "This address already has an invitation. Cancel it and invite again for a new link.",
      },
    });
    const noTeam = await invite({
      email: "no-team@example.com",
      role: "member",
      teamId: "no-such-team",
    });
    expect({ status: noTeam.status, code: await codeOf(noTeam) }).toEqual({
      status: 400,
      code: "TEAM_NOT_FOUND",
    });
    const badRole = await invite({
      email: "owner2@example.com",
      role: "owner",
    });
    expect({ status: badRole.status, code: await codeOf(badRole) }).toEqual({
      status: 400,
      code: "INVALID_INPUT",
    });
  });

  it("an invitation is read and accepted over HTTP, and its id stays out of the log", async () => {
    const kit = get();
    const created = await kit.request(
      kit.users.admin,
      "POST",
      "/api/admin/invites",
      {
        email: "accepts@example.com",
        role: "editor",
      },
    );
    const { id } = (await created.json()) as { id: string };
    // The link's page, which the web UI serves.
    await kit.request(null, "GET", `/invite/${id}`);
    const read = await kit.request(null, "GET", `/api/invite/${id}`);
    expect(await read.json()).toEqual({
      email: "accepts@example.com",
      organizationName: "Example",
    });
    const accepted = await kit.request(null, "POST", `/api/invite/${id}`, {
      name: "Accepts",
      password: "accepts-password-1",
    });
    expect(accepted.status).toBe(200);
    const me = await kit.request(
      { headers: cookieOf(accepted) },
      "GET",
      "/api/me",
    );
    expect(await me.json()).toMatchObject({ orgRole: "editor" });
    expect((await kit.request(null, "GET", `/api/invite/${id}`)).status).toBe(
      404,
    );
    expect(kit.log.lines).toContainEqual(
      expect.stringMatching(/^GET \/api\/invite\/:id 404 /),
    );
    expect(kit.log.text()).not.toContain(id);
  });

  it("a team member's audit rows hold no invitation id, and their subject accepts nothing", async () => {
    const kit = get();
    const email = "team-admin-invitee@example.com";
    const created = await kit.request(
      kit.users.admin,
      "POST",
      "/api/admin/invites",
      { email, role: "admin", teamId: kit.teams.t1 },
    );
    const { id } = (await created.json()) as { id: string };
    type Row = {
      seq: number;
      type: string;
      subjectId: string | null;
      data: Record<string, unknown>;
    };
    const rows: Row[] = [];
    let text = "";
    for (let after = 0; ; ) {
      const r = await kit.request(
        kit.users.carol,
        "GET",
        `/api/audit?after=${after}&limit=200`,
      );
      expect(r.status).toBe(200);
      const body = await r.text();
      text += body;
      const page = (JSON.parse(body) as { rows: Row[] }).rows;
      rows.push(...page);
      if (page.length < 200) break;
      after = page[page.length - 1]?.seq ?? 0;
    }
    expect(text).not.toContain(id);
    const row = rows
      .filter(
        (r) =>
          r.type === "invite.created" &&
          r.data.teamId === kit.teams.t1 &&
          r.data.role === "admin",
      )
      .at(-1);
    expect(row?.subjectId).toEqual(expect.any(String));
    const taken = await kit.request(
      null,
      "POST",
      `/api/invite/${row?.subjectId}`,
      { name: "Taker", password: "taker-password-1" },
    );
    expect(taken.status).not.toBe(200);
    expect(await countUsersWithEmail(kit, email)).toBe(0);
  });

  it("the raw Better Auth leave endpoint is 404 and the member stays", async () => {
    const kit = get();
    const leaver = await newMember(kit, "leaver");
    const r = await kit.request(
      leaver,
      "POST",
      "/api/auth/organization/leave",
      { organizationId: kit.organizationId },
    );
    expect(r.status).toBe(404);
    expect(
      await (await kit.auth.$context).adapter.findOne({
        model: "member",
        where: [{ field: "userId", value: leaver.id }],
      }),
    ).not.toBeNull();
  });

  it("the raw Better Auth invite, remove and user administration endpoints are 404", async () => {
    const kit = get();
    const { admin, bob, owner } = kit.users;
    const raw = [
      [
        "POST",
        "/organization/invite-member",
        { email: "raw@example.com", role: "member" },
      ],
      [
        "POST",
        "/organization/remove-member",
        { memberIdOrEmail: bob.memberId },
      ],
      ["POST", "/admin/remove-user", { userId: bob.id }],
      ["GET", "/organization/list-invitations", undefined],
      ["GET", "/organization/get-full-organization", undefined],
      [
        "POST",
        "/admin/update-user",
        { userId: owner.id, data: { email: "taken@example.com" } },
      ],
      [
        "POST",
        "/admin/create-user",
        { email: "made@example.com", password: "made-password-1", name: "M" },
      ],
      ["POST", "/admin/ban-user", { userId: owner.id }],
      ["POST", "/admin/unban-user", { userId: bob.id }],
      ["POST", "/admin/revoke-user-session", { sessionToken: "x" }],
      ["POST", "/admin/revoke-user-sessions", { userId: owner.id }],
      ["GET", "/admin/list-users", undefined],
      ["GET", `/admin/get-user?id=${owner.id}`, undefined],
      ["POST", "/admin/list-user-sessions", { userId: owner.id }],
      ["POST", "/organization/accept-invitation", { invitationId: "x" }],
      ["POST", "/organization/reject-invitation", { invitationId: "x" }],
    ] as const;
    for (const [method, path, body] of raw) {
      // Spellings a router might fold onto the same endpoint.
      for (const spelling of [
        path,
        `${path}/`,
        `/${path}`,
        path.replace("-", "%2D"),
        path.toUpperCase(),
      ]) {
        const r = await kit.request(
          admin,
          method,
          `/api/auth${spelling}`,
          body,
        );
        expect({ spelling, status: r.status }).toEqual({
          spelling,
          status: 404,
        });
      }
    }
    expect(
      await (await kit.auth.$context).adapter.findOne({
        model: "member",
        where: [{ field: "id", value: bob.memberId }],
      }),
    ).not.toBeNull();
  });

  it("an administrator cannot set a password or a global role through Better Auth", async () => {
    const kit = get();
    const { admin, owner } = kit.users;
    const setPassword = await kit.request(
      admin,
      "POST",
      "/api/auth/admin/set-user-password",
      { userId: owner.id, newPassword: "taken-over-password" },
    );
    expect(setPassword.status).toBe(404);
    await expect(
      signIn(kit, owner.email, owner.password),
    ).resolves.toBeDefined();
    const setRole = await kit.request(
      admin,
      "POST",
      "/api/auth/admin/set-role",
      {
        userId: kit.users.bob.id,
        role: "admin",
      },
    );
    expect(setRole.status).toBe(404);
  });

  it("the raw Better Auth team deletion endpoint is 404 and the team still exists", async () => {
    const kit = get();
    const r = await kit.request(
      kit.users.owner,
      "POST",
      "/api/auth/organization/remove-team",
      { teamId: kit.teams.t2 },
    );
    expect(r.status).toBe(404);
    expect(
      await (await kit.auth.$context).adapter.findOne({
        model: "team",
        where: [{ field: "id", value: kit.teams.t2 }],
      }),
    ).not.toBeNull();
  });

  it("an administrator removes a member over HTTP and that member's next request is 401", async () => {
    const kit = get();
    const gina = await newMember(kit, "gina");
    expect((await kit.request(gina, "GET", "/api/me")).status).toBe(200);
    const r = await kit.request(
      kit.users.admin,
      "DELETE",
      `/api/admin/members/${gina.id}`,
    );
    expect(r.status).toBe(204);
    expect((await kit.request(gina, "GET", "/api/me")).status).toBe(401);
  });

  it("an administrator removing the owner is 403 FORBIDDEN", async () => {
    const kit = get();
    const r = await kit.request(
      kit.users.admin,
      "DELETE",
      `/api/admin/members/${kit.users.owner.id}`,
    );
    expect({ status: r.status, code: await codeOf(r) }).toEqual({
      status: 403,
      code: "FORBIDDEN",
    });
  });

  it("a sign-in is audited with its method and no token", async () => {
    const kit = get();
    const { alice } = kit.users;
    const r = await kit.request(null, "POST", "/api/auth/sign-in/email", {
      email: alice.email,
      password: alice.password,
    });
    expect(r.status).toBe(200);
    const { token } = (await r.json()) as { token: string };
    const rows = auditRows(kit, "sign-in").filter(
      (row) => row.actorId === alice.id,
    );
    expect(rows.at(-1)?.data).toEqual({ method: "password" });
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(JSON.stringify(rows)).not.toContain(alice.email);
    expect(kit.log.text()).not.toContain(token);
  });

  it("an unexpected error returns 500 INTERNAL and no database text", async () => {
    const kit = get();
    const r = await kit.request(kit.users.alice, "GET", "/api/test/db-error");
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual(INTERNAL);
    expect(kit.log.text()).not.toContain("no_such_table_marker");
  });

  it("the log records no body", async () => {
    const kit = get();
    const marker = "body-marker-7f3a9c";
    const setup = await kit.request(null, "POST", "/api/setup", {
      token: marker,
      email: `${marker}@example.com`,
      password: `${marker}-password`,
      name: marker,
      organizationName: marker,
    });
    expect(setup.status).toBe(409);
    // A Better Auth error, which its logger reports through deps.log.
    const signInR = await kit.request(null, "POST", "/api/auth/sign-in/email", {
      email: `${marker}@example.com`,
      password: `${marker}-password`,
    });
    expect(signInR.status).toBe(401);
    expect(kit.log.lines).toContainEqual(
      expect.stringMatching(/^better-auth warn: "User not found"$/),
    );
    expect(kit.log.lines).toContainEqual(
      expect.stringMatching(/^POST \/api\/auth\/sign-in\/email 401 \d+ms$/),
    );
    expect(kit.log.text()).not.toContain(marker);
  });

  it("the audit log answers 400 for a bad after or limit, and lists for a member", async () => {
    const kit = get();
    for (const query of [
      "after=-1",
      "after=x",
      "limit=0",
      "limit=201",
      "limit=1.5",
    ]) {
      const r = await kit.request(kit.users.bob, "GET", `/api/audit?${query}`);
      expect({ query, status: r.status }).toEqual({ query, status: 400 });
    }
    const all = await kit.request(kit.users.admin, "GET", "/api/audit?limit=2");
    const { rows } = (await all.json()) as { rows: { seq: number }[] };
    expect(rows.map((row) => row.seq)).toEqual([1, 2]);
    const after = await kit.request(
      kit.users.admin,
      "GET",
      "/api/audit?after=1&limit=1",
    );
    expect(
      ((await after.json()) as { rows: { seq: number }[] }).rows,
    ).toMatchObject([{ seq: 2 }]);
    // A plain member outside every team sees no organization-wide row.
    const bob = await kit.request(kit.users.bob, "GET", "/api/audit");
    expect(bob.status).toBe(200);
  });

  it("verifying the audit chain is for an administrator; anyone else gets 404", async () => {
    const kit = get();
    const ok = await kit.request(kit.users.owner, "GET", "/api/audit/verify");
    expect(await ok.json()).toMatchObject({ ok: true });
    const bob = await kit.request(kit.users.bob, "GET", "/api/audit/verify");
    expect(bob.status).toBe(404);
  });

  it("a session past updateAge still slides: the gates leave its refresh to Better Auth", async () => {
    const kit = get();
    const hal = await newMember(kit, "hal");
    const session = await kit.auth.api.getSession({ headers: hal.headers });
    if (session === null) throw new Error("test: no session");
    // A seven-day session refreshes once a day: this one is a minute past that.
    await (await kit.auth.$context).adapter.update({
      model: "session",
      where: [{ field: "id", value: session.session.id }],
      update: { expiresAt: new Date(Date.now() + 6 * 86_400_000 - 60_000) },
    });
    // The token alone, as once the 60-second cookie cache has lapsed.
    const token = (hal.headers.get("cookie") ?? "")
      .split("; ")
      .filter((c) => c.includes(".session_token="));
    const aged = { headers: new Headers({ cookie: token.join("; ") }) };
    expect((await kit.request(aged, "GET", "/api/me")).status).toBe(200);
    const r = await kit.request(aged, "GET", "/api/auth/get-session");
    expect(
      r.headers.getSetCookie().some((c) => c.includes(".session_token=")),
    ).toBe(true);
  });

  it("a Better Auth log message with a newline is one log line", async () => {
    const kit = get();
    const before = kit.log.lines.length;
    (await kit.auth.$context).logger.error(
      'first\n{"type":"sign-in","actorId":"forged"}',
    );
    const added = kit.log.lines.slice(before).join("\n").split("\n");
    expect(added).toHaveLength(1);
    expect(added[0]).toMatch(/^better-auth error: "first\\n/);
  });

  it("with a mailer present, requestPasswordReset no longer answers RESET_PASSWORD_DISABLED", async () => {
    const kit = get();
    const body = { email: kit.users.bob.email };
    await expect(
      kit.auth.api.requestPasswordReset({ body }),
    ).rejects.toMatchObject({ body: { code: "RESET_PASSWORD_DISABLED" } });
    // main.ts's wiring, with a mail server that refuses; the send is not awaited.
    const deps = buildDeps(
      {
        ...kit.deps.config,
        smtp: { url: "smtp://127.0.0.1:9", from: "aios@example.com" },
      },
      kit.deps.db,
      () => {},
    );
    expect(deps.mail).toBeDefined();
    await expect(
      deps.auth.api.requestPasswordReset({ body }),
    ).resolves.toMatchObject({ status: true });
  });

  it("a password change ends the user's other sessions even when the client asks to keep them, and keeps the caller signed in", async () => {
    const kit = get();
    const ivy = await newMember(kit, "ivy");
    const other = await signIn(kit, ivy.email, ivy.password);
    const sessionOf = (headers: Headers) =>
      kit.auth.api.getSession({
        headers,
        query: { disableCookieCache: true },
      });
    expect(await sessionOf(other)).not.toBeNull();
    const r = await kit.request(ivy, "POST", "/api/auth/change-password", {
      currentPassword: ivy.password,
      newPassword: "ivy-password-2",
      revokeOtherSessions: false,
    });
    expect(r.status).toBe(200);
    expect(await sessionOf(other)).toBeNull();
    const replaced = cookieOf(r);
    expect((await sessionOf(replaced))?.user.id).toBe(ivy.id);
    expect(
      (await kit.request({ headers: replaced }, "GET", "/api/me")).status,
    ).toBe(200);
  });

  it("main.ts's Better Auth drops keys from main.ts's unlock store", async () => {
    const kit = get();
    const deps = buildDeps(kit.deps.config, kit.deps.db, () => {});
    try {
      const gus = await newMember(kit, "gus");
      const session = await deps.auth.api.getSession({ headers: gus.headers });
      if (session === null) throw new Error("test: no session");
      const caller = {
        kind: "session" as const,
        sessionId: session.session.id,
        userId: gus.id,
      };
      deps.unlock.set(caller, Buffer.alloc(32, 1));
      // The store is in memory: only the key bus can drop the key, by user
      // and again as the change ends the session.
      await deps.auth.api.changePassword({
        body: {
          currentPassword: gus.password,
          newPassword: "gus-password-2",
        },
        headers: gus.headers,
      });
      expect(deps.unlock.get(caller)).toBeUndefined();
    } finally {
      deps.unlock.stop();
    }
  });

  it("with the assistant configured buildDeps makes a meter, and without it none", async () => {
    const kit = get();
    const without = buildDeps(kit.deps.config, kit.deps.db, () => {});
    without.unlock.stop();
    expect(without.meter).toBeUndefined();

    const model = await startFakeModel([{ text: "hi" }]);
    const deps = buildDeps(
      {
        ...kit.deps.config,
        assistant: assistantConfig,
        assistantKeys: { model: TEST_MODEL_KEY, meter: TEST_METER_KEY },
      },
      kit.deps.db,
      () => {},
      {
        runtime: { start: () => Promise.reject(new Error("no sandbox")) },
        upstream: model.url,
      },
    );
    try {
      const { meter } = deps;
      if (meter === undefined) throw new Error("buildDeps made no meter");
      expect(deps.assistant).toBeDefined();
      // The test's upstream, the access key and the model key are the ones given.
      const port = await meter.listen(0, "127.0.0.1");
      const turn = meter.open(kit.users.alice.id, () => {});
      const r = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": TEST_METER_KEY,
          [TURN_HEADER]: turn.token,
        },
        body: JSON.stringify({ tools: [{ name: "t" }], messages: [] }),
      });
      await r.text();
      expect(r.status).toBe(200);
      expect(model.requests[0]?.headers["x-api-key"]).toBe(TEST_MODEL_KEY);
    } finally {
      deps.unlock.stop();
      await deps.meter?.close();
      await model.close();
    }
  });

  it("buildDeps makes the runner of scheduled runs when they are on, and a dropped person's keys and a changed access reach it", async () => {
    const kit = get();
    const build = (backgroundRuns?: number) =>
      buildDeps(
        {
          ...kit.deps.config,
          assistant: { ...assistantConfig, backgroundRuns },
          assistantKeys: { model: TEST_MODEL_KEY, meter: TEST_METER_KEY },
        },
        kit.deps.db,
        () => {},
        { runtime: { start: () => Promise.reject(new Error("no sandbox")) } },
      );
    const off = build();
    off.unlock.stop();
    expect(off.background).toBeUndefined();
    const deps = build(1);
    try {
      const { background } = deps;
      if (background === undefined) throw new Error("buildDeps made no runner");
      const keys = vi.spyOn(background, "keysDropped");
      const access = vi.spyOn(background, "accessChanged");
      const caller = {
        kind: "session",
        sessionId: "a-session",
        userId: "someone",
      } as const;
      // Whether the key was there still when the runner was told to look.
      const held: boolean[] = [];
      vi.spyOn(background, "checkKeys").mockImplementation(() => {
        held.push(deps.unlock.has(caller));
      });
      deps.unlock.set(caller, Buffer.alloc(32, 1));
      deps.keyBus.dropUser("someone");
      expect(keys).toHaveBeenCalledExactlyOnceWith("someone");
      deps.unlock.set(caller, Buffer.alloc(32, 1));
      deps.keyBus.dropSession("a-session");
      expect(held).toEqual([false, false]);
      expect(keys).toHaveBeenCalledOnce();
      expect(access).not.toHaveBeenCalled();
      const { bob } = kit.users;
      // To the role he has, so the kit's users stay as they are.
      await deps.auth.api.updateMemberRole({
        body: { memberId: bob.memberId, role: "member" },
        headers: kit.users.owner.headers,
      });
      expect(access).toHaveBeenCalledExactlyOnceWith(bob.id);
    } finally {
      deps.unlock.stop();
      await deps.assistant?.stopAll();
      await deps.background?.stopAll();
    }
  });

  it("ASSISTANT_MODEL_CA is added to Node's own authorities, and a file that is missing or holds no certificate stops the start", async () => {
    const kit = get();
    const dir = await mkdtemp(join(tmpdir(), "model-ca-"));
    const { cert } = certificate(dir, "model");
    // Two in one file, as a company's bundle has.
    const second = await readFile(certificate(dir, "second").cert, "utf8");
    await writeFile(cert, (await readFile(cert, "utf8")) + second);
    // As NODE_EXTRA_CA_CERTS would add one.
    const defaults = getCACertificates("default");
    const extra = await readFile(certificate(dir, "extra").cert, "utf8");
    setDefaultCACertificates([...defaults, extra]);
    onTestFinished(() => setDefaultCACertificates(defaults));
    const build = (modelCa: string) =>
      buildDeps(
        {
          ...kit.deps.config,
          assistant: { ...assistantConfig, modelCa },
          assistantKeys: { model: TEST_MODEL_KEY, meter: TEST_METER_KEY },
        },
        kit.deps.db,
        () => {},
        { runtime: { start: () => Promise.reject(new Error("no sandbox")) } },
      );
    const empty = join(dir, "content-canary");
    await writeFile(empty, "content-canary");
    for (const bad of [join(dir, "no-such-file"), empty]) {
      // The whole message, so neither the path nor the content is in it.
      expect(() => build(bad)).toThrow(
        new ConfigError(
          "ASSISTANT_MODEL_CA cannot be read or holds no certificate",
        ),
      );
    }
    const deps = build(cert);
    const pem = await readFile(cert, "utf8");
    // Read once: the file is gone before the first request.
    await rm(dir, { recursive: true, force: true });
    const connected = vi.spyOn(globalAgent, "createConnection");
    try {
      const { meter } = deps;
      if (meter === undefined) throw new Error("buildDeps made no meter");
      const port = await meter.listen(0, "127.0.0.1");
      const turn = meter.open(kit.users.alice.id, () => {});
      // models.invalid never resolves, so only what the meter offered is seen.
      const r = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
        method: "POST",
        headers: {
          "x-api-key": TEST_METER_KEY,
          [TURN_HEADER]: turn.token,
        },
        body: "{}",
      });
      await r.text();
      expect(r.status).toBe(502);
      expect(connected.mock.calls[0]?.[0]).toMatchObject({
        host: "models.invalid",
        ca: [...getCACertificates("default"), pem],
      });
    } finally {
      connected.mockRestore();
      deps.unlock.stop();
      await deps.meter?.close();
    }
  });

  it("a gateway that is away leaves the server up, and one line in the log", async () => {
    const kit = get();
    const lines: string[] = [];
    const deps = buildDeps(
      {
        ...kit.deps.config,
        assistant: assistantConfig,
        assistantKeys: { model: TEST_MODEL_KEY, meter: TEST_METER_KEY },
      },
      kit.deps.db,
      (l) => lines.push(l),
    );
    try {
      expect((await createApp(deps).request("/healthz")).status).toBe(200);
      await vi.waitFor(() =>
        expect(lines.filter((l) => l.startsWith("assistant:"))).toEqual([
          "assistant: the gateway is not ready: reach (gRPC 14); the next question tries again",
        ]),
      );
    } finally {
      deps.unlock.stop();
      await deps.meter?.close();
    }
  });
});
