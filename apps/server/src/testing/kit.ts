import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  type Actor,
  type Caller,
  type Config,
  claimNow,
  createAuditSink,
  createNote,
  createSchedule,
  createUnlockStore,
  finishRun,
  type KeyBus,
  migrate,
  openDatabase,
  sealVerifier,
  sql,
  turnFolderOn,
  type UnlockStore,
  withSystem,
  withUser,
} from "@aios/core";
import {
  asOwner,
  type EngineCtx,
  forEachEngine,
  sql as ownerSql,
} from "@aios/core/testing";
import type { User } from "better-auth";
import type { Hono } from "hono";
import { afterAll, beforeAll, expect } from "vitest";
import { createBackground } from "../assistant/background.js";
import {
  createPool,
  revokeAssistant,
  withAssistant,
} from "../assistant/pool.js";
import type { SandboxRuntime } from "../assistant/sandbox.js";
import { type Auth, createAuth } from "../auth/auth.js";
import type { Mailer } from "../auth/mail.js";
import type { ServerDeps } from "../deps.js";
import { createApp } from "../http/app.js";
import { callerOf as sessionCaller } from "../http/routes/personal.js";
import type { AppEnv } from "../http/session.js";
import { authMigrationsFor } from "../migrate-all.js";
import { droppedBetas, testMeter } from "./assistant.js";

export type { FakeTurn } from "./model.js";

export type TestUser = {
  id: string;
  email: string;
  password: string;
  headers: Headers;
  actor: Actor;
  memberId: string;
};

/** A signed-in user with no member row, so no org role for an `Actor`. */
export type NonMemberUser = Omit<TestUser, "actor" | "memberId"> & {
  actor: Omit<Actor, "orgRole"> & { orgRole: null };
  memberId: null;
};

export type FakeClock = { now(): number; advance(ms: number): void };

