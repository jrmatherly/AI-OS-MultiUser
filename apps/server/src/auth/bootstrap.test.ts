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

// Crash windows the start-up recovery does not cover: what each leaves behind.
fresh(
  "a crash after the user is created leaves bootstrap open and issues no token",
  async (b) => {
    await tokenOf(b);
    await claimWithoutCompleting(b);
    await b.auth.api.createUser({
      body: {
        email: ADMIN.email,
        password: ADMIN.password,
        name: ADMIN.name,
        role: "admin",
      },
    });
    expect(await prepareBootstrap(b.deps)).toEqual({});
    expect(await bootstrapDone(b.deps.db)).toBe(false);
  },
);

fresh(
  "a crash after the organization is created leaves bootstrap open and issues no token",
  async (b) => {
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
    await b.auth.api.createOrganization({
      body: { name: "Example", slug: "example", userId: user.id },
    });
    expect(await prepareBootstrap(b.deps)).toEqual({});
    expect(await bootstrapDone(b.deps.db)).toBe(false);
  },
);
