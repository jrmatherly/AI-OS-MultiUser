import type { Db, SamlProvider } from "@aios/core";
import { sql, withSystem, withUser } from "@aios/core";
import { forEachEngine } from "@aios/core/testing";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { expect, it } from "vitest";
import { authStatements, migrateAll } from "../migrate-all.js";
import {
  forEachServerEngine,
  type Kit,
  newMember,
  schemaConfig,
  storedAuditRows,
} from "../testing/kit.js";
import { runSamlLogin, startMockSaml } from "../testing/mock-saml.js";
import { authorize, codeOf, exchange, testClient } from "../testing/oauth.js";
import { softAuthenticator } from "../testing/soft-authenticator.js";
import { createAuth } from "./auth.js";
import { removeMember } from "./membership.js";
import { PASSKEY_PATHS } from "./passkeys.js";

// The kit's PUBLIC_URL is http://localhost:8787.
const RP = "localhost";
const ORIGIN = "http://localhost:8787";

type Key = ReturnType<typeof softAuthenticator>;
type Cookied = { headers: Headers };

/** Cookies kept across a ceremony's requests, as a browser keeps them. */
function jar(cookie = "") {
  const cookies = new Map<string, string>();
  const put = (kv: string) => {
    const i = kv.indexOf("=");
    if (i > 0) cookies.set(kv.slice(0, i), kv.slice(i + 1));
  };
  for (const kv of cookie.split("; ")) put(kv);
  const header = () =>
    [...cookies]
      .filter(([, v]) => v !== "")
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  return {
    header,
    take(r: Response) {
      for (const c of r.headers.getSetCookie()) put(c.split(";")[0] ?? "");
    },
    hasSession: () =>
      [...cookies].some(([k, v]) => k.includes("session_token") && v !== ""),
    asUser: (): Cookied => ({ headers: new Headers({ cookie: header() }) }),
  };
}
type Jar = ReturnType<typeof jar>;

async function call(
  kit: Kit,
  j: Jar,
  method: string,
  path: string,
  body?: unknown,
  origin = ORIGIN,
): Promise<Response> {
  const headers = new Headers({ origin });
  const cookie = j.header();
  if (cookie !== "") headers.set("cookie", cookie);
  if (body !== undefined) headers.set("content-type", "application/json");
  const r = await kit.app.request(
    `${kit.deps.config.publicUrl}/api/auth${path}`,
    {
      method,
      headers,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    },
  );
  j.take(r);
  return r;
}

const challengeOf = async (r: Response) =>
  ((await r.json()) as { challenge: string }).challenge;

/** A new key's registration for the signed-in `user`: the verify answer. */
async function register(
  kit: Kit,
  user: Cookied,
  key: Key = softAuthenticator(RP),
): Promise<Response> {
  const j = jar(user.headers.get("cookie") ?? "");
  const options = await call(
    kit,
    j,
    "GET",
    "/passkey/generate-register-options",
  );
  expect(options.status).toBe(200);
  return call(kit, j, "POST", "/passkey/verify-registration", {
    response: key.register(await challengeOf(options), ORIGIN),
  });
}

/** A key registered for `user`. */
async function registered(kit: Kit, user: Cookied): Promise<Key> {
  const key = softAuthenticator(RP);
  expect((await register(kit, user, key)).status).toBe(200);
  return key;
}

/** A sign-in with `key` from a browser with no session. */
async function passkeySignIn(
  kit: Kit,
  key: Key,
  opts: {
    origin?: string;
    userVerified?: boolean;
    body?: Record<string, unknown>;
  } = {},
) {
  const j = jar();
  const origin = opts.origin ?? ORIGIN;
  const options = await call(
    kit,
    j,
    "GET",
    "/passkey/generate-authenticate-options",
    undefined,
    origin,
  );
  expect(options.status).toBe(200);
  const response = key.assert(await challengeOf(options), origin, {
    userVerified: opts.userVerified,
  });
  const r = await call(
    kit,
    j,
    "POST",
    "/passkey/verify-authentication",
    { response, ...opts.body },
    origin,
  );
  const body = (await r.json().catch(() => ({}))) as {
    code?: string;
    url?: string;
  };
  return { status: r.status, body, session: j.hasSession(), user: j.asUser() };
}

const adapterOf = async (kit: Kit) => (await kit.auth.$context).adapter;

const passkeyRows = async (kit: Kit, userId: string) =>
  (await adapterOf(kit)).count({
    model: "passkey",
    where: [{ field: "userId", value: userId }],
  });

