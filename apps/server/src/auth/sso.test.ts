import {
  type Config,
  inviteRef,
  type OidcProvider,
  type SamlProvider,
} from "@aios/core";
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
  storedAuditRows,
} from "../testing/kit.js";
import {
  authorizeSso,
  type Fault,
  MOCK_CLIENT,
  type MockIdp,
  type MockUser,
  mockUserParam,
  runSsoLogin,
  s256,
  startMockIdp,
} from "../testing/mock-idp.js";
import { authorize, testClient } from "../testing/oauth.js";
import { completeWithToken, prepareBootstrap } from "./bootstrap.js";
import { createInvite } from "./invites.js";
import { removeMember } from "./membership.js";
import { publicProviders } from "./sso-rules.js";

const APP = "http://localhost:8787/";
const PASSWORD = "password-user-1";

const provider = (
  idp: Pick<MockIdp, "issuer" | "clientId" | "clientSecret">,
  p: Pick<OidcProvider, "id" | "join" | "trusted">,
): OidcProvider => ({
  ...p,
  issuer: idp.issuer,
  clientId: idp.clientId,
  clientSecret: idp.clientSecret,
  domains: ["example.com"],
  defaultRole: "member",
  label: p.id,
});

const location = (r: Response) => r.headers.get("location") ?? "";

