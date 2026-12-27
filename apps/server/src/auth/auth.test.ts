import type { Config } from "@aios/core";
import { withSystem } from "@aios/core";
import {
  asOwner,
  catalogSuite,
  forEachEngine,
  type RlsSeed,
  rlsSuite,
  sql,
} from "@aios/core/testing";
import { getMigrations } from "better-auth/db/migration";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { authMigrationsFor, migrateAll } from "../migrate-all.js";
import {
  type Auth,
  createAuth,
  FIND_MANY_LIMIT,
  INVITATION_LIMIT,
  MEMBERSHIP_LIMIT,
} from "./auth.js";

// Only the schema matters for migrations, and it does not depend on the engine.
const config: Config = {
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

const PASSWORD = "a-long-test-password";

forEachEngine(
  "better auth",
  (ctx) => {
    const keyBus = { dropSession: vi.fn(), dropUser: vi.fn() };
    let auth: Auth;
    let adminH: Headers;
    let organizationId: string;

    const signIn = async (email: string, password = PASSWORD) => {
      const r = await auth.api.signInEmail({
        body: { email, password },
        asResponse: true,
      });
      expect(r.status).toBe(200);
      const cookie = r.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      return new Headers({ cookie });
    };

    const newUser = async (name: string, role?: "admin") =>
      (
        await auth.api.createUser({
          body: {
            email: `${name}@example.com`,
            password: PASSWORD,
            name,
            role,
          },
        })
      ).user;

    const sessionId = async (headers: Headers) => {
      const s = await auth.api.getSession({ headers });
      if (s === null) throw new Error("no session");
      return s.session.id;
    };

    const post = (path: string, headers: Headers, body: unknown) =>
      auth.handler(
        new Request(`${config.publicUrl}/api/auth${path}`, {
          method: "POST",
          headers: {
            cookie: headers.get("cookie") ?? "",
            "content-type": "application/json",
            origin: config.publicUrl,
          },
          body: JSON.stringify(body),
        }),
      );

    let teamsAfterOrg: number | undefined;
    let seeded: ReturnType<RlsSeed> | undefined;
    const seed: RlsSeed = () => {
      seeded ??= (async () => {
        const admin = await newUser("admin", "admin");
        // Server-side, as bootstrap does: no session caller may create one.
        const org = await auth.api.createOrganization({
          body: { name: "Example", slug: "example", userId: admin.id },
        });
        teamsAfterOrg = await (await auth.$context).adapter.count({
          model: "team",
        });
        // A new session, which the session hook gives the organization.
        adminH = await signIn("admin@example.com");
        const [alice, bob, mallory, carol, dave] = await Promise.all(
          ["alice", "bob", "mallory", "carol", "dave"].map((n) => newUser(n)),
        );
        if (!org || !alice || !bob || !mallory || !carol || !dave) {
          throw new Error("seed failed");
        }
        organizationId = org.id;
        for (const [userId, role] of [
          [alice.id, "editor"],
          [bob.id, "member"],
          [carol.id, ["editor", "admin"]],
        ] as const) {
          await auth.api.addMember({
            body: { userId, role: [role].flat(), organizationId },
          });
        }
        const team = (name: string) =>
          auth.api.createTeam({
            body: { name, organizationId },
            headers: adminH,
          });
        const t1 = await team("t1");
        const t2 = await team("t2");
        for (const [teamId, userId] of [
          [t1.id, alice.id],
          [t2.id, bob.id],
        ] as const) {
          await auth.api.addTeamMember({
            body: { teamId, userId },
            headers: adminH,
          });
        }
        // addTeamMember refuses a user with no member row, and removeMember
        // deletes the user's team rows, so dave's row goes through the adapter.
        const { adapter } = await auth.$context;
        await adapter.create({
          model: "teamMember",
          data: { teamId: t1.id, userId: dave.id, createdAt: new Date() },
        });
        return {
          alice: alice.id,
          bob: bob.id,
          mallory: mallory.id,
          carol: carol.id,
          dave: dave.id,
          t1: t1.id,
          t2: t2.id,
        };
      })();
      return seeded;
    };

    let u: Awaited<ReturnType<RlsSeed>>;
    beforeAll(async () => {
      auth = createAuth({
        config: ctx.config,
        db: ctx.db,
        keyBus,
        audit: async () => {},
        onAccessChange: () => {},
      });
      u = await seed();
    });
    beforeEach(() => {
      keyBus.dropSession.mockClear();
      keyBus.dropUser.mockClear();
    });

    it("Better Auth tables are in schema auth and none are in public", async () => {
      const r = await asOwner(
        ctx.db,
        sql<{ schema: string; name: string }>`
          select schemaname as schema, tablename as name from pg_tables
          where schemaname in ('auth', 'public') order by 1, 2`,
      );
      expect(r.rows).toEqual([
        ...[
          "account",
          "invitation",
          "jwks",
          "member",
          "oauthAccessToken",
          "oauthClient",
          "oauthClientAssertion",
          "oauthClientResource",
          "oauthConsent",
          "oauthRefreshToken",
          "oauthResource",
          "organization",
          "passkey",
          "rateLimit",
          "scimConnectionBinding",
          "scimGroup",
          "scimGroupMember",
          "scimIdentityTombstone",
          "scimProjectionGrant",
          "scimSubject",
          "scimUser",
          "session",
          "ssoProvider",
          "team",
          "teamMember",
          "user",
          "verification",
        ].map((name) => ({ schema: "auth", name })),
        { schema: "public", name: "aios_migrations" },
      ]);
    });

    it("creating the organization creates no team", () => {
      expect(teamsAfterOrg).toBe(0);
    });

    it("the organization's member and invitation limits are ours, not Better Auth's 100", () => {
      const org = auth.options.plugins.find((p) => p.id === "organization");
      expect(org).toMatchObject({
        options: {
          membershipLimit: MEMBERSHIP_LIMIT,
          invitationLimit: INVITATION_LIMIT,
        },
      });
      expect(auth.options.advanced?.database?.defaultFindManyLimit).toBe(
        FIND_MANY_LIMIT,
      );
    });

    it("open sign-up is refused", async () => {
      await expect(
        auth.api.signUpEmail({
          body: { email: "x@example.com", password: PASSWORD, name: "X" },
        }),
      ).rejects.toMatchObject({
        body: { code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" },
      });
    });

    it("an administrator cannot impersonate", async () => {
      await expect(
        auth.api.impersonateUser({
          body: { userId: u.bob },
          headers: adminH,
        }),
      ).rejects.toMatchObject({ status: "FORBIDDEN" });
      const r = await post("/admin/impersonate-user", adminH, {
        userId: u.bob,
      });
      expect(r.status).toBe(404);
    });

    it("an editor may write org notes and a member may not", async () => {
      const can = async (email: string) =>
        (
          await auth.api.hasPermission({
            headers: await signIn(email),
            body: { permissions: { notes: ["write-org"] } },
          })
        ).success;
      expect(await can("alice@example.com")).toBe(true);
      expect(await can("bob@example.com")).toBe(false);
    });

    it("a second organization is refused once bootstrap is done", async () => {
      // An administrator in no organization, so the organization limit is not what refuses.
      await newUser("admin2", "admin");
      await withSystem(ctx.db, (trx) =>
        sql`update app.bootstrap_state set completed_at = now() where id = 1`.execute(
          trx,
        ),
      );
      await expect(
        auth.api.createOrganization({
          body: { name: "Second", slug: "second" },
          headers: await signIn("admin2@example.com"),
        }),
      ).rejects.toMatchObject({
        status: "FORBIDDEN",
        body: { code: "YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION" },
      });
    });

    it("a second organization row is refused by the database", async () => {
      const { adapter } = await auth.$context;
      await expect(
        adapter.create({
          model: "organization",
          data: { name: "Third", slug: "third", createdAt: new Date() },
        }),
      ).rejects.toThrow(/organization_single/);
    });

    it("a second member row for the same user and organization is refused by the database", async () => {
      const { adapter } = await auth.$context;
      await expect(
        adapter.create({
          model: "member",
          data: {
            organizationId,
            userId: u.alice,
            role: "member",
            createdAt: new Date(),
          },
        }),
      ).rejects.toThrow(/member_org_user/);
    });

    it("a user can be in two teams", async () => {
      const erin = await newUser("erin");
      await auth.api.addMember({
        body: { userId: erin.id, role: ["member"], organizationId },
      });
      for (const teamId of [u.t1, u.t2]) {
        await auth.api.addTeamMember({
          body: { teamId, userId: erin.id },
          headers: adminH,
        });
      }
      const teams = await auth.api.listUserTeams({
        headers: await signIn("erin@example.com"),
      });
      expect(new Set(teams.map((t) => t.id))).toEqual(new Set([u.t1, u.t2]));
    });

    describe("revokeUserSessions, banUser and sign-out each call keyBus.dropSession with that session's id", () => {
      it("revokeUserSessions", async () => {
        const user = await newUser("frank");
        const id = await sessionId(await signIn("frank@example.com"));
        await auth.api.revokeUserSessions({
          body: { userId: user.id },
          headers: adminH,
        });
        expect(keyBus.dropSession).toHaveBeenCalledWith(id);
      });

      it("banUser", async () => {
        const user = await newUser("grace");
        const id = await sessionId(await signIn("grace@example.com"));
        await auth.api.banUser({ body: { userId: user.id }, headers: adminH });
        expect(keyBus.dropSession).toHaveBeenCalledWith(id);
      });

      it("sign-out", async () => {
        await newUser("heidi");
        const h = await signIn("heidi@example.com");
        const id = await sessionId(h);
        await auth.api.signOut({ headers: h });
        expect(keyBus.dropSession).toHaveBeenCalledWith(id);
      });
    });

    it("an administrator setting a user's password calls keyBus.dropUser", async () => {
      const user = await newUser("ivan");
      // Closed over HTTP, so the server-side call.
      await auth.api.setUserPassword({
        body: { userId: user.id, newPassword: "another-long-password" },
        headers: adminH,
      });
      expect(keyBus.dropUser).toHaveBeenCalledWith(user.id);
    });

    it("an administrator setting a password with userId sent as an array still drops that user's key", async () => {
      await auth.api.setUserPassword({
        // What a raw request body could carry.
        body: {
          userId: [u.bob] as unknown as string,
          newPassword: "another-long-password",
        },
        headers: adminH,
      });
      expect(keyBus.dropUser.mock.calls.flat()).toContain(u.bob);
    });

    it("aios_auth owns the real auth tables", async () => {
      const r = await asOwner(
        ctx.db,
        sql<{ name: string; owner: string }>`
          select c.relname as name, r.rolname as owner from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          join pg_roles r on r.oid = c.relowner
          where n.nspname = 'auth' and c.relkind = 'r' order by 1`,
      );
      expect(r.rows.length).toBeGreaterThan(0);
      expect(r.rows.filter((row) => row.owner !== "aios_auth")).toEqual([]);
    });

    it("an administrator changing a user's email calls keyBus.dropUser", async () => {
      const user = await newUser("judy");
      // Closed over HTTP, so the server-side call.
      await auth.api.adminUpdateUser({
        body: { userId: user.id, data: { email: "judy2@example.com" } },
        headers: adminH,
      });
      expect(keyBus.dropUser).toHaveBeenCalledWith(user.id);
    });

    it("a failed change-password does not call keyBus.dropUser", async () => {
      await newUser("ken");
      await expect(
        auth.api.changePassword({
          body: {
            currentPassword: "not-the-password",
            newPassword: "another-long-password",
          },
          headers: await signIn("ken@example.com"),
        }),
      ).rejects.toMatchObject({ status: "BAD_REQUEST" });
      expect(keyBus.dropUser).not.toHaveBeenCalled();
    });

    it("a successful change-password drops the caller, not a userId in the body", async () => {
      const lena = await newUser("lena");
      const r = await post(
        "/change-password",
        await signIn("lena@example.com"),
        {
          currentPassword: PASSWORD,
          newPassword: "another-long-password",
          userId: u.bob,
        },
      );
      expect(r.status).toBe(200);
      const dropped = keyBus.dropUser.mock.calls.flat();
      expect(dropped).toContain(lena.id);
      expect(dropped).not.toContain(u.bob);
    });

    it("a second migrate leaves Better Auth nothing to do", async () => {
      await migrateAll(ctx.config);
      const m = await getMigrations(auth.options);
      expect({ created: m.toBeCreated, added: m.toBeAdded }).toEqual({
        created: [],
        added: [],
      });
    });

    describe("row-level security", () => rlsSuite(ctx, seed));

    describe("catalog", () => {
      const write = ["SELECT", "INSERT", "UPDATE"];
      catalogSuite(ctx, {
        definerFunctions: [
          "audit_head",
          "purge_personal",
          "escrow_enrol",
          "escrow_set_shares",
          "escrow_clear",
          "escrow_sweep",
          "escrow_usable_shares",
          "escrow_open_request",
          "escrow_open_requests",
          "escrow_release",
          "escrow_store_resealed",
          "escrow_close_request",
          "escrow_seen",
          "escrow_context",
          "escrow_counts",
          "vault_delete",
          "schedules_claim",
          "schedules_interrupt",
          "schedules_sweep",
          "schedules_clear",
          "schedules_overview",
          "schedules_skip_missed",
        ],
        views: [],
        appGrants: {
          notes: write,
          note_revisions: write,
          bootstrap_state: ["SELECT", "UPDATE"],
          audit_log: ["INSERT", "SELECT"],
          user_keys: write,
          recovery_codes: write,
          attempt_counts: ["SELECT", "INSERT", "UPDATE", "DELETE"],
          escrow_custodians: ["SELECT"],
          escrow_members: ["SELECT"],
          escrow_requests: ["SELECT"],
          escrow_releases: ["SELECT"],
          vault_keys: ["SELECT", "INSERT"],
          assistant_notices: write,
          skill_versions: ["SELECT", "INSERT"],
          skills: write,
          assistant_usage: ["SELECT", "INSERT"],
          assistant_limits: ["SELECT", "INSERT", "UPDATE", "DELETE"],
          model_prices: ["SELECT", "INSERT", "UPDATE", "DELETE"],
          schedule_keys: ["SELECT", "INSERT"],
          schedules: ["SELECT", "INSERT", "UPDATE", "DELETE"],
          schedule_runs: write,
          schedule_settings: ["SELECT", "UPDATE"],
          automation_keys: write,
        },
      });
    });
  },
  { authMigrations: authMigrationsFor(config) },
);