const removedRows = async (kit: Kit, userId: string) =>
  (await storedAuditRows(kit, "passkey.removed")).filter(
    (r) => r.subjectId === userId,
  );

const me = async (kit: Kit, user: Cookied) => {
  const r = await kit.request(user, "GET", "/api/me");
  expect(r.status).toBe(200);
  return (await r.json()) as { passkeysRemoved: boolean };
};

const removeAsAdmin = (kit: Kit, caller: Cookied, userId: string) =>
  kit.request(caller, "DELETE", `/api/admin/users/${userId}/passkeys`);

const saml = startMockSaml();
const TOKENS = ["5".repeat(64)];

const samlProvider = (id: string): SamlProvider => ({
  id,
  label: id,
  domains: ["example.com"],
  join: "auto",
  defaultRole: "member",
  trusted: true,
  entityId: saml.entityId,
  ssoUrl: saml.ssoUrl,
  certificates: [saml.certificate],
  emailAttribute: "email",
  nameAttribute: "displayName",
});

/** Through the app as a directory sends it. */
async function scimRequest(
  kit: Kit,
  method: string,
  path: string,
  body: unknown,
): Promise<Response> {
  return kit.app.request(
    `${kit.deps.config.publicUrl}/api/auth/scim/v2${path}`,
    {
      method,
      headers: {
        authorization: `Bearer ${TOKENS[0]}`,
        "content-type": "application/scim+json",
      },
      body: JSON.stringify(body),
    },
  );
}

const setActive = (kit: Kit, scimId: string, active: boolean) =>
  scimRequest(kit, "PATCH", `/Users/${scimId}`, {
    schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
    Operations: [{ op: "replace", path: "active", value: active }],
  });

const methodOf = (path: string) =>
  /\/(generate-|list-)/.test(path) ? "GET" : "POST";

forEachServerEngine("passkeys turned off", (get) => {
  it("with passkeys off every passkey path answers 404, and sign-in options say so", async () => {
    const kit = get();
    const api = kit.auth.api as unknown as Record<string, { path?: string }>;
    const plugin = Object.values(api)
      .map((e) => e?.path)
      .filter((p): p is string => p?.startsWith("/passkey/") === true);
    expect([...PASSKEY_PATHS].sort()).toEqual([...new Set(plugin)].sort());
    expect(PASSKEY_PATHS).toHaveLength(7);
    for (const path of PASSKEY_PATHS) {
      const r = await call(
        kit,
        jar(kit.users.alice.headers.get("cookie") ?? ""),
        methodOf(path),
        path,
        methodOf(path) === "POST" ? {} : undefined,
      );
      expect({ path, status: r.status }).toEqual({ path, status: 404 });
    }
    const options = await kit.request(null, "GET", "/api/sign-in-options");
    expect(await options.json()).toMatchObject({ passkey: false });
  });
});

