import type { Config, OidcProvider } from "@aios/core";
import { forEachEngine } from "@aios/core/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { authMigrationsFor } from "../migrate-all.js";
import {
  type BareDeps,
  countUsers,
  countUsersWithEmail,
  type Kit,
  makeBareDeps,
  makeKit,
  orgRoleOf,
  schemaConfig,
} from "../testing/kit.js";
import {
  MOCK_CLIENT,
  type MockUser,
  runSsoLogin,
  startMockIdp,
} from "../testing/mock-idp.js";
import { completeWithToken, prepareBootstrap } from "./bootstrap.js";
import { createInvite } from "./invites.js";
import { removeMember } from "./membership.js";
import { publicProviders } from "./sso-rules.js";

const APP = "http://localhost:8787/";
const PASSWORD = "password-user-1";

const provider = (
  issuer: string,
  p: Pick<OidcProvider, "id" | "join" | "trusted">,
): OidcProvider => ({
  ...p,
  issuer,
  ...MOCK_CLIENT,
  domains: ["example.com"],
  defaultRole: "member",
  label: p.id,
});

const location = (r: Response) => r.headers.get("location") ?? "";

/** A database engine with a mock provider running before `setUp` is called with its issuer. */
function withIdp<T>(
  name: string,
  setUp: (
    ctx: Parameters<Parameters<typeof forEachEngine>[1]>[0],
    issuer: string,
  ) => Promise<T>,
  body: (get: () => T) => void,
): void {
  forEachEngine(
    name,
    (ctx) => {
      let idp: Awaited<ReturnType<typeof startMockIdp>> | undefined;
      let value: T | undefined;
      beforeAll(async () => {
        idp = await startMockIdp({ port: 0 });
        value = await setUp(ctx, idp.issuer);
      });
      afterAll(() => idp?.close());
      body(() => {
        if (value === undefined) throw new Error("test: not set up");
        return value;
      });
    },
    { authMigrations: authMigrationsFor(schemaConfig) },
  );
}

/** A user with a password and no member row, made for one test. */
async function passwordUser(kit: Kit, email: string): Promise<string> {
  const { user } = await kit.auth.api.createUser({
    body: { email, password: PASSWORD, name: email },
  });
  return user.id;
}

async function accountsOf(kit: Pick<Kit, "auth">, userId: string) {
  return (await kit.auth.$context).adapter.findMany<{
    providerId: string;
    accessToken: string | null;
    refreshToken: string | null;
  }>({ model: "account", where: [{ field: "userId", value: userId }] });
}

const auditRows = (kit: Kit, type: string) =>
  kit.log.lines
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

