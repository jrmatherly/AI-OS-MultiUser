import { type Config, sql, withSystem } from "@aios/core";
import { forEachEngine } from "@aios/core/testing";
import { expect, it } from "vitest";
import { authMigrationsFor } from "../migrate-all.js";
import {
  type BareDeps,
  countUsers,
  findUser,
  makeBareDeps,
  schemaConfig,
} from "../testing/kit.js";
import { bootstrapDone } from "./auth.js";
import { completeWithToken, prepareBootstrap } from "./bootstrap.js";

const ADMIN = {
  email: "first@example.com",
  password: "first-admin-secret",
  name: "First",
  organizationName: "Example",
};
const DEPLOY = { email: "deploy@example.com", password: "deploy-time-secret" };

/** A fresh, empty database for each test, since each one moves bootstrap forward. */
function fresh(
  name: string,
  body: (b: BareDeps) => Promise<void>,
  config: Partial<Config> = {},
): void {
  forEachEngine(
    "first administrator",
    (ctx) => {
      it(name, () => body(makeBareDeps(ctx, { config })));
    },
    { authMigrations: authMigrationsFor(schemaConfig) },
  );
}

async function tokenOf(b: BareDeps): Promise<string> {
  const { token } = await prepareBootstrap(b.deps);
  if (token === undefined) throw new Error("test: no token");
  return token;
}

const claimWithoutCompleting = (b: BareDeps) =>
  withSystem(b.deps.db, (trx) =>
    sql`update app.bootstrap_state set claimed_at = now(), token_hash = null where id = 1`.execute(
      trx,
    ),
  );

const members = async (b: BareDeps) =>
  (await b.auth.$context).adapter.findMany<{ userId: string; role: string }>({
    model: "member",
  });

fresh(
  "a token creates the administrator and the organization and closes bootstrap",
  async (b) => {
    await completeWithToken(b.deps, { token: await tokenOf(b), ...ADMIN });
    expect(await bootstrapDone(b.deps.db)).toBe(true);
    expect(await countUsers(b)).toBe(1);
    const user = await findUser(b, ADMIN.email);
    expect(user).toMatchObject({ role: "admin", mustChangePassword: false });
    expect(await members(b)).toEqual([
      expect.objectContaining({ userId: user?.id, role: "owner" }),
    ]);
  },
);