/** A database engine with a mock provider running before `setUp` is called with it. */
function withIdp<T>(
  name: string,
  idpOpts: Omit<Parameters<typeof startMockIdp>[0], "port">,
  setUp: (
    ctx: Parameters<Parameters<typeof forEachEngine>[1]>[0],
    idp: MockIdp,
  ) => Promise<T>,
  body: (get: () => T) => void,
): void {
  forEachEngine(
    name,
    (ctx) => {
      let idp: MockIdp | undefined;
      let value: T | undefined;
      beforeAll(async () => {
        idp = await startMockIdp({ port: 0, ...idpOpts });
        value = await setUp(ctx, idp);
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

const matrixKit = (
  ctx: Parameters<Parameters<typeof forEachEngine>[1]>[0],
  idp: MockIdp,
) =>
  makeKit(ctx, {
    config: {
      oidcProviders: [
        provider(idp, { id: "auto", join: "auto", trusted: true }),
        provider(idp, { id: "invite", join: "invite", trusted: false }),
        provider(idp, { id: "untrusted", join: "auto", trusted: false }),
        provider(idp, { id: "trusted-invite", join: "invite", trusted: true }),
      ],
    },
  });

/** The join, link and refusal rules, the same whatever the provider looks like. */
function ruleMatrix(get: () => Kit): void {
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

  it("a trusted provider cannot claim an invitation at an unverified address outside its domains", async () => {
    const kit = get();
    const { id } = await createInvite(kit.deps, kit.users.owner, {
      email: "eve@elsewhere.test",
      role: "admin",
    });
    const eve = {
      sub: "invite-8",
      email: "eve@elsewhere.test",
      name: "Eve",
      emailVerified: false,
    };
    const r = await login("trusted-invite", eve);
    expect(location(r)).toMatch(/error=DOMAIN_NOT_ALLOWED/);
    expect(await countUsersWithEmail(kit, "eve@elsewhere.test")).toBe(0);
    expect(await invitationStatus(kit, id)).toBe("pending");
    const verified = await login("trusted-invite", {
      ...eve,
      emailVerified: true,
    });
    expect(location(verified)).toBe(APP);
    expect(await orgRoleOf(kit, "eve@elsewhere.test")).toBe("admin");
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
    expect(await countUsersWithEmail(get(), "squat-noclaim@example.com")).toBe(
      0,
    );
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
      (await storedAuditRows(kit, "invite.accepted"))
        .filter((a) => a.subjectId === inviteRef(id))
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
}

withIdp("single sign-on", {}, matrixKit, ruleMatrix);

const rowCounts = async (kit: Kit) => {
  const { adapter } = await kit.auth.$context;
  return Promise.all(
    ["user", "session", "member"].map((model) => adapter.count({ model })),
  );
};

/** Signs in expecting a redirect that adds no user, session or member; returns where it went. */
async function refused(
  kit: Kit,
  signIn: () => Promise<Response>,
): Promise<string> {
  const before = await rowCounts(kit);
  const r = await signIn();
  expect(r.status).toBe(302);
  expect(await rowCounts(kit)).toEqual(before);
  return location(r);
}

const nameOf = async (kit: Kit, email: string) =>
  (
    await (
      await kit.auth.$context
    ).adapter.findOne<{ name: string }>({
      model: "user",
      where: [{ field: "email", value: email }],
    })
  )?.name;

/** Each of `:`, `%`, `+`, space and a non-ASCII letter is form-encoded by RFC 6749 section 2.3.1. */
const AWKWARD_SECRET = "p:a%25s+s wörd";

withIdp(
  "single sign-on through an issuer with a path, UserInfo, and a client secret that needs encoding",
  { path: "/realms/test", userInfo: true, clientSecret: AWKWARD_SECRET },
  matrixKit,
  (get) => {
    ruleMatrix(get);

    it("the profile comes from UserInfo", async () => {
      const kit = get();
      const r = await runSsoLogin(
        kit,
        "auto",
        { sub: "ui-1", email: "ui-1@example.com", name: "From the ID token" },
        { userInfo: { name: "From UserInfo" } },
      );
      expect(location(r)).toBe(APP);
      expect(await nameOf(kit, "ui-1@example.com")).toBe("From UserInfo");
    });

    it("a UserInfo subject other than the ID token's is refused and creates nothing", async () => {
      const kit = get();
      const to = await refused(kit, () =>
        runSsoLogin(
          kit,
          "auto",
          { sub: "ui-2", email: "ui-2@example.com", name: "Two" },
          { userInfo: { sub: "someone-else" } },
        ),
      );
      expect(to).toMatch(
        /error_description=id_token_userinfo_subject_mismatch/,
      );
    });

    it("the ID token's email_verified true wins over UserInfo's false", async () => {
      const r = await runSsoLogin(
        get(),
        "untrusted",
        { sub: "ui-3", email: "ui-3@example.com", name: "Three" },
        { userInfo: { email_verified: false } },
      );
      expect(location(r)).toBe(APP);
    });

    it("the ID token's email_verified false wins over UserInfo's true", async () => {
      const kit = get();
      const to = await refused(kit, () =>
        runSsoLogin(
          kit,
          "untrusted",
          {
            sub: "ui-4",
            email: "ui-4@example.com",
            name: "Four",
            emailVerified: false,
          },
          { userInfo: { email_verified: true } },
        ),
      );
      expect(to).toMatch(/error=EMAIL_NOT_VERIFIED/);
    });

    it("an address UserInfo reports unverified is not vouched for by the ID token's verification of another address", async () => {
      const kit = get();
      const to = await refused(kit, () =>
        runSsoLogin(
          kit,
          "untrusted",
          { sub: "ui-5", email: "ui-5-old@example.com", name: "Five" },
          {
            userInfo: { email: "ui-5-new@example.com", email_verified: false },
          },
        ),
      );
      expect(to).toMatch(/error=/);
      expect(await countUsersWithEmail(kit, "ui-5-new@example.com")).toBe(0);
    });
  },
);

withIdp(
  "single sign-on with a misbehaving provider",
  {},
  (ctx, idp) =>
    makeKit(ctx, {
      config: {
        oidcProviders: [
          provider(idp, { id: "auto", join: "auto", trusted: true }),
        ],
      },
    }),
  (get) => {
    let n = 0;
    const someone = (): MockUser => {
      n += 1;
      return { sub: `bad-${n}`, email: `bad-${n}@example.com`, name: "Bad" };
    };
    const now = () => Math.floor(Date.now() / 1000);
    // Better Auth allows 30 seconds of clock skew on exp, nbf and iat. The
    // jose error it logs shows the token was refused for the intended reason.
    const forged: [string, () => Fault, string][] = [
      [
        "another issuer",
        () => ({ idToken: { iss: "http://127.0.0.1:1" } }),
        "JWTClaimValidationFailed",
      ],
      [
        "another audience",
        () => ({ idToken: { aud: "another-client" } }),
        "JWTClaimValidationFailed",
      ],
      [
        "an expiry 40 seconds ago",
        () => ({ idToken: { exp: now() - 40 } }),
        "JWTExpired",
      ],
      [
        "no expiry",
        () => ({ idToken: { exp: null } }),
        "JWTClaimValidationFailed",
      ],
      [
        "a not-before an hour ahead",
        () => ({ idToken: { nbf: now() + 3600 } }),
        "JWTClaimValidationFailed",
      ],
      [
        "a key not in the JWKS",
        () => ({ signer: "unknown-kid" }),
        "JWKSNoMatchingKey",
      ],
      [
        "another key under the JWKS key's kid",
        () => ({ signer: "wrong-key" }),
        "JWSSignatureVerificationFailed",
      ],
      ["alg none", () => ({ signer: "none" }), "JOSENotSupported"],
      [
        "HS256 keyed with the RSA public key",
        () => ({ signer: "hs256-public-key" }),
        "JOSENotSupported",
      ],
    ];
    for (const [what, fault, reason] of forged) {
      it(`an ID token with ${what} is refused and creates nothing`, async () => {
        const kit = get();
        const to = await refused(kit, () =>
          runSsoLogin(kit, "auto", someone(), fault()),
        );
        expect(to).toMatch(
          /\/sign-in\?error=invalid_provider&error_description=token_not_verified$/,
        );
        expect(kit.log.lines.at(-1)).toContain(reason);
      });
    }

    it("an ID token that expired 20 seconds ago, within the clock skew, is accepted", async () => {
      const r = await runSsoLogin(get(), "auto", someone(), {
        idToken: { exp: now() - 20 },
      });
      expect(location(r)).toBe(APP);
    });

    // jose checks a future iat only when given maxTokenAge, which Better Auth is not.
    it("an ID token issued an hour ahead is accepted", async () => {
      const r = await runSsoLogin(get(), "auto", someone(), {
        idToken: { iat: now() + 3600 },
      });
      expect(location(r)).toBe(APP);
    });

    it("sign-in sends no nonce, so an ID token's nonce is not checked", async () => {
      const a = await authorizeSso(get(), "auto", someone(), {
        idToken: { nonce: "not-one-the-client-sent" },
      });
      expect(a.url.searchParams.has("nonce")).toBe(false);
      expect(location(await a.callback())).toBe(APP);
    });

    it("a replayed callback is refused and creates nothing", async () => {
      const kit = get();
      const a = await authorizeSso(kit, "auto", someone());
      expect(location(await a.callback())).toBe(APP);
      // Refused on its spent state, before the code goes back to the provider.
      expect(await refused(kit, a.callback)).toMatch(/error=state_mismatch$/);
    });

    // The sign-in page now returns a provider sign-in to /sign-in with the
    // app's query. OpenID Connect still continues to consent on its own.
    it("an app's authorize request continues after an OpenID Connect sign-in", async () => {
      const kit = get();
      const authorized = await authorize(kit, testClient(kit), null, [
        "notes:org:read",
      ]);
      const oauthQuery = new URL(location(authorized), "http://x").search.slice(
        1,
      );
      const a = await authorizeSso(
        kit,
        "auto",
        someone(),
        undefined,
        `/sign-in?${oauthQuery}`,
        oauthQuery,
      );
      expect(location(await a.callback())).toMatch(
        /^(http:\/\/localhost:8787)?\/consent\?/,
      );
    });

    it("a provider's access_denied ends at the sign-in page and creates nothing", async () => {
      const kit = get();
      const to = await refused(kit, () =>
        runSsoLogin(kit, "auto", someone(), { deny: "access_denied" }),
      );
      expect(to).toMatch(
        new RegExp(
          `^${kit.deps.config.publicUrl}/sign-in\\?error=access_denied&`,
        ),
      );
    });
  },
);

// Talks to the mock provider alone, so no database engine is involved.
it("the mock provider spends a code once, checks the PKCE verifier, and decodes Basic credentials as RFC 6749 says", async () => {
  const idp = await startMockIdp({ port: 0, clientSecret: AWKWARD_SECRET });
  const form = (v: string) => new URLSearchParams({ v }).toString().slice(2);
  const basic = (pair: string) =>
    `Basic ${Buffer.from(pair).toString("base64")}`;
  const rfc = basic(`${form(idp.clientId)}:${form(idp.clientSecret)}`);
  const verifier = "v".repeat(43);
  const redirectUri = "http://localhost/cb";
  const code = async () => {
    const q = new URLSearchParams({
      client_id: idp.clientId,
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: s256(verifier),
      redirect_uri: redirectUri,
      state: "s",
      mock_user: mockUserParam({ sub: "m", email: "m@example.com", name: "M" }),
    });
    const r = await fetch(`${idp.issuer}/authorize?${q}`, {
      redirect: "manual",
    });
    return new URL(r.headers.get("location") ?? "").searchParams.get("code");
  };
  const token = async (c: string | null, v: string, authorization = rfc) =>
    (
      await fetch(`${idp.issuer}/token`, {
        method: "POST",
        headers: { authorization },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: c ?? "",
          redirect_uri: redirectUri,
          code_verifier: v,
        }),
      })
    ).status;
  try {
    const once = await code();
    expect(await token(once, verifier)).toBe(200);
    expect(await token(once, verifier)).toBe(400);
    expect(await token(await code(), "w".repeat(43))).toBe(400);
    const raw = basic(`${idp.clientId}:${idp.clientSecret}`);
    expect(await token(await code(), verifier, raw)).toBe(401);
  } finally {
    await idp.close();
  }
});

it("providers of both kinds are offered", async () => {
  const p = (id: string, label: string): OidcProvider => ({
    ...provider(
      { issuer: "https://idp.example.com", ...MOCK_CLIENT },
      {
        id,
        join: "auto",
        trusted: false,
      },
    ),
    label,
  });
  const saml = (id: string, label: string): SamlProvider => ({
    id,
    label,
    domains: ["example.com"],
    join: "auto",
    defaultRole: "member",
    trusted: true,
    entityId: "https://idp.example.com/saml",
    ssoUrl: "https://idp.example.com/saml/sso",
    certificates: [],
    emailAttribute: "email",
    nameAttribute: "displayName",
  });
  const config: Config = {
    ...schemaConfig,
    oidcProviders: [p("entra", "Microsoft"), p("kc", "Keycloak")],
    samlProviders: [saml("okta", "Okta")],
  };
  // No stored provider: the deployment's are listed in order.
  const auth = {
    $context: Promise.resolve({ adapter: { findMany: async () => [] } }),
  };
  expect(await publicProviders({ config, auth })).toEqual([
    { id: "entra", label: "Microsoft" },
    { id: "kc", label: "Keycloak" },
    { id: "okta", label: "Okta" },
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
  {},
  async (ctx, idp): Promise<BareDeps> => {
    const b = makeBareDeps(ctx, {
      config: {
        passwordLogin: false,
        oidcProviders: [
          provider(idp, { id: "auto", join: "auto", trusted: true }),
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