withIdp(
  "single sign-on",
  (ctx, issuer) =>
    makeKit(ctx, {
      config: {
        oidcProviders: [
          provider(issuer, { id: "auto", join: "auto", trusted: true }),
          provider(issuer, { id: "invite", join: "invite", trusted: false }),
          provider(issuer, { id: "untrusted", join: "auto", trusted: false }),
          provider(issuer, {
            id: "trusted-invite",
            join: "invite",
            trusted: true,
          }),
        ],
      },
    }),
  (get) => {
    const login = (id: string, user: MockUser) => runSsoLogin(get(), id, user);

    it("an auto-join provider signs a new user in as a member", async () => {
      const kit = get();
      const r = await login("auto", {
        sub: "auto-1",
        email: "dana@example.com",
        name: "Dana",
      });
      expect(r.status).toBe(302);
      expect(location(r)).toBe(APP);
      expect(await orgRoleOf(kit, "dana@example.com")).toBe("member");
    });

    it("an invite-only provider refuses an uninvited user and creates no account", async () => {
      const r = await login("invite", {
        sub: "invite-1",
        email: "uninvited@example.com",
        name: "Uninvited",
      });
      expect(location(r)).toMatch(/error=INVITATION_REQUIRED/);
      expect(await countUsersWithEmail(get(), "uninvited@example.com")).toBe(0);
    });

    it("an invite-only provider admits an invited user with the invited role", async () => {
      const kit = get();
      await createInvite(kit.deps, kit.users.admin, {
        email: "invited@example.com",
        role: "editor",
      });
      const r = await login("invite", {
        sub: "invite-2",
        email: "invited@example.com",
        name: "Invited",
        emailVerified: true,
      });
      expect(location(r)).toBe(APP);
      expect(await orgRoleOf(kit, "invited@example.com")).toBe("editor");
    });

    const invitationStatus = async (kit: Kit, id: string) =>
      (
        await (
          await kit.auth.$context
        ).adapter.findOne<{ status: string }>({
          model: "invitation",
          where: [{ field: "id", value: id }],
        })
      )?.status;

    it("an untrusted invite-only provider that does not verify the email is refused and the invitation stays pending", async () => {
      const kit = get();
      const { id } = await createInvite(kit.deps, kit.users.admin, {
        email: "boss@example.com",
        role: "admin",
      });
      const r = await login("invite", {
        sub: "invite-5",
        email: "boss@example.com",
        name: "Boss",
        emailVerified: false,
      });
      expect(location(r)).toMatch(/error=EMAIL_NOT_VERIFIED/);
      expect(await countUsersWithEmail(kit, "boss@example.com")).toBe(0);
      expect(await invitationStatus(kit, id)).toBe("pending");
    });

    it("an untrusted invite-only provider that sends no email_verified claim is refused", async () => {
      const kit = get();
      const { id } = await createInvite(kit.deps, kit.users.admin, {
        email: "noclaim@example.com",
        role: "member",
      });
      const r = await login("invite", {
        sub: "invite-6",
        email: "noclaim@example.com",
        name: "No claim",
        emailVerified: null,
      });
      expect(location(r)).toMatch(/error=EMAIL_NOT_VERIFIED/);
      expect(await countUsersWithEmail(kit, "noclaim@example.com")).toBe(0);
      expect(await invitationStatus(kit, id)).toBe("pending");
    });

    it("a trusted invite-only provider admits an invited user whose email it did not verify", async () => {
      const kit = get();
      await createInvite(kit.deps, kit.users.admin, {
        email: "trusted-invite@example.com",
        role: "editor",
      });
      const r = await login("trusted-invite", {
        sub: "invite-7",
        email: "trusted-invite@example.com",
        name: "Trusted",
        emailVerified: false,
      });
      expect(location(r)).toBe(APP);
      expect(await orgRoleOf(kit, "trusted-invite@example.com")).toBe("editor");
    });

    it("an auto-join provider refuses an address outside its domains and creates no account", async () => {
      const r = await login("auto", {
        sub: "auto-2",
        email: "guest@other.test",
        name: "Guest",
      });
      expect(location(r)).toMatch(/error=DOMAIN_NOT_ALLOWED/);
      expect(await countUsersWithEmail(get(), "guest@other.test")).toBe(0);
    });

    it("an auto-join provider admits its domain in any letter case", async () => {
      const r = await login("auto", {
        sub: "auto-3",
        email: "casey@Example.COM",
        name: "Casey",
      });
      expect(location(r)).toBe(APP);
      expect(await orgRoleOf(get(), "casey@example.com")).toBe("member");
    });

    it("an untrusted auto-join provider that does not verify an in-domain email is refused and creates no account", async () => {
      const r = await login("untrusted", {
        sub: "auto-4",
        email: "squat@example.com",
        name: "Squat",
        emailVerified: false,
      });
      expect(location(r)).toMatch(/error=EMAIL_NOT_VERIFIED/);
      expect(await countUsersWithEmail(get(), "squat@example.com")).toBe(0);
    });

    it("an untrusted auto-join provider that sends no email_verified claim is refused", async () => {
      const r = await login("untrusted", {
        sub: "auto-5",
        email: "squat-noclaim@example.com",
        name: "Squat",
        emailVerified: null,
      });
      expect(location(r)).toMatch(/error=EMAIL_NOT_VERIFIED/);
      expect(
        await countUsersWithEmail(get(), "squat-noclaim@example.com"),
      ).toBe(0);
    });

    it("an untrusted auto-join provider refuses an unverified address outside its domains as DOMAIN_NOT_ALLOWED", async () => {
      const r = await login("untrusted", {
        sub: "auto-6",
        email: "guest2@other.test",
        name: "Guest",
        emailVerified: false,
      });
      expect(location(r)).toMatch(/error=DOMAIN_NOT_ALLOWED/);
    });

    it("an untrusted auto-join provider that verified the email admits the user", async () => {
      const r = await login("untrusted", {
        sub: "auto-7",
        email: "verified@example.com",
        name: "Verified",
        emailVerified: true,
      });
      expect(location(r)).toBe(APP);
      expect(await orgRoleOf(get(), "verified@example.com")).toBe("member");
    });

    it("a trusted auto-join provider admits a user whose email it did not verify", async () => {
      const r = await login("auto", {
        sub: "auto-8",
        email: "trusted-unverified@example.com",
        name: "Trusted",
        emailVerified: false,
      });
      expect(location(r)).toBe(APP);
      expect(await orgRoleOf(get(), "trusted-unverified@example.com")).toBe(
        "member",
      );
    });

    it("an existing member signs in again through an untrusted provider that does not verify the email", async () => {
      const user = { sub: "auto-9", email: "again@example.com", name: "Again" };
      expect(location(await login("untrusted", user))).toBe(APP);
      const r = await login("untrusted", { ...user, emailVerified: false });
      expect(location(r)).toBe(APP);
    });

    it("an account another provider made is not linked by a trusted provider", async () => {
      const kit = get();
      const victim = "victim@example.com";
      const first = await login("untrusted", {
        sub: "attacker",
        email: victim,
        name: "Victim",
      });
      expect(location(first)).toBe(APP);
      const r = await login("auto", {
        sub: "victim",
        email: victim,
        name: "Victim",
      });
      expect(location(r)).toMatch(/error=ACCOUNT_EXISTS/);
      const user = await (await kit.auth.$context).adapter.findOne<{
        id: string;
      }>({
        model: "user",
        where: [{ field: "email", value: victim }],
      });
      expect(await accountsOf(kit, user?.id ?? "")).toHaveLength(1);
    });

    it("joining through an invitation accepts it and audits invite.accepted", async () => {
      const kit = get();
      const { id } = await createInvite(kit.deps, kit.users.admin, {
        email: "invited-audit@example.com",
        role: "member",
        teamId: kit.teams.t2,
      });
      await login("invite", {
        sub: "invite-3",
        email: "invited-audit@example.com",
        name: "Invited",
      });
      const adapter = (await kit.auth.$context).adapter;
      const invitation = await adapter.findOne<{ status: string }>({
        model: "invitation",
        where: [{ field: "id", value: id }],
      });
      expect(invitation?.status).toBe("accepted");
      const user = await adapter.findOne<{ id: string }>({
        model: "user",
        where: [{ field: "email", value: "invited-audit@example.com" }],
      });
      expect(
        auditRows(kit, "invite.accepted")
          .filter((a) => a.subjectId === id)
          .map((a) => [a.actorId, a.data]),
      ).toEqual([[user?.id, { teamId: kit.teams.t2, role: "member" }]]);
      const teams = await adapter.findMany<{ teamId: string }>({
        model: "teamMember",
        where: [{ field: "userId", value: user?.id ?? "" }],
      });
      expect(teams.map((t) => t.teamId)).toEqual([kit.teams.t2]);
    });

    it("an invited user can sign in a second time", async () => {
      const kit = get();
      await createInvite(kit.deps, kit.users.admin, {
        email: "twice@example.com",
        role: "member",
      });
      const user = {
        sub: "invite-4",
        email: "twice@example.com",
        name: "Twice",
      };
      expect(location(await login("invite", user))).toBe(APP);
      const second = await login("invite", user);
      expect(second.status).toBe(302);
      expect(location(second)).toBe(APP);
    });

    it("a password account is linked for a trusted provider that owns the domain and verified the email", async () => {
      const kit = get();
      const userId = await passwordUser(kit, "link@example.com");
      const r = await login("auto", {
        sub: "link-1",
        email: "link@example.com",
        name: "Link",
      });
      expect(location(r)).toBe(APP);
      expect(await countUsersWithEmail(kit, "link@example.com")).toBe(1);
      expect(await accountsOf(kit, userId)).toHaveLength(2);
    });

    it("it is not linked when the provider is not trusted", async () => {
      const kit = get();
      await passwordUser(kit, "untrusted@example.com");
      const r = await login("untrusted", {
        sub: "link-2",
        email: "untrusted@example.com",
        name: "Untrusted",
      });
      expect(location(r)).toMatch(/error=ACCOUNT_EXISTS/);
    });

    it("it is not linked when the email is not verified by the provider", async () => {
      const kit = get();
      await passwordUser(kit, "unverified@example.com");
      const r = await login("auto", {
        sub: "link-3",
        email: "unverified@example.com",
        name: "Unverified",
        emailVerified: false,
      });
      expect(location(r)).toMatch(/error=ACCOUNT_EXISTS/);
    });

    it("it is not linked for a domain the provider does not own", async () => {
      const kit = get();
      await passwordUser(kit, "elsewhere@example.net");
      const r = await login("auto", {
        sub: "link-4",
        email: "elsewhere@example.net",
        name: "Elsewhere",
      });
      expect(location(r)).toMatch(/error=ACCOUNT_EXISTS/);
    });

    it("a removed member signing in through an auto-join provider is refused and is not a member", async () => {
      const kit = get();
      const userId = await passwordUser(kit, "removed@example.com");
      await kit.auth.api.addMember({
        body: { userId, role: "member", organizationId: kit.organizationId },
      });
      await removeMember(kit.deps, kit.users.owner, userId);
      const r = await login("auto", {
        sub: "removed-1",
        email: "removed@example.com",
        name: "Removed",
      });
      expect(location(r)).toMatch(/error=ACCOUNT_DISABLED/);
      expect(await orgRoleOf(kit, "removed@example.com")).toBeNull();
    });

    it("a stored provider token is not the token the provider issued", async () => {
      const kit = get();
      await login("auto", {
        sub: "tokens-1",
        email: "tokens@example.com",
        name: "Tokens",
      });
      const user = await (await kit.auth.$context).adapter.findOne<{
        id: string;
      }>({
        model: "user",
        where: [{ field: "email", value: "tokens@example.com" }],
      });
      const [account] = await accountsOf(kit, user?.id ?? "");
      // The mock provider issues "access-…" and "refresh-…".
      expect(account?.accessToken).toMatch(/^(?!access-)./);
      expect(account?.refreshToken).toMatch(/^(?!refresh-)./);
    });
  },
);