fresh("two completions at once create exactly one administrator", async (b) => {
  const token = await tokenOf(b);
  // Different emails, so Better Auth's own duplicate-email check is not what stops the second.
  const results = await Promise.allSettled(
    ["one", "two"].map((n) =>
      completeWithToken(b.deps, {
        ...ADMIN,
        token,
        email: `${n}@example.com`,
      }),
    ),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(await countUsers(b)).toBe(1);
});

fresh("an expired token is refused", async (b) => {
  const token = await tokenOf(b);
  b.clock.advance(61 * 60_000);
  await expect(
    completeWithToken(b.deps, { token, ...ADMIN }),
  ).rejects.toMatchObject({ code: "EXPIRED" });
});

fresh("a wrong token is refused", async (b) => {
  await tokenOf(b);
  await expect(
    completeWithToken(b.deps, { token: "not-the-token", ...ADMIN }),
  ).rejects.toMatchObject({ code: "BAD_TOKEN" });
  expect(await countUsers(b)).toBe(0);
});

fresh("bootstrap stays closed after every user is deleted", async (b) => {
  const token = await tokenOf(b);
  await completeWithToken(b.deps, { token, ...ADMIN });
  // As aios_auth, which owns auth.user: aios_owner holds no grant on it.
  const { adapter, internalAdapter } = await b.auth.$context;
  for (const u of await adapter.findMany<{ id: string }>({ model: "user" })) {
    await internalAdapter.deleteUser(u.id);
  }
  expect(await countUsers(b)).toBe(0);
  expect(await prepareBootstrap(b.deps)).toEqual({});
  await expect(
    completeWithToken(b.deps, { token, ...ADMIN }),
  ).rejects.toMatchObject({ code: "DONE" });
});

fresh(
  "deploy-time variables create an administrator who must change the password",
  async (b) => {
    expect(await prepareBootstrap(b.deps)).toEqual({});
    expect(await bootstrapDone(b.deps.db)).toBe(true);
    const user = await findUser(b, DEPLOY.email);
    expect(user).toMatchObject({ role: "admin", mustChangePassword: true });
    expect(await members(b)).toEqual([
      expect.objectContaining({ userId: user?.id, role: "owner" }),
    ]);
  },
  { bootstrap: DEPLOY },
);

fresh(
  "a claimed but uncompleted bootstrap with no users issues a new token at start-up",
  async (b) => {
    await tokenOf(b);
    await claimWithoutCompleting(b);
    const token = await tokenOf(b);
    expect(b.log.lines).toEqual([expect.stringMatching(/claim/i)]);
    await completeWithToken(b.deps, { token, ...ADMIN });
    expect(await bootstrapDone(b.deps.db)).toBe(true);
  },
);

fresh(
  "start-up warns once while the bootstrap password variable is still set after completion",
  async (b) => {
    await prepareBootstrap(b.deps);
    await prepareBootstrap(b.deps);
    expect(
      b.log.lines.filter((l) => /BOOTSTRAP_ADMIN_PASSWORD/.test(l)),
    ).toHaveLength(1);
    expect(b.log.text()).not.toContain(DEPLOY.password);
  },
  { bootstrap: DEPLOY },
);

fresh("the token is never written through the log", async (b) => {
  const token = await tokenOf(b);
  const errors: unknown[] = [];
  const attempt = (t: string) =>
    completeWithToken(b.deps, { token: t, ...ADMIN }).catch((e: unknown) => {
      errors.push(e);
    });
  await attempt(`${token}x`);
  await attempt(token);
  await attempt(token);
  // The bad token and the replay were refused, and the completion's audit line reached the log.
  expect(errors).toHaveLength(2);
  expect(b.log.lines.some((l) => l.includes("bootstrap.completed"))).toBe(true);
  expect(b.log.text()).not.toContain(token);
  for (const e of errors) {
    const message = e instanceof Error ? e.message : String(e);
    for (const secret of [token, ADMIN.email, ADMIN.password]) {
      expect(message).not.toContain(secret);
    }
  }
});

fresh(
  "a short password is refused and the token is still usable",
  async (b) => {
    const token = await tokenOf(b);
    await expect(
      completeWithToken(b.deps, { ...ADMIN, token, password: "abc" }),
    ).rejects.toMatchObject({ code: "INVALID" });
    await completeWithToken(b.deps, { ...ADMIN, token });
    expect(await bootstrapDone(b.deps.db)).toBe(true);
  },
);

fresh(
  "an empty organization name is refused and the token is still usable",
  async (b) => {
    const token = await tokenOf(b);
    await expect(
      completeWithToken(b.deps, { ...ADMIN, token, organizationName: "  " }),
    ).rejects.toMatchObject({ code: "INVALID" });
    await completeWithToken(b.deps, { ...ADMIN, token });
    expect(await bootstrapDone(b.deps.db)).toBe(true);
  },
);

fresh(
  "a weak deploy-time password fails start-up without creating a user",
  async (b) => {
    const failed = await prepareBootstrap(b.deps).catch((e: unknown) => e);
    expect(failed).toMatchObject({ code: "INVALID" });
    const message = failed instanceof Error ? failed.message : "";
    expect(message).toContain("BOOTSTRAP_ADMIN_PASSWORD");
    expect(message).not.toContain("tiny-pw");
    expect(await countUsers(b)).toBe(0);
    expect(await bootstrapDone(b.deps.db)).toBe(false);
  },
  { bootstrap: { email: DEPLOY.email, password: "tiny-pw" } },
);

fresh(
  "a password over the maximum is refused and the token is still usable",
  async (b) => {
    const token = await tokenOf(b);
    await expect(
      completeWithToken(b.deps, { ...ADMIN, token, password: "p".repeat(129) }),
    ).rejects.toMatchObject({ code: "INVALID", field: "password" });
    await completeWithToken(b.deps, {
      ...ADMIN,
      token,
      password: "p".repeat(128),
    });
    expect(await bootstrapDone(b.deps.db)).toBe(true);
  },
);

fresh(
  "an over-long deploy-time password fails start-up naming the variable and creating no user",
  async (b) => {
    const failed = await prepareBootstrap(b.deps).catch((e: unknown) => e);
    expect(failed).toMatchObject({ code: "INVALID" });
    const message = failed instanceof Error ? failed.message : "";
    expect(message).toContain("BOOTSTRAP_ADMIN_PASSWORD");
    expect(message).not.toContain("q".repeat(129));
    expect(await countUsers(b)).toBe(0);
    expect(await bootstrapDone(b.deps.db)).toBe(false);
  },
  { bootstrap: { email: DEPLOY.email, password: "q".repeat(129) } },
);

fresh(
  "bootstrap completes with password sign-in turned off",
  async (b) => {
    await completeWithToken(b.deps, { token: await tokenOf(b), ...ADMIN });
    expect(await bootstrapDone(b.deps.db)).toBe(true);
    const user = await findUser(b, ADMIN.email);
    expect(await members(b)).toEqual([
      expect.objectContaining({ userId: user?.id, role: "owner" }),
    ]);
  },
  {
    passwordLogin: false,
    oidcProviders: [
      {
        id: "idp",
        issuer: "https://idp.example.com",
        clientId: "client",
        clientSecret: "secret",
        domains: ["example.com"],
        join: "invite",
        defaultRole: "member",
        trusted: false,
        label: "IdP",
      },
    ],
  },
);

fresh("bootstrap leaves no session behind", async (b) => {
  await completeWithToken(b.deps, { token: await tokenOf(b), ...ADMIN });
  const { adapter } = await b.auth.$context;
  expect(await adapter.count({ model: "session" })).toBe(0);
});

// The crash windows after the claim: start-up finishes what was started.
const crashAfterUser = async (b: BareDeps) => {
  await tokenOf(b);
  await claimWithoutCompleting(b);
  const { user } = await b.auth.api.createUser({
    body: {
      email: ADMIN.email,
      password: ADMIN.password,
      name: ADMIN.name,
      role: "admin",
    },
  });
  return user.id;
};

const crashAfterOrganization = async (b: BareDeps) => {
  const userId = await crashAfterUser(b);
  await b.auth.api.createOrganization({
    body: { name: "Example", slug: "example", userId },
  });
  return userId;
};

fresh(
  "a crash after the user is created is finished at start-up",
  async (b) => {
    const userId = await crashAfterUser(b);
    expect(await prepareBootstrap(b.deps)).toEqual({});
    expect(await bootstrapDone(b.deps.db)).toBe(true);
    expect(await members(b)).toEqual([
      expect.objectContaining({ userId, role: "owner" }),
    ]);
    expect(b.log.lines.some((l) => /"recovered":true/.test(l))).toBe(true);
    expect(b.log.text()).not.toContain(ADMIN.email);
  },
);

fresh(
  "a crash after the organization is created is finished at start-up",
  async (b) => {
    const userId = await crashAfterOrganization(b);
    expect(await prepareBootstrap(b.deps)).toEqual({});
    expect(await bootstrapDone(b.deps.db)).toBe(true);
    const { adapter } = await b.auth.$context;
    expect(await adapter.count({ model: "organization" })).toBe(1);
    expect(await members(b)).toEqual([
      expect.objectContaining({ userId, role: "owner" }),
    ]);
  },
);

/** An organization created for another user, as no crash of bootstrap would leave it. */
const foreignOrganization = async (b: BareDeps) => {
  const { user: other } = await b.auth.api.createUser({
    body: { email: "other@example.com", password: ADMIN.password, name: "O" },
  });
  const org = await b.auth.api.createOrganization({
    body: { name: "Example", slug: "example", userId: other.id },
  });
  if (!org) throw new Error("test: no organization");
  return { otherId: other.id, organizationId: org.id };
};

fresh(
  "recovery makes the administrator the owner of an organization with no owner",
  async (b) => {
    const userId = await crashAfterUser(b);
    const { otherId } = await foreignOrganization(b);
    const { adapter } = await b.auth.$context;
    await adapter.deleteMany({
      model: "member",
      where: [{ field: "userId", value: otherId }],
    });
    await prepareBootstrap(b.deps);
    expect(await bootstrapDone(b.deps.db)).toBe(true);
    expect(await adapter.count({ model: "organization" })).toBe(1);
    expect(await members(b)).toEqual([
      expect.objectContaining({ userId, role: "owner" }),
    ]);
  },
);

fresh(
  "recovery does not finish when another user owns the organization",
  async (b) => {
    const userId = await crashAfterUser(b);
    const { otherId } = await foreignOrganization(b);
    expect(await prepareBootstrap(b.deps)).toEqual({});
    expect(await bootstrapDone(b.deps.db)).toBe(false);
    expect(await members(b)).toEqual([
      expect.objectContaining({ userId: otherId, role: "owner" }),
    ]);
    expect((await members(b)).some((m) => m.userId === userId)).toBe(false);
    expect(b.log.lines).toEqual([expect.stringMatching(/owned/)]);
    expect(b.log.text()).not.toContain("@example.com");
  },
);

fresh(
  "a signed-in user cannot create an organization before bootstrap completes",
  async (b) => {
    await b.auth.api.createUser({
      body: { email: ADMIN.email, password: ADMIN.password, name: ADMIN.name },
    });
    const r = await b.auth.api.signInEmail({
      body: { email: ADMIN.email, password: ADMIN.password },
      returnHeaders: true,
    });
    const cookie = r.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    expect(await bootstrapDone(b.deps.db)).toBe(false);
    await expect(
      b.auth.api.createOrganization({
        body: { name: "Mine", slug: "mine" },
        headers: new Headers({ cookie }),
      }),
    ).rejects.toMatchObject({
      body: { code: "YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION" },
    });
    const { adapter } = await b.auth.$context;
    expect(await adapter.count({ model: "organization" })).toBe(0);
  },
);

fresh(
  "after an interrupted bootstrap is finished a second organization is refused",
  async (b) => {
    await crashAfterOrganization(b);
    await prepareBootstrap(b.deps);
    await b.auth.api.createUser({
      body: { email: "later@example.com", password: ADMIN.password, name: "L" },
    });
    const r = await b.auth.api.signInEmail({
      body: { email: "later@example.com", password: ADMIN.password },
      returnHeaders: true,
    });
    const cookie = r.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    await expect(
      b.auth.api.createOrganization({
        body: { name: "Second", slug: "second" },
        headers: new Headers({ cookie }),
      }),
    ).rejects.toMatchObject({
      body: { code: "YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION" },
    });
  },
);

fresh("recovery creates no second administrator", async (b) => {
  await crashAfterOrganization(b);
  const before = await countUsers(b);
  await prepareBootstrap(b.deps);
  expect(await countUsers(b)).toBe(before);
  const { adapter } = await b.auth.$context;
  const users = await adapter.findMany<{ role: string }>({ model: "user" });
  expect(users.filter((u) => u.role === "admin")).toHaveLength(1);
});

fresh(
  "an interrupted bootstrap with no administrator is left alone",
  async (b) => {
    await tokenOf(b);
    await claimWithoutCompleting(b);
    await b.auth.api.createUser({
      body: { email: "plain@example.com", password: ADMIN.password, name: "P" },
    });
    expect(await prepareBootstrap(b.deps)).toEqual({});
    expect(await bootstrapDone(b.deps.db)).toBe(false);
    expect(b.log.lines).toEqual([expect.stringMatching(/admin/i)]);
  },
);