forEachServerEngine(
  "passkey sign-in",
  (get) => {
    it("sign-in options say passkeys are on", async () => {
      const r = await get().request(null, "GET", "/api/sign-in-options");
      expect(await r.json()).toMatchObject({ passkey: true });
    });

    it("a signed-in person registers a passkey and signs in with it", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const key = await registered(kit, m);
      const out = await kit.request(m, "POST", "/api/auth/sign-out", {});
      expect(out.status).toBe(200);
      const signed = await passkeySignIn(kit, key);
      expect(signed.status).toBe(200);
      expect(signed.session).toBe(true);
      expect((await kit.request(signed.user, "GET", "/api/me")).status).toBe(
        200,
      );
      const added = (await storedAuditRows(kit, "passkey.added")).filter(
        (r) => r.actorId === m.id,
      );
      expect(added).toEqual([{ actorId: m.id, subjectId: null, data: {} }]);
      const signIns = (await storedAuditRows(kit, "sign-in")).filter(
        (r) => r.actorId === m.id,
      );
      expect(signIns.at(-1)?.data).toEqual({ method: "passkey" });
    });

    it("registering without a session is refused", async () => {
      const r = await call(
        get(),
        jar(),
        "GET",
        "/passkey/generate-register-options",
      );
      expect(r.status).toBe(401);
    });

    it("registering needs a sign-in from the last ten minutes", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      await (await adapterOf(kit)).update({
        model: "session",
        where: [{ field: "id", value: m.actor.sessionId }],
        update: { createdAt: new Date(Date.now() - 11 * 60_000) },
      });
      const r = await call(
        kit,
        jar(m.headers.get("cookie") ?? ""),
        "GET",
        "/passkey/generate-register-options",
      );
      expect(r.status).toBe(403);
      expect(await r.json()).toMatchObject({ code: "SESSION_NOT_FRESH" });
    });

    it("a passkey that did not verify the user is refused", async () => {
      const kit = get();
      const key = await registered(kit, await newMember(kit, "member"));
      const signed = await passkeySignIn(kit, key, { userVerified: false });
      expect({ status: signed.status, code: signed.body.code }).toEqual({
        status: 400,
        code: "AUTHENTICATION_FAILED",
      });
      expect(signed.session).toBe(false);
    });

    it("a ceremony from a provider's origin is refused though that origin is trusted", async () => {
      const kit = get();
      const key = await registered(kit, await newMember(kit, "member"));
      const signed = await passkeySignIn(kit, key, {
        origin: "https://idp.example.com",
      });
      expect({ status: signed.status, code: signed.body.code }).toEqual({
        status: 400,
        code: "AUTHENTICATION_FAILED",
      });
      expect(signed.session).toBe(false);
    });

    it("a banned person's passkey is refused", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const key = await registered(kit, m);
      await removeMember(kit.deps, kit.users.admin, m.id);
      const signed = await passkeySignIn(kit, key);
      expect(signed.body.code).toBe("BANNED_USER");
      expect(signed.session).toBe(false);
    });

    it("a deprovisioned person's passkey is gone and stays gone", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const key = await registered(kit, m);
      const pushed = await scimRequest(kit, "POST", "/Users", {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
        userName: m.email,
        externalId: `x-${m.id}`,
        emails: [{ value: m.email, primary: true }],
        active: true,
      });
      expect(pushed.status).toBe(201);
      const { id: scimId } = (await pushed.json()) as { id: string };
      expect((await setActive(kit, scimId, false)).status).toBe(200);
      expect(await passkeyRows(kit, m.id)).toBe(0);
      expect((await setActive(kit, scimId, true)).status).toBe(200);
      const signed = await passkeySignIn(kit, key);
      expect({ status: signed.status, code: signed.body.code }).toEqual({
        status: 401,
        code: "PASSKEY_NOT_FOUND",
      });
      expect(signed.session).toBe(false);
    });

    it("an administrator removes a member's passkeys, and the member is told", async () => {
      const kit = get();
      const email = "provider-only@example.com";
      const signedIn = await runSamlLogin(kit, saml, "other", {
        nameId: "provider-only",
        attributes: { email },
      });
      const she = jar();
      she.take(signedIn);
      expect(she.hasSession()).toBe(true);
      const her = she.asUser();
      const user = await (await adapterOf(kit)).findOne<{ id: string }>({
        model: "user",
        where: [{ field: "email", value: email }],
      });
      if (user === null) throw new Error("test: no provider user");
      const ctx = await kit.auth.$context;
      expect(await ctx.internalAdapter.findCredentialAccount(user.id)).toBe(
        null,
      );
      await registered(kit, her);
      const sent = kit.mail.sent.length;

      const r = await removeAsAdmin(kit, kit.users.admin, user.id);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ passkeys: 1 });
      expect(await passkeyRows(kit, user.id)).toBe(0);
      expect(await removedRows(kit, user.id)).toEqual([
        {
          actorId: kit.users.admin.id,
          subjectId: user.id,
          data: { by: "admin", passkeys: 1 },
        },
      ]);
      expect(await me(kit, her)).toMatchObject({ passkeysRemoved: true });
      const mails = kit.mail.sent.slice(sent);
      expect(mails.map((m) => [m.to, m.subject])).toEqual([
        [email, "Your passkeys were removed"],
      ]);
      expect(mails[0]?.text).toContain(kit.deps.config.publicUrl);

      await registered(kit, her);
      expect(await me(kit, her)).toMatchObject({ passkeysRemoved: false });
    });

    it("a mail that fails leaves the removal standing", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      await registered(kit, m);
      kit.mail.failNext();
      const r = await removeAsAdmin(kit, kit.users.admin, m.id);
      expect(r.status).toBe(200);
      expect(await passkeyRows(kit, m.id)).toBe(0);
      expect(await me(kit, m)).toMatchObject({ passkeysRemoved: true });
      expect(kit.log.text()).not.toContain(m.email);
    });

    it("only an owner removes an owner's or an administrator's passkeys", async () => {
      const kit = get();
      const owner = await newMember(kit, "owner");
      const admin = await newMember(kit, "admin");
      await registered(kit, owner);
      await registered(kit, admin);
      for (const target of [owner, admin]) {
        const r = await removeAsAdmin(kit, kit.users.admin, target.id);
        expect(r.status).toBe(403);
        expect(await passkeyRows(kit, target.id)).toBe(1);
      }
      const r = await removeAsAdmin(kit, kit.users.owner, admin.id);
      expect(r.status).toBe(200);
      expect(await passkeyRows(kit, admin.id)).toBe(0);
    });

    it("nobody uses the administrator's route on their own passkeys", async () => {
      const kit = get();
      for (const role of ["owner", "admin"] as const) {
        const self = await newMember(kit, role);
        await registered(kit, self);
        const r = await removeAsAdmin(kit, self, self.id);
        expect({ role, status: r.status }).toEqual({ role, status: 403 });
        expect(await passkeyRows(kit, self.id)).toBe(1);
      }
    });

    it("an editor and a member cannot remove anyone's passkeys", async () => {
      const kit = get();
      const target = await newMember(kit, "member");
      await registered(kit, target);
      for (const role of ["editor", "member"] as const) {
        const caller = await newMember(kit, role);
        const r = await removeAsAdmin(kit, caller, target.id);
        expect({ role, status: r.status }).toEqual({ role, status: 404 });
      }
      expect(await passkeyRows(kit, target.id)).toBe(1);
    });

    it("a removal with nothing to remove tells nobody", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const sent = kit.mail.sent.length;
      const r = await removeAsAdmin(kit, kit.users.admin, m.id);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ passkeys: 0 });
      expect(await removedRows(kit, m.id)).toEqual([]);
      expect(kit.mail.sent.slice(sent)).toEqual([]);
      expect(await me(kit, m)).toMatchObject({ passkeysRemoved: false });
    });

    it("a held person who signs in with a passkey is still held", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const key = await registered(kit, m);
      await (await adapterOf(kit)).update({
        model: "user",
        where: [{ field: "id", value: m.id }],
        update: { mustChangePassword: true },
      });
      const signed = await passkeySignIn(kit, key);
      expect(signed.status).toBe(200);
      const notes = await kit.request(signed.user, "GET", "/api/notes");
      expect(notes.status).toBe(403);
      expect(await notes.json()).toMatchObject({
        error: { code: "PASSWORD_CHANGE_REQUIRED" },
      });
    });

    it("changing the password removes the passkeys", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      await registered(kit, m);
      const r = await kit.request(m, "POST", "/api/auth/change-password", {
        currentPassword: m.password,
        newPassword: "a-new-long-password",
      });
      expect(r.status).toBe(200);
      expect(await passkeyRows(kit, m.id)).toBe(0);
      expect(await removedRows(kit, m.id)).toEqual([
        {
          actorId: m.id,
          subjectId: m.id,
          data: { by: "password", passkeys: 1 },
        },
      ]);
    });

    it("a reset by mail removes them", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      await registered(kit, m);
      const before = kit.mail.sent.length;
      await kit.auth.api.requestPasswordReset({ body: { email: m.email } });
      const token = kit.mail.sent
        .slice(before)[0]
        ?.text.match(/reset-password\/([^?\s]+)/)?.[1];
      await kit.auth.api.resetPassword({
        body: { newPassword: "a-new-long-password", token },
      });
      expect(await passkeyRows(kit, m.id)).toBe(0);
      // As the connections a reset by mail ends are recorded.
      expect(await removedRows(kit, m.id)).toEqual([
        {
          actorId: m.id,
          subjectId: m.id,
          data: { by: "password", passkeys: 1 },
        },
      ]);
    });

    it("an administrator's reset removes them", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      await registered(kit, m);
      const r = await kit.request(
        kit.users.admin,
        "POST",
        `/api/admin/users/${m.id}/reset-password`,
      );
      expect(r.status).toBe(200);
      expect(await passkeyRows(kit, m.id)).toBe(0);
      expect(await removedRows(kit, m.id)).toEqual([
        {
          actorId: kit.users.admin.id,
          subjectId: m.id,
          data: { by: "reset", passkeys: 1 },
        },
      ]);
    });

    it("a person removes their own passkey and cannot remove another's", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const other = await newMember(kit, "member");
      await registered(kit, m);
      await registered(kit, other);
      const idOf = async (userId: string) =>
        (
          await (
            await adapterOf(kit)
          ).findOne<{ id: string }>({
            model: "passkey",
            where: [{ field: "userId", value: userId }],
          })
        )?.id;
      const theirs = await idOf(other.id);
      const refused = await kit.request(
        m,
        "POST",
        "/api/auth/passkey/delete-passkey",
        { id: theirs },
      );
      expect(refused.status).toBe(401);
      expect(await passkeyRows(kit, other.id)).toBe(1);

      const r = await kit.request(
        m,
        "POST",
        "/api/auth/passkey/delete-passkey",
        {
          id: await idOf(m.id),
        },
      );
      expect(r.status).toBe(200);
      expect(await passkeyRows(kit, m.id)).toBe(0);
      expect(await removedRows(kit, m.id)).toEqual([
        { actorId: m.id, subjectId: m.id, data: { by: "self", passkeys: 1 } },
      ]);
      expect(await removedRows(kit, other.id)).toEqual([]);
    });

    it("a passkey sign-in continues an app's authorize request", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const key = await registered(kit, m);
      const client = testClient(kit);
      const login = await authorize(kit, client, null, [
        "notes:org:read",
        "offline_access",
      ]);
      const location = new URL(login.headers.get("location") ?? "", ORIGIN);
      expect(location.pathname).toBe("/sign-in");
      const oauthQuery = location.search.slice(1);

      const signed = await passkeySignIn(kit, key, {
        body: { oauth_query: oauthQuery },
      });
      expect(signed.status).toBe(200);
      const next = new URL(signed.body.url ?? "", ORIGIN);
      expect(next.pathname).toBe("/consent");

      const consented = await kit.request(
        signed.user,
        "POST",
        "/api/auth/oauth2/consent",
        { accept: true, oauth_query: next.search.slice(1) },
      );
      const code = codeOf(
        ((await consented.json()) as { url?: string }).url ?? null,
      );
      expect(code).not.toBeNull();
      expect((await exchange(kit, client, code ?? "")).status).toBe(200);
    });

    it("aios_app cannot read passkeys", async () => {
      const kit = get();
      await expect(
        withUser(kit.deps.db, kit.users.alice.id, (trx) =>
          sql`select * from auth.passkey`.execute(trx),
        ),
      ).rejects.toThrow(/permission denied/);
    });
  },
  {
    withMail: true,
    config: {
      passkeys: true,
      oidcProviders: [
        {
          id: "oidc",
          label: "OIDC",
          issuer: "https://idp.example.com",
          clientId: "client",
          clientSecret: "secret",
          domains: ["example.org"],
          join: "invite",
          defaultRole: "member",
          trusted: false,
        },
      ],
      samlProviders: [samlProvider("idp"), samlProvider("other")],
      scim: { tokens: TOKENS, providerId: "idp" },
    },
  },
);

