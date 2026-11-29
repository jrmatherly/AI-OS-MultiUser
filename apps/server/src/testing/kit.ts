import {
  type Actor,
  type Config,
  createAuditSink,
  sql,
  withSystem,
} from "@aios/core";
import { type EngineCtx, forEachEngine } from "@aios/core/testing";
import type { User } from "better-auth";
import { beforeAll } from "vitest";
import { type Auth, createAuth, type KeyBus } from "../auth/auth.js";
import type { Mailer } from "../auth/mail.js";
import type { ServerDeps } from "../deps.js";
import { authMigrationsFor } from "../migrate-all.js";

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
    admin: TestUser;
    alice: TestUser;
    bob: TestUser;
    carol: TestUser;
    mallory: NonMemberUser;
  };
  teams: { t1: string; t2: string };
  organizationId: string;
  /** Feeds `deps.now`. Better Auth reads the real clock. */
  clock: FakeClock;
  log: { lines: string[]; text(): string };
  keyBus: KeyBus & { droppedSessions: string[]; droppedUsers: string[] };
  mail: Mailer & {
    sent: { to: string; subject: string; text: string }[];
    /** The next `send` rejects, once. */
    failNext(): void;
  };
};

type Overrides = { config?: Partial<Config>; withMail?: boolean };

// The schema Better Auth migrates depends on these fields, not on the engine.
const schemaConfig: Config = {
  publicUrl: "http://localhost:8787",
  engine: "pglite",
  authSecrets: "1:test-only-secret-not-for-deployment-0123456789",
  passwordLogin: true,
  oidcProviders: [],
  personalKeyPepper: Buffer.alloc(32),
  personalIdleSeconds: 900,
  clientIpHeader: "x-real-ip",
};

// Fourteen characters each.
const PASSWORDS = {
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

export async function makeKit(
  ctx: EngineCtx,
  overrides: Overrides = {},
): Promise<Kit> {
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

  const droppedSessions: string[] = [];
  const droppedUsers: string[] = [];
  const keyBus: Kit["keyBus"] = {
    droppedSessions,
    droppedUsers,
    dropSession: (id) => {
      droppedSessions.push(id);
    },
    dropUser: (id) => {
      droppedUsers.push(id);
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

  const audit = createAuditSink(ctx.db, log);
  const withMail = overrides.withMail === true ? { mail } : {};
  const auth = createAuth({ config, db: ctx.db, keyBus, audit, ...withMail });
  const deps: ServerDeps = {
    config,
    db: ctx.db,
    auth,
    keyBus,
    audit,
    ...withMail,
    now: clock.now,
    log,
  };

  const names = Object.keys(PASSWORDS) as (keyof typeof PASSWORDS)[];
  const created = await Promise.all(
    names.map(async (name) => {
      const { user } = await auth.api.createUser({
        body: {
          email: `${name}@example.com`,
          password: PASSWORDS[name],
          name,
          role: name === "admin" ? "admin" : undefined,
        },
      });
      return [name, user.id] as const;
    }),
  );
  const ids = Object.fromEntries(created) as Record<
    keyof typeof PASSWORDS,
    string
  >;

  // Organization creation closes when bootstrap completes, so it comes first.
  const org = await auth.api.createOrganization({
    body: { name: "Example", slug: "example", userId: ids.admin },
  });
  if (!org) throw new Error("kit: no organization");
  const organizationId = org.id;
  await withSystem(ctx.db, (trx) =>
    sql`update app.bootstrap_state set completed_at = now() where id = 1`.execute(
      trx,
    ),
  );

  // The creator is made owner, and Better Auth refuses to demote the last owner.
  const adapter = await adapterOf(auth);
  const demoted = await adapter.update({
    model: "member",
    where: [
      { field: "userId", value: ids.admin },
      { field: "organizationId", value: organizationId },
    ],
    update: { role: "admin" },
  });
  if (demoted === null) throw new Error("kit: no admin member row");

  for (const [name, role] of [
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
  // Teams are on, so the organization came with a default team holding admin.
  // Removed once t1 and t2 exist, since the last team cannot be.
  const all = await auth.api.listOrganizationTeams({
    query: { organizationId },
    headers: headers.admin,
  });
  for (const t of all) {
    if (t.id === teams.t1 || t.id === teams.t2) continue;
    await auth.api.removeTeam({
      body: { teamId: t.id, organizationId },
      headers: headers.admin,
    });
  }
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

  return {
    deps,
    auth,
    users: {
      admin: await member("admin"),
      alice: await member("alice"),
      bob: await member("bob"),
      carol: await member("carol"),
      mallory: await nonMember("mallory"),
    },
    teams,
    organizationId,
    clock,
    log: { lines, text: () => lines.join("\n") },
    keyBus,
    mail,
  };
}

function parseOrgRole(role: string): Actor["orgRole"] {
  const found = ORG_ROLES.find((r) => r === role);
  if (found === undefined) throw new Error(`kit: unexpected org role ${role}`);
  return found;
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
  kit: Kit,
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

export async function countUsers(kit: Kit): Promise<number> {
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

/** Better Auth checks expiry against the real clock, so the kit's clock cannot. */
export async function expireInvitation(kit: Kit, id: string): Promise<void> {
  const updated = await (await adapterOf(kit.auth)).update({
    model: "invitation",
    where: [{ field: "id", value: id }],
    update: { expiresAt: new Date(Date.now() - 60_000) },
  });
  if (updated === null) throw new Error(`kit: no invitation ${id}`);
}