export type Kit = {
  deps: ServerDeps;
  auth: Auth;
  users: {
    owner: TestUser;
    admin: TestUser;
    alice: TestUser;
    bob: TestUser;
    carol: TestUser;
    mallory: NonMemberUser;
  };
  teams: { t1: string; t2: string };
  organizationId: string;
  /** Feeds `deps.now` and the attempt counters. Better Auth and audit timestamps use the real clock. */
  clock: FakeClock;
  log: { lines: string[]; text(): string };
  /** Records each drop, then passes it to `unlock`. */
  keyBus: KeyBus & { droppedSessions: string[]; droppedUsers: string[] };
  /** The real store, on `clock`. */
  unlock: UnlockStore;
  app: Hono<AppEnv>;
  /** Through `app`, with the user's cookies and a same-origin `Origin`; `null` sends none. */
  request(
    user: Pick<TestUser, "headers"> | null,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response>;
  /** Client metadata documents by URL, which the server fetches from here instead of the network. */
  clientDocs: Map<string, object>;
  /** Wired to nothing without `withMail: true`, so an empty `sent` proves nothing then. */
  mail: Mailer & {
    sent: { to: string; subject: string; text: string }[];
    /** The next `send` rejects, once. */
    failNext(): void;
  };
};

type Overrides = {
  config?: Partial<Config>;
  withMail?: boolean;
  /** With `config.assistant`, the kit builds `deps.assistant` and `deps.meter` on it, and `deps.background` when `backgroundRuns` is set. */
  assistantRuntime?: SandboxRuntime;
  /** The address the kit's own meter forwards to. Without it the kit's meter forwards to a closed port, which suits a kit whose pool runs no turn. */
  assistantUpstream?: string;
};

// The schema Better Auth migrates depends on these fields, not on the engine.
export const schemaConfig: Config = {
  publicUrl: "http://localhost:8787",
  engine: "pglite",
  authSecrets: "1:test-only-secret-not-for-deployment-0123456789",
  passwordLogin: true,
  oidcProviders: [],
  samlProviders: [],
  personalKeyPepper: Buffer.alloc(32),
  personalIdleSeconds: 900,
  clientIpHeader: "x-real-ip",
  clientIpTrustedProxies: [],
  oauthClientHosts: ["client.test"],
  oauthClients: [],
  desktopSignIn: true,
  passkeys: false,
  vault: true,
  recovery: { mode: "codes", modeSet: false, threshold: 2, custodians: [] },
};

// Fourteen characters each.
const PASSWORDS = {
  owner: "owner-secret-1",
  admin: "admin-secret-1",
  alice: "alice-secret-1",
  bob: "bob-secret-123",
  carol: "carol-secret-1",
  mallory: "mallory-secret",
} as const;

const ORG_ROLES = ["owner", "admin", "editor", "member"] as const;

const adapterOf = async (auth: Auth) => (await auth.$context).adapter;

async function signInWith(
  auth: Auth,
  email: string,
  password: string,
): Promise<Headers> {
  const r = await auth.api.signInEmail({
    body: { email, password },
    asResponse: true,
  });
  if (r.status !== 200) throw new Error(`sign-in failed: ${r.status}`);
  const cookie = r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return new Headers({ cookie });
}

/** A second, independent session for `email`. */
export function signIn(
  kit: Kit,
  email: string,
  password: string,
): Promise<Headers> {
  return signInWith(kit.auth, email, password);
}

export type BareDeps = Pick<
  Kit,
  | "deps"
  | "auth"
  | "clock"
  | "log"
  | "keyBus"
  | "unlock"
  | "mail"
  | "clientDocs"
>;

/** `ServerDeps` with a recording log, a fake clock and a key bus, and no users or organization. */
export function makeBareDeps(
  ctx: EngineCtx,
  overrides: Overrides = {},
): BareDeps {
  const config = { ...ctx.config, ...overrides.config };
  const lines: string[] = [];
  const log = (line: string) => {
    lines.push(line);
  };

  let time = Date.now();
  const clock: FakeClock = {
    now: () => time,
    advance: (ms) => {
      time += ms;
    },
  };

  const unlock = createUnlockStore({
    idleSeconds: config.personalIdleSeconds,
    now: clock.now,
  });
  const droppedSessions: string[] = [];
  const droppedUsers: string[] = [];
  const keyBus: Kit["keyBus"] = {
    droppedSessions,
    droppedUsers,
    dropSession: (id) => {
      droppedSessions.push(id);
      unlock.dropSession(id);
    },
    dropUser: (id) => {
      droppedUsers.push(id);
      unlock.dropUser(id);
    },
  };

  const sent: Kit["mail"]["sent"] = [];
  let failing = false;
  const mail: Kit["mail"] = {
    sent,
    failNext: () => {
      failing = true;
    },
    send: async (msg) => {
      if (failing) {
        failing = false;
        throw new Error("mail: failNext");
      }
      sent.push(msg);
    },
  };

  const clientDocs: Kit["clientDocs"] = new Map();
  const fetchClientMetadata = async (input: Request | string | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    const doc = clientDocs.get(url);
    if (doc === undefined) {
      throw Object.assign(
        new Error(`getaddrinfo ENOTFOUND ${new URL(url).hostname}`),
        {
          code: "ENOTFOUND",
        },
      );
    }
    return Response.json(doc);
  };

  const audit = createAuditSink(ctx.db, log);
  const withMail = overrides.withMail === true ? { mail } : {};
  const bus = withAssistant(keyBus, () => deps);
  const auth = createAuth({
    config,
    db: ctx.db,
    keyBus: bus,
    audit,
    log,
    now: clock.now,
    fetchClientMetadata,
    onAccessChange: revokeAssistant(() => deps),
    ...withMail,
  });
  const deps: ServerDeps = {
    config,
    db: ctx.db,
    auth,
    keyBus: bus,
    unlock,
    audit,
    ...withMail,
    // None, so every turn but a skill test's has no skill.
    skills: [],
    now: clock.now,
    log,
  };
  return {
    deps,
    auth,
    clock,
    log: { lines, text: () => lines.join("\n") },
    keyBus,
    unlock,
    mail,
    clientDocs,
  };
}

export async function makeKit(
  ctx: EngineCtx,
  overrides: Overrides = {},
): Promise<Kit> {
  const bare = makeBareDeps(ctx, overrides);
  const { auth } = bare;
  const { assistant } = bare.deps.config;
  if (assistant !== undefined && overrides.assistantRuntime) {
    const meter = await testMeter(bare.deps, {
      url: overrides.assistantUpstream ?? "http://127.0.0.1:1",
    });
    bare.deps.meter = meter;
    const cfg = { ...assistant, meterUrl: meter.url };
    const runtime = overrides.assistantRuntime;
    bare.deps.assistant = createPool(bare.deps, cfg, runtime, meter);
    if (cfg.backgroundRuns)
      bare.deps.background = createBackground(bare.deps, cfg, runtime, meter);
  }

  const names = Object.keys(PASSWORDS) as (keyof typeof PASSWORDS)[];
  const created = await Promise.all(
    names.map(async (name) => {
      const { user } = await auth.api.createUser({
        body: {
          email: `${name}@example.com`,
          password: PASSWORDS[name],
          name,
          role: name === "owner" || name === "admin" ? "admin" : undefined,
        },
      });
      return [name, user.id] as const;
    }),
  );
  const ids = Object.fromEntries(created) as Record<
    keyof typeof PASSWORDS,
    string
  >;

  // Organization creation is always closed to session callers; this server-side call is how bootstrap makes it.
  const org = await auth.api.createOrganization({
    body: { name: "Example", slug: "example", userId: ids.owner },
  });
  if (!org) throw new Error("kit: no organization");
  const organizationId = org.id;
  await withSystem(ctx.db, (trx) =>
    sql`update app.bootstrap_state set completed_at = now() where id = 1`.execute(
      trx,
    ),
  );

  // owner already has a member row, with role owner, as the creator.
  for (const [name, role] of [
    ["admin", "admin"],
    ["alice", "editor"],
    ["bob", "member"],
    ["carol", "member"],
  ] as const) {
    await auth.api.addMember({
      body: { userId: ids[name], role, organizationId },
    });
  }

  // After the organization exists, so the session hook gives each session it.
  const headers = Object.fromEntries(
    await Promise.all(
      names.map(
        async (name) =>
          [
            name,
            await signInWith(auth, `${name}@example.com`, PASSWORDS[name]),
          ] as const,
      ),
    ),
  ) as Record<keyof typeof PASSWORDS, Headers>;

  const team = (name: string) =>
    auth.api.createTeam({
      body: { name, organizationId },
      headers: headers.admin,
    });
  const teams = { t1: (await team("t1")).id, t2: (await team("t2")).id };
  for (const [name, teamId] of [
    ["alice", teams.t1],
    ["bob", teams.t2],
    ["carol", teams.t1],
  ] as const) {
    await auth.api.addTeamMember({
      body: { teamId, userId: ids[name] },
      headers: headers.admin,
    });
  }

  // Actors come from the rows, not from the assignments above.
  const adapter = await adapterOf(auth);
  const userOf = async (name: keyof typeof PASSWORDS) => {
    const userId = ids[name];
    const session = await auth.api.getSession({ headers: headers[name] });
    if (session === null) throw new Error(`kit: no session for ${name}`);
    const member = await adapter.findOne<{ id: string; role: string }>({
      model: "member",
      where: [
        { field: "userId", value: userId },
        { field: "organizationId", value: organizationId },
      ],
    });
    const teamRows = await adapter.findMany<{ teamId: string }>({
      model: "teamMember",
      where: [{ field: "userId", value: userId }],
    });
    return {
      user: {
        id: userId,
        email: `${name}@example.com`,
        password: PASSWORDS[name],
        headers: headers[name],
      },
      base: {
        userId,
        sessionId: session.session.id,
        teamIds: teamRows.map((t) => t.teamId),
      },
      member,
    };
  };
  const member = async (
    name: Exclude<keyof typeof PASSWORDS, "mallory">,
  ): Promise<TestUser> => {
    const { user, base, member } = await userOf(name);
    if (member === null) throw new Error(`kit: ${name} has no member row`);
    return {
      ...user,
      actor: { ...base, orgRole: parseOrgRole(member.role) },
      memberId: member.id,
    };
  };
  const nonMember = async (
    name: keyof typeof PASSWORDS,
  ): Promise<NonMemberUser> => {
    const { user, base, member } = await userOf(name);
    if (member !== null) throw new Error(`kit: ${name} has a member row`);
    return { ...user, actor: { ...base, orgRole: null }, memberId: null };
  };

  const app = createApp(bare.deps);
  const request: Kit["request"] = async (user, method, path, body) => {
    const headers = new Headers({ origin: bare.deps.config.publicUrl });
    const cookie = user?.headers.get("cookie");
    if (cookie) headers.set("cookie", cookie);
    if (body !== undefined) headers.set("content-type", "application/json");
    return app.request(`${bare.deps.config.publicUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  };

  return {
    ...bare,
    app,
    request,
    users: {
      owner: await member("owner"),
      admin: await member("admin"),
      alice: await member("alice"),
      bob: await member("bob"),
      carol: await member("carol"),
      mallory: await nonMember("mallory"),
    },
    teams,
    organizationId,
  };
}

let memberSeq = 0;

/** A new member, with no global admin role unless `globalAdmin`, as an invited one has. Tests that change membership use these, so the kit's users stay as they are. */
export async function newMember(
  kit: Kit,
  role: Actor["orgRole"],
  globalAdmin = false,
): Promise<TestUser> {
  memberSeq += 1;
  const email = `fresh-${memberSeq}@example.com`;
  const password = `fresh-secret-${memberSeq}-xx`;
  const { user } = await kit.auth.api.createUser({
    body: {
      email,
      password,
      name: `fresh ${memberSeq}`,
      ...(globalAdmin && { role: "admin" as const }),
    },
  });
  const member = await kit.auth.api.addMember({
    body: { userId: user.id, role, organizationId: kit.organizationId },
  });
  if (member === null) throw new Error("kit: no member row");
  const headers = await signIn(kit, email, password);
  const session = await kit.auth.api.getSession({ headers });
  if (session === null) throw new Error("kit: no session");
  return {
    id: user.id,
    email,
    password,
    headers,
    memberId: member.id,
    actor: {
      userId: user.id,
      sessionId: session.session.id,
      orgRole: role,
      teamIds: [],
    },
  };
}

/** Whose key a session holds in `kit.unlock`. */
export const callerOf = (user: Pick<TestUser, "actor">): Caller =>
  sessionCaller(user.actor);

/**
 * A setup body for `dek` at the Argon2id floor. The server stores the client's
 * wraps without opening them, so random bytes stand in for them.
 */
export async function personalSetupBody(dek: Buffer) {
  const b64 = (b: Buffer) => b.toString("base64");
  const { verifier, verifierNonce } = await sealVerifier(dek);
  return {
    clientWrappedDek: b64(randomBytes(60)),
    kdfSalt: b64(randomBytes(16)),
    kdfParams: { memoryKiB: 19456, iterations: 2, parallelism: 1 },
    verifier: b64(verifier),
    verifierNonce: b64(verifierNonce),
    recovery: Array.from({ length: 8 }, () => ({
      wrappedDek: b64(randomBytes(60)),
      proofHash: b64(createHash("sha256").update(randomBytes(32)).digest()),
    })),
  };
}

/** Sets up `user`'s personal space over HTTP and returns its new data key. */
export async function setupPersonal(
  kit: Kit,
  user: Pick<TestUser, "headers">,
): Promise<{ dek: Buffer }> {
  const dek = randomBytes(32);
  const r = await kit.request(
    user,
    "POST",
    "/api/personal/setup",
    await personalSetupBody(dek),
  );
  if (r.status !== 204) throw new Error(`kit: setup failed: ${r.status}`);
  return { dek };
}

export async function unlockAs(
  kit: Kit,
  user: Pick<TestUser, "headers">,
  dek: Buffer,
): Promise<void> {
  const r = await kit.request(user, "POST", "/api/personal/unlock", {
    dek: dek.toString("base64"),
  });
  if (r.status !== 204) throw new Error(`kit: unlock failed: ${r.status}`);
}

/** Sets up `user`'s personal space with its Automation folder on, and unlocks nothing. Resolves with their data key. */
export async function setupFolder(
  kit: Kit,
  user: Pick<TestUser, "id" | "headers">,
): Promise<Buffer> {
  const { dek } = await setupPersonal(kit, user);
  const { db, config } = kit.deps;
  await withUser(db, user.id, (trx) =>
    turnFolderOn(trx, config.personalKeyPepper, user.id, dek),
  );
  return dek;
}

/** A note in `user`'s Automation folder. Resolves with its id. */
export async function folderNote(
  { deps }: Pick<Kit, "deps">,
  user: Pick<TestUser, "id" | "actor">,
  dek: Buffer,
  fields: { path: string; title: string; body: string },
): Promise<string> {
  const target = { scope: "personal", ownerId: user.id } as const;
  const note = await withUser(deps.db, user.id, (trx) =>
    createNote(trx, user.actor, target, { ...fields, automation: true }, dek),
  );
  return note.id;
}

function parseOrgRole(role: string): Actor["orgRole"] {
  const found = ORG_ROLES.find((r) => r === role);
  if (found === undefined) throw new Error(`kit: unexpected org role ${role}`);
  return found;
}

/** A migrated database for `makeKit` outside Vitest, as the browser tests' seed builds one. */
export async function openMigrated(config: Config): Promise<EngineCtx> {
  // Opened first, so migrate shares this PGlite instance.
  const db = await openDatabase(config);
  await migrate(config, { authMigrations: authMigrationsFor(config) });
  return { db, config };
}

/** Registers `body` per engine, with a fresh database and kit for each. */
export function forEachServerEngine(
  name: string,
  body: (get: () => Kit) => void,
  overrides: Overrides = {},
): void {
  forEachEngine(
    name,
    (ctx) => {
      let kit: Kit | undefined;
      beforeAll(async () => {
        kit = await makeKit(ctx, overrides);
      });
      afterAll(async () => {
        await kit?.deps.meter?.close();
        // A value the pinned claude sends that BETAS lacks: re-run Task 5a's capture.
        expect(droppedBetas).toEqual([]);
      });
      body(() => {
        if (kit === undefined) throw new Error("kit: not built yet");
        return kit;
      });
    },
    {
      authMigrations: authMigrationsFor({
        ...schemaConfig,
        ...overrides.config,
      }),
    },
  );
}

export async function findUser(
  kit: Pick<Kit, "auth">,
  email: string,
): Promise<(User & { mustChangePassword: boolean }) | null> {
  const adapter = await adapterOf(kit.auth);
  return adapter.findOne({
    model: "user",
    where: [{ field: "email", value: email }],
  });
}

/** The member row's role as stored, or null for a user with no member row. */
export async function orgRoleOf(
  kit: Kit,
  email: string,
): Promise<string | null> {
  const user = await findUser(kit, email);
  if (user === null) throw new Error(`kit: no user ${email}`);
  const adapter = await adapterOf(kit.auth);
  const member = await adapter.findOne<{ role: string }>({
    model: "member",
    where: [
      { field: "userId", value: user.id },
      { field: "organizationId", value: kit.organizationId },
    ],
  });
  return member?.role ?? null;
}

export async function countUsers(kit: Pick<Kit, "auth">): Promise<number> {
  return (await adapterOf(kit.auth)).count({ model: "user" });
}

/** Matches the stored email exactly; Better Auth stores it lowercased. */
export async function countUsersWithEmail(
  kit: Kit,
  email: string,
): Promise<number> {
  return (await adapterOf(kit.auth)).count({
    model: "user",
    where: [{ field: "email", value: email }],
  });
}

/** The audit rows the sink wrote to the log, of the given type. Other lines are skipped. */
export const auditRows = (kit: Pick<Kit, "log">, type: string) =>
  kit.log.lines
    .filter((l) => l.startsWith("{"))
    .map(
      (l) =>
        JSON.parse(l) as {
          type: string;
          actorId: string | null;
          subjectId: string | null;
          data: Record<string, unknown>;
        },
    )
    .filter((r) => r.type === type);

/** The stored audit rows of a type, oldest first: the log line leaves some fields out. */
export async function storedAuditRows(kit: Pick<Kit, "deps">, type: string) {
  const r = await asOwner(
    kit.deps.db,
    ownerSql<{
      actor_id: string | null;
      subject_id: string | null;
      data: string;
    }>`
      select actor_id, subject_id, data::text as data from app.audit_log
      where type = ${type} order by seq`,
  );
  return r.rows.map((row) => ({
    actorId: row.actor_id,
    subjectId: row.subject_id,
    data: JSON.parse(row.data) as Record<string, unknown>,
  }));
}

/** A schedule of the person's with one stored answer. Resolves with its run's id. */
export async function seedSchedule(
  { deps }: Pick<Kit, "deps">,
  { id: userId }: Pick<TestUser, "id">,
  readFolder = false,
): Promise<string> {
  const pepper = deps.config.personalKeyPepper;
  const now = deps.now();
  return withUser(deps.db, userId, async (trx) => {
    const s = await createSchedule(
      trx,
      pepper,
      userId,
      {
        name: "Morning brief",
        prompt: "What changed?",
        mail: false,
        personal: false,
        at: "07:00",
        days: [1],
        zone: "UTC",
      },
      now,
    );
    const { runId } = await claimNow(trx, userId, s.id, now, randomUUID());
    const end = { outcome: "done", answer: "Nothing.", readFolder } as const;
    await finishRun(trx, pepper, userId, runId, end, now);
    return runId;
  });
}

/** How many schedules, runs and schedule keys are stored for the person. */
export async function scheduleRows(
  kit: Pick<Kit, "deps">,
  userId: string,
): Promise<number[]> {
  const r = await asOwner(
    kit.deps.db,
    ownerSql<{ s: number; r: number; k: number }>`select
      (select count(*)::int from app.schedules where user_id = ${userId}) as s,
      (select count(*)::int from app.schedule_runs where user_id = ${userId}) as r,
      (select count(*)::int from app.schedule_keys where user_id = ${userId}) as k`,
  );
  return r.rows.flatMap(({ s, r, k }) => [s, r, k]);
}

/** Whether the server has its copy of the person's folder key. Undefined with no key row. */
export async function serverHasFolderKey(
  kit: Pick<Kit, "deps">,
  userId: string,
): Promise<boolean | undefined> {
  const r = await asOwner(
    kit.deps.db,
    ownerSql<{ held: boolean }>`select server is not null as held
      from app.automation_keys where user_id = ${userId}`,
  );
  return r.rows[0]?.held;
}

/** Better Auth checks expiry against the real clock, so the kit's clock cannot. */
export async function expireInvitation(kit: Kit, id: string): Promise<void> {
  const updated = await (await adapterOf(kit.auth)).update({
    model: "invitation",
    where: [{ field: "id", value: id }],
    update: { expiresAt: new Date(Date.now() - 60_000) },
  });
  if (updated === null) throw new Error(`kit: no invitation ${id}`);
}