it("two providers are offered", () => {
  const p = (id: string, label: string): OidcProvider => ({
    ...provider("https://idp.example.com", {
      id,
      join: "auto",
      trusted: false,
    }),
    label,
  });
  const config: Config = {
    ...schemaConfig,
    oidcProviders: [p("entra", "Microsoft"), p("kc", "Keycloak")],
  };
  expect(publicProviders(config)).toEqual([
    { id: "entra", label: "Microsoft" },
    { id: "kc", label: "Keycloak" },
  ]);
});

const FIRST = {
  email: "first@example.com",
  password: "first-admin-secret",
  name: "First",
  organizationName: "Example",
};

withIdp(
  "single sign-on with password login off",
  async (ctx, issuer): Promise<BareDeps> => {
    const b = makeBareDeps(ctx, {
      config: {
        passwordLogin: false,
        oidcProviders: [
          provider(issuer, { id: "auto", join: "auto", trusted: true }),
        ],
      },
    });
    const { token } = await prepareBootstrap(b.deps);
    if (token === undefined) throw new Error("test: no token");
    await completeWithToken(b.deps, { token, ...FIRST });
    return b;
  },
  (get) => {
    it("with password login off, signing in by password is refused", async () => {
      await expect(
        get().auth.api.signInEmail({
          body: { email: FIRST.email, password: FIRST.password },
        }),
      ).rejects.toThrow();
    });

    it("with password login off, the bootstrap administrator signs in through a trusted provider that owns its domain and verified its email", async () => {
      const b = get();
      const r = await runSsoLogin(b, "auto", {
        sub: "first-1",
        email: FIRST.email,
        name: FIRST.name,
      });
      expect(location(r)).toBe(APP);
      expect(await countUsers(b)).toBe(1);
      const members = await (await b.auth.$context).adapter.findMany<{
        role: string;
      }>({ model: "member" });
      expect(members.map((m) => m.role)).toEqual(["owner"]);
    });
  },
);