/** The auth instance without the passkey plugin or the field: phase 3's schema for these. */
function phase3Auth(db: Db) {
  const { options } = createAuth({
    config: schemaConfig,
    db,
    keyBus: { dropSession() {}, dropUser() {} },
    audit: async () => {},
    onAccessChange: () => {},
  });
  const { passkeysRemoved: _, ...fields } = options.user.additionalFields;
  // cimd registered itself with the provider when the first instance was
  // built, and a second build would register it again. It owns no table.
  return betterAuth({
    ...options,
    user: { ...options.user, additionalFields: fields },
    plugins: options.plugins.filter(
      (p) => p.id !== "passkey" && p.id !== "cimd",
    ),
  });
}

const passkeyTable = async (db: Db) =>
  (
    await withSystem(db, (trx) =>
      sql<{
        found: boolean;
      }>`select to_regclass('auth.passkey') is not null as found`.execute(trx),
    )
  ).rows[0]?.found;

forEachEngine(
  "the auth migrations run on a database that already holds phase 3 data",
  (ctx) => {
    it("adds the passkey table and the user's flag, and keeps the user", async () => {
      expect(await passkeyTable(ctx.db)).toBe(false);
      const { user } = await phase3Auth(ctx.db).api.createUser({
        body: {
          email: "before@example.com",
          password: "before-secret-1",
          name: "before",
        },
      });

      await expect(migrateAll(ctx.config)).resolves.toBeUndefined();

      expect(await passkeyTable(ctx.db)).toBe(true);
      const adapter = (
        await createAuth({
          config: schemaConfig,
          db: ctx.db,
          keyBus: { dropSession() {}, dropUser() {} },
          audit: async () => {},
          onAccessChange: () => {},
        }).$context
      ).adapter;
      const found = await adapter.findOne<{
        email: string;
        passkeysRemoved: boolean;
      }>({
        model: "user",
        where: [{ field: "id", value: user.id }],
      });
      expect(found).toMatchObject({
        email: "before@example.com",
        passkeysRemoved: false,
      });
    });
  },
  {
    authMigrations: async (db) => {
      const { compileMigrations } = await getMigrations(phase3Auth(db).options);
      return authStatements(await compileMigrations());
    },
  },
);
