import type { Caller, Db, OidcProvider, SamlProvider } from "@aios/core";
import { sql, withSystem, withUser } from "@aios/core";
import { forEachEngine } from "@aios/core/testing";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  authMigrationsFor,
  authStatements,
  migrateAll,
} from "../migrate-all.js";
import {
  countUsers,
  countUsersWithEmail,
  findUser,
  forEachServerEngine,
  type Kit,
  makeKit,
  newMember,
  orgRoleOf,
  schemaConfig,
  setupPersonal,
  storedAuditRows,
  unlockAs,
} from "../testing/kit.js";
import {
  type MockIdp,
  runSsoLogin,
  startMockIdp,
} from "../testing/mock-idp.js";
import { runSamlLogin, startMockSaml } from "../testing/mock-saml.js";
import { createAuth } from "./auth.js";
import { createInvite } from "./invites.js";
import { removeMember } from "./membership.js";
import { DIRECTORY_BAN } from "./scim.js";

// 150 requests in a row outlast the default 5 seconds on PostgreSQL under the whole suite.
const LONG = 60_000;

const TOKENS = ["1".repeat(64), "2".repeat(64)];
const WRONG = "9".repeat(64);

const saml = startMockSaml();

const samlProvider = (
  id: string,
  p: Partial<SamlProvider> = {},
): SamlProvider => ({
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
  ...p,
});

/** The provider the directory is paired with. Its join rule would refuse a stranger. */
const idp = samlProvider("idp", { join: "invite", defaultRole: "editor" });

const config = {
  samlProviders: [idp, samlProvider("other")],
  scim: { tokens: TOKENS, providerId: "idp" },
};

let addressSeq = 0;
const newAddress = () => {
  addressSeq += 1;
  return `198.51.100.${addressSeq}`;
};

/** Through the app as a directory sends it: no Origin, no cookie. */
async function scimRequest(
  kit: Kit,
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; address?: string } = {},
): Promise<Response> {
  const headers = new Headers({ "x-real-ip": opts.address ?? newAddress() });
  if (opts.token !== undefined) {
    headers.set("authorization", `Bearer ${opts.token}`);
  }
  if (opts.body !== undefined) {
    headers.set("content-type", "application/scim+json");
  }
  return kit.app.request(
    `${kit.deps.config.publicUrl}/api/auth/scim/v2${path}`,
    {
      method,
      headers,
      ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
    },
  );
}

let userSeq = 0;
const scimUser = () => {
  userSeq += 1;
  const email = `pushed-${userSeq}@example.com`;
  return {
    email,
    body: {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: email,
      externalId: `ext-${userSeq}`,
      emails: [{ value: email, primary: true }],
      active: true,
    },
  };
};

forEachServerEngine(
  "the SCIM endpoint",
  (get) => {
    it("without a token the list is refused", async () => {
      const r = await scimRequest(get(), "GET", "/Users");
      expect(r.status).toBe(401);
    });

    it("a wrong token is refused", async () => {
      const r = await scimRequest(get(), "GET", "/Users", { token: WRONG });
      expect(r.status).toBe(401);
    });

    it("a refused token is logged without the token", async () => {
      const kit = get();
      await scimRequest(kit, "GET", "/Users", { token: WRONG });
      const text = kit.log.text();
      expect(text).toContain("refused for its token");
      expect(text).not.toContain(WRONG);
    });

    it("each configured token lists users", async () => {
      for (const token of TOKENS) {
        const r = await scimRequest(get(), "GET", "/Users", { token });
        expect(r.status).toBe(200);
        expect(
          ((await r.json()) as { totalResults: number }).totalResults,
        ).toBe(0);
      }
    });

    it("a create through the app makes a user", async () => {
      const kit = get();
      const { email, body } = scimUser();
      const r = await scimRequest(kit, "POST", "/Users", {
        token: TOKENS[0],
        body,
      });
      expect(r.status).toBe(201);
      expect(await countUsersWithEmail(kit, email)).toBe(1);
    });

    it("the token cannot write groups and can list them", async () => {
      const kit = get();
      const write = await scimRequest(kit, "POST", "/Groups", {
        token: TOKENS[1],
        body: {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
          displayName: "Engineering",
        },
      });
      expect(write.status).toBe(403);
      const list = await scimRequest(kit, "GET", "/Groups", {
        token: TOKENS[1],
      });
      expect(list.status).toBe(200);
    });

    it("discovery answers without a token", async () => {
      const r = await scimRequest(get(), "GET", "/ServiceProviderConfig");
      expect(r.status).toBe(200);
    });

    it(
      "150 creates in a row from one address are not rate limited",
      async () => {
        const kit = get();
        const address = newAddress();
        const statuses: number[] = [];
        for (let i = 0; i < 150; i++) {
          const r = await scimRequest(kit, "POST", "/Users", {
            token: TOKENS[0],
            body: scimUser().body,
            address,
          });
          statuses.push(r.status);
        }
        expect(statuses).not.toContain(429);
      },
      LONG,
    );

    it(
      "150 reads of one person from one address are not rate limited",
      async () => {
        const kit = get();
        const made = await scimRequest(kit, "POST", "/Users", {
          token: TOKENS[0],
          body: scimUser().body,
        });
        const { id } = (await made.json()) as { id: string };
        const address = newAddress();
        const statuses: number[] = [];
        for (let i = 0; i < 150; i++) {
          const r = await scimRequest(kit, "GET", `/Users/${id}`, {
            token: TOKENS[0],
            address,
          });
          statuses.push(r.status);
        }
        expect(statuses).not.toContain(429);
        expect(statuses[0]).toBe(200);
      },
      LONG,
    );

    it("no token reaches the log", async () => {
      const kit = get();
      for (const token of TOKENS) {
        await scimRequest(kit, "GET", "/Users", { token });
        await scimRequest(kit, "POST", "/Users", {
          token,
          body: scimUser().body,
        });
      }
      const text = kit.log.text();
      for (const token of TOKENS) expect(text).not.toContain(token);
    });
  },
  { config },
);

const userBody = (
  email: string,
  externalId: string,
  extra: Record<string, unknown> = {},
) => ({
  schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
  userName: email,
  externalId,
  emails: [{ value: email, primary: true }],
  active: true,
  ...extra,
});

const push = (
  kit: Kit,
  email: string,
  externalId: string,
  extra?: Record<string, unknown>,
) =>
  scimRequest(kit, "POST", "/Users", {
    token: TOKENS[0],
    body: userBody(email, externalId, extra),
  });

const patch = (kit: Kit, scimId: string, operations: unknown[]) =>
  scimRequest(kit, "PATCH", `/Users/${scimId}`, {
    token: TOKENS[0],
    body: {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: operations,
    },
  });

const scimTypeOf = async (r: Response) =>
  ((await r.json()) as { scimType?: string }).scimType;

const adapterOf = async (kit: Kit) => (await kit.auth.$context).adapter;

const scimRowOf = async (kit: Kit, userId: string) =>
  (await adapterOf(kit)).findOne<{ id: string; externalId: string | null }>({
    model: "scimUser",
    where: [{ field: "userId", value: userId }],
  });

let personSeq = 0;

/** A person the directory created, with their SCIM id and user id. */
async function pushed(
  kit: Kit,
): Promise<{ email: string; scimId: string; userId: string }> {
  personSeq += 1;
  const email = `dora-${personSeq}@example.com`;
  const r = await push(kit, email, `x-dora-${personSeq}`, {
    displayName: `Dora ${personSeq}`,
  });
  expect(r.status).toBe(201);
  const { id } = (await r.json()) as { id: string };
  const user = await findUser(kit, email);
  if (user === null) throw new Error("test: no pushed user");
  return { email, scimId: id, userId: user.id };
}

const location = (r: Response) => r.headers.get("location") ?? "";

const errorOf = (r: Response) =>
  new URL(location(r), "http://x").searchParams.get("error");

const sessionCookie = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] ?? "")
    .find((c) => /session_token=./.test(c));

const sessionCount = async (kit: Kit) =>
  (await adapterOf(kit)).count({ model: "session" });

async function accountsOf(kit: Kit, userId: string) {
  return (await adapterOf(kit)).findMany<{ accountId: string }>({
    model: "account",
    where: [{ field: "userId", value: userId }],
  });
}

const samlLogin = (kit: Kit, nameId: string, email: string, provider = "idp") =>
  runSamlLogin(kit, saml, provider, { nameId, attributes: { email } });

/** A sign-in that makes no session: no cookie and no new row. */
async function refused(
  kit: Kit,
  signIn: () => Promise<Response>,
): Promise<Response> {
  const before = await sessionCount(kit);
  const r = await signIn();
  expect(r.status).toBe(302);
  expect(sessionCookie(r)).toBeUndefined();
  expect(await sessionCount(kit)).toBe(before);
  return r;
}

const auditOf = async (kit: Kit, type: string, userId: string) =>
  (await storedAuditRows(kit, type))
    .filter((a) => a.subjectId === userId)
    .map((a) => a.data);

type Listed = { id: string; directory: boolean };

async function membersPage(
  kit: Kit,
): Promise<{ members: Listed[]; removed: Listed[] }> {
  const r = await kit.request(kit.users.admin, "GET", "/api/admin/members");
  expect(r.status).toBe(200);
  return (await r.json()) as { members: Listed[]; removed: Listed[] };
}

forEachServerEngine(
  "a person the directory pushes",
  (get) => {
    it("a pushed person is a member at once with the default role, whatever the join rule", async () => {
      const kit = get();
      const r = await push(kit, "dora@example.com", "x-dora");
      expect(r.status).toBe(201);
      expect(await orgRoleOf(kit, "dora@example.com")).toBe("editor");
      const user = await findUser(kit, "dora@example.com");
      const { members } = await membersPage(kit);
      expect(members.map((m) => m.id)).toContain(user?.id);
      expect(await auditOf(kit, "directory.added", user?.id ?? "")).toEqual([
        { role: "editor", by: "directory" },
      ]);
    });

    it("a pushed person signs in through the paired SAML provider", async () => {
      const kit = get();
      const { email, userId } = await pushed(kit);
      const r = await samlLogin(kit, "n-paired", email);
      expect(r.status).toBe(302);
      expect(location(r)).toBe("/");
      expect(sessionCookie(r)).toBeDefined();
      expect(await countUsersWithEmail(kit, email)).toBe(1);
      expect(await accountsOf(kit, userId)).toHaveLength(1);
    });

    it("someone the directory has not sent is refused at the paired provider", async () => {
      const kit = get();
      const invited = "invited-unsent@example.com";
      const { id } = await createInvite(kit.deps, kit.users.admin, {
        email: invited,
        role: "member",
      });
      const unsent = await newMember(kit, "member");
      const before = await countUsers(kit);
      for (const [nameId, email] of [
        ["n-stranger", "stranger@example.com"],
        ["n-invited", invited],
        ["n-unsent", unsent.email],
      ] as const) {
        const r = await refused(kit, () => samlLogin(kit, nameId, email));
        expect(location(r)).toMatch(/error=DIRECTORY_NOT_PROVISIONED$/);
      }
      expect(await countUsers(kit)).toBe(before);
      const invitation = await (await adapterOf(kit)).findOne<{
        status: string;
      }>({ model: "invitation", where: [{ field: "id", value: id }] });
      expect(invitation?.status).toBe("pending");
    });

    it("another provider still follows its join rule", async () => {
      const kit = get();
      const email = "walk-in@example.com";
      const paired = await samlLogin(kit, "n-walk-in", email);
      expect(errorOf(paired)).toBe("DIRECTORY_NOT_PROVISIONED");
      const r = await samlLogin(kit, "n-walk-in", email, "other");
      expect(location(r)).toBe("/");
      expect(await orgRoleOf(kit, email)).toBe("member");
    });

    // Fresh ones: the kit's own owner and admin must not have signed in at
    // the paired provider before the test of how they are linked.
    it("an owner and an administrator the directory has not sent still sign in at the paired provider", async () => {
      const kit = get();
      for (const role of ["owner", "admin"] as const) {
        const person = await newMember(kit, role);
        const before = (await accountsOf(kit, person.id)).length;
        const r = await samlLogin(kit, `n-unsent-${role}`, person.email);
        expect(location(r)).toBe("/");
        expect(sessionCookie(r)).toBeDefined();
        expect(await accountsOf(kit, person.id)).toHaveLength(before + 1);
      }
    });

    it("an existing member on the provider's domains is linked and keeps their role, name and address", async () => {
      const kit = get();
      const editor = await newMember(kit, "editor");
      const name = (await findUser(kit, editor.email))?.name;
      const r = await push(kit, editor.email, "x-linked-editor", {
        displayName: "Someone Else",
      });
      expect(r.status).toBe(201);
      expect(await countUsersWithEmail(kit, editor.email)).toBe(1);
      expect(await orgRoleOf(kit, editor.email)).toBe("editor");
      expect((await findUser(kit, editor.email))?.name).toBe(name);
      expect(await auditOf(kit, "directory.added", editor.id)).toEqual([]);
      expect(await auditOf(kit, "directory.linked", editor.id)).toEqual([
        { role: "editor", by: "directory" },
      ]);
      const { members } = await membersPage(kit);
      expect(members.find((m) => m.id === editor.id)?.directory).toBe(true);
      expect(members.find((m) => m.id === kit.users.bob.id)?.directory).toBe(
        false,
      );
    });

    it("an owner or administrator is linked only by the id they sign in with", async () => {
      const kit = get();
      for (const who of ["admin", "owner"] as const) {
        const { id, email } = kit.users[who];
        const nameId = `n-${who}`;
        const early = await push(kit, email, "x1");
        expect(early.status).toBe(409);
        expect(await scimTypeOf(early)).toBe("uniqueness");
        expect(await scimRowOf(kit, id)).toBeNull();

        expect(location(await samlLogin(kit, nameId, email))).toBe("/");
        expect((await push(kit, email, "x1")).status).toBe(409);
        expect((await push(kit, email, nameId)).status).toBe(201);
        expect(await auditOf(kit, "directory.linked", id)).toEqual([
          { role: who, by: "directory" },
        ]);

        const again = await samlLogin(kit, nameId, email);
        expect(location(again)).toBe("/");
        expect(sessionCookie(again)).toBeDefined();
        const other = await refused(kit, () =>
          samlLogin(kit, `n-other-${who}`, email),
        );
        expect(errorOf(other)).toBe("ACCOUNT_EXISTS");
      }

      // Raised before their first sign-in, they hold no account the
      // directory's record could have been matched by.
      const raised = await pushed(kit);
      await (await adapterOf(kit)).update({
        model: "member",
        where: [{ field: "userId", value: raised.userId }],
        update: { role: "admin" },
      });
      const r = await refused(kit, () =>
        samlLogin(kit, "n-raised", raised.email),
      );
      expect(errorOf(r)).toBe("ACCOUNT_EXISTS");
    });

    it("rewriting a linked administrator's externalId lets nobody else in", async () => {
      const kit = get();
      const { email } = await newMember(kit, "admin");
      expect(location(await samlLogin(kit, "n-rewritten", email))).toBe("/");
      const linked = await push(kit, email, "n-rewritten");
      expect(linked.status).toBe(201);
      const { id: scimId } = (await linked.json()) as { id: string };
      const r = await patch(kit, scimId, [
        { op: "replace", path: "externalId", value: "n-eve" },
      ]);
      expect(r.status).toBe(200);
      const eve = await refused(kit, () => samlLogin(kit, "n-eve", email));
      expect(errorOf(eve)).toBe("ACCOUNT_EXISTS");
      const own = await samlLogin(kit, "n-rewritten", email);
      expect(location(own)).toBe("/");
      expect(sessionCookie(own)).toBeDefined();
    });

    it("an existing person outside the domains is not linked", async () => {
      const kit = get();
      const email = "far@elsewhere.test";
      await kit.auth.api.createUser({
        body: { email, password: "far-password-123", name: "Far" },
      });
      const r = await push(kit, email, "x-far");
      expect(r.status).toBe(409);
      expect(await scimTypeOf(r)).toBe("uniqueness");
    });

    it("an address the directory deactivated is not taken by another directory id", async () => {
      const kit = get();
      const p = await pushed(kit);
      // Deleted, so no record of the directory's holds the address any more,
      // and banned as a directory deactivation leaves them.
      const deleted = await scimRequest(kit, "DELETE", `/Users/${p.scimId}`, {
        token: TOKENS[0],
      });
      expect(deleted.status).toBe(204);
      await (await adapterOf(kit)).update({
        model: "user",
        where: [{ field: "id", value: p.userId }],
        update: { banned: true, banReason: DIRECTORY_BAN },
      });
      const r = await push(kit, p.email, "x-someone-else");
      expect(r.status).toBe(409);
      expect(await r.json()).toMatchObject({
        scimType: "uniqueness",
        detail:
          "This address belongs to a deactivated account with another directory id. An administrator must release the address first.",
      });
    });

    it("a pushed person outside the paired provider's domains cannot sign in there", async () => {
      const kit = get();
      const email = "outside@elsewhere.test";
      const r = await push(kit, email, "x-outside");
      expect(r.status).toBe(201);
      const user = await findUser(kit, email);
      if (user === null) throw new Error("test: no pushed user");
      const signIn = await refused(kit, () =>
        samlLogin(kit, "n-outside", email),
      );
      expect(errorOf(signIn)).toBe("DOMAIN_NOT_ALLOWED");
      expect(await accountsOf(kit, user.id)).toEqual([]);
    });

    it("a member an administrator removed stays removed when the directory pushes them", async () => {
      const kit = get();
      const gone = await newMember(kit, "member");
      await removeMember(kit.deps, kit.users.owner, gone.id);
      expect((await push(kit, gone.email, "x-gone")).status).toBe(201);
      const user = await (await adapterOf(kit)).findOne<{ banned: boolean }>({
        model: "user",
        where: [{ field: "id", value: gone.id }],
      });
      expect(user?.banned).toBe(true);
      expect(await orgRoleOf(kit, gone.email)).toBeNull();
      const { removed } = await membersPage(kit);
      expect(removed.find((p) => p.id === gone.id)?.directory).toBe(true);
    });

    it("the directory cannot change a person's email or name", async () => {
      const kit = get();
      const editor = await newMember(kit, "editor");
      const linked = await push(kit, editor.email, "x-keep-editor");
      expect(linked.status).toBe(201);
      const created = await pushed(kit);
      const signedIn = await samlLogin(kit, "n-keep", created.email);
      const people = [
        {
          email: editor.email,
          userId: editor.id,
          scimId: ((await linked.json()) as { id: string }).id,
          headers: editor.headers,
        },
        {
          ...created,
          headers: new Headers({ cookie: sessionCookie(signedIn) ?? "" }),
        },
      ];
      for (const p of people) {
        const before = await findUser(kit, p.email);
        const { dek } = await setupPersonal(kit, p);
        await unlockAs(kit, p, dek);
        const session = await kit.auth.api.getSession({ headers: p.headers });
        if (session === null) throw new Error("test: no session");
        const caller: Caller = {
          kind: "session",
          sessionId: session.session.id,
          userId: p.userId,
        };

        const moved = `moved-${p.userId.slice(0, 6).toLowerCase()}@example.com`;
        const patched = await patch(kit, p.scimId, [
          {
            op: "replace",
            path: "emails",
            value: [{ value: moved, primary: true }],
          },
          { op: "replace", path: "displayName", value: "Patched Name" },
        ]);
        expect(patched.status).toBe(200);
        const put = await scimRequest(kit, "PUT", `/Users/${p.scimId}`, {
          token: TOKENS[0],
          body: userBody(
            p.email,
            (await scimRowOf(kit, p.userId))?.externalId ?? "",
            {
              emails: [{ value: `put-${moved}`, primary: true }],
              displayName: "Put Name",
            },
          ),
        });
        expect(put.status).toBe(200);

        const after = await findUser(kit, p.email);
        expect(after?.email).toBe(before?.email);
        expect(after?.name).toBe(before?.name);
        expect((await kit.request(p, "GET", "/api/me")).status).toBe(200);
        expect(kit.unlock.has(caller)).toBe(true);
        const subject = await (await adapterOf(kit)).findOne<{
          profileSourceId: string | null;
        }>({
          model: "scimSubject",
          where: [{ field: "userId", value: p.userId }],
        });
        expect(subject?.profileSourceId).toBeNull();
        const read = await scimRequest(kit, "GET", `/Users/${p.scimId}`, {
          token: TOKENS[0],
        });
        const shown = (await read.json()) as {
          displayName: string;
          emails: { value: string }[];
        };
        expect(shown.displayName).toBe("Put Name");
        expect(shown.emails.map((e) => e.value)).toEqual([`put-${moved}`]);
      }
    });

    it("a person the directory created and an owner then made an administrator keeps their address", async () => {
      const kit = get();
      const p = await pushed(kit);
      await (await adapterOf(kit)).update({
        model: "member",
        where: [{ field: "userId", value: p.userId }],
        update: { role: "admin" },
      });
      const r = await patch(kit, p.scimId, [
        {
          op: "replace",
          path: "emails",
          value: [{ value: "taken-over@example.com", primary: true }],
        },
      ]);
      expect(r.status).toBe(200);
      expect((await findUser(kit, p.email))?.email).toBe(p.email);
    });

    it("a person whose directory record is inactive is refused at the paired provider", async () => {
      const kit = get();
      const p = await pushed(kit);
      const r = await patch(kit, p.scimId, [
        { op: "replace", path: "active", value: false },
      ]);
      expect(r.status).toBe(200);
      const refusedIn = await refused(kit, () =>
        samlLogin(kit, "n-inactive", p.email),
      );
      expect(errorOf(refusedIn)).toBe("ACCOUNT_DISABLED");
    });

    it("a pushed person who has this provider's account under another NameID is not linked", async () => {
      const kit = get();
      const p = await pushed(kit);
      expect(location(await samlLogin(kit, "n1", p.email))).toBe("/");
      const r = await refused(kit, () => samlLogin(kit, "n2", p.email));
      expect(errorOf(r)).toBe("ACCOUNT_EXISTS");
      expect(await accountsOf(kit, p.userId)).toHaveLength(1);
    });
  },
  { config },
);

forEachEngine(
  "a person the directory pushes, paired with an OpenID Connect provider",
  (ctx) => {
    let oidc: MockIdp | undefined;
    let kit: Kit | undefined;
    beforeAll(async () => {
      oidc = await startMockIdp({ port: 0 });
      const provider: OidcProvider = {
        id: "oidc",
        label: "oidc",
        issuer: oidc.issuer,
        clientId: oidc.clientId,
        clientSecret: oidc.clientSecret,
        domains: ["example.com"],
        join: "invite",
        defaultRole: "editor",
        trusted: true,
      };
      kit = await makeKit(ctx, {
        config: {
          oidcProviders: [provider],
          scim: { tokens: TOKENS, providerId: "oidc" },
        },
      });
    });
    afterAll(() => oidc?.close());

    it("a pushed person signs in through a paired OpenID Connect provider", async () => {
      if (kit === undefined) throw new Error("test: not set up");
      const { email, userId } = await pushed(kit);
      const r = await runSsoLogin(kit, "oidc", {
        sub: "s-paired",
        email,
        name: "Dora",
        emailVerified: false,
      });
      expect(r.status).toBe(302);
      expect(location(r)).toBe(`${kit.deps.config.publicUrl}/`);
      expect(sessionCookie(r)).toBeDefined();
      expect(await countUsersWithEmail(kit, email)).toBe(1);
      expect(await accountsOf(kit, userId)).toHaveLength(1);
    });
  },
  { authMigrations: authMigrationsFor(schemaConfig) },
);

forEachServerEngine("the SCIM endpoint with SCIM off", (get) => {
  it("with SCIM off every SCIM path answers 404", async () => {
    const kit = get();
    for (const [method, path, body] of [
      ["GET", "/ServiceProviderConfig", undefined],
      ["GET", "/Users", undefined],
      ["POST", "/Users", scimUser().body],
    ] as const) {
      const r = await scimRequest(kit, method, path, {
        token: TOKENS[0],
        body,
      });
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({
        error: { code: "NOT_FOUND", message: "Not found" },
      });
    }
  });
});

const SCIM_TABLES = [
  "scimConnectionBinding",
  "scimIdentityTombstone",
  "scimSubject",
  "scimUser",
  "scimProjectionGrant",
  "scimGroup",
  "scimGroupMember",
];

/** The auth instance with the SCIM plugin taken out: phase 3's schema. */
function phase3Auth(db: Db) {
  const { options } = createAuth({
    config: schemaConfig,
    db,
    keyBus: { dropSession() {}, dropUser() {} },
    audit: async () => {},
  });
  // cimd registered itself with the provider when the first instance was
  // built, and a second build would register it again. It owns no table.
  return betterAuth({
    ...options,
    plugins: options.plugins.filter((p) => p.id !== "scim" && p.id !== "cimd"),
  });
}

async function missingTables(db: Db): Promise<string[]> {
  const missing: string[] = [];
  for (const table of SCIM_TABLES) {
    const r = await withSystem(db, (trx) =>
      sql<{
        found: boolean;
      }>`select to_regclass(${`auth."${table}"`}) is not null as found`.execute(
        trx,
      ),
    );
    if (r.rows[0]?.found !== true) missing.push(table);
  }
  return missing;
}

forEachEngine(
  "the auth migrations run on a database that already holds phase 3 data",
  (ctx) => {
    it("adds the SCIM tables and keeps the user", async () => {
      expect(await missingTables(ctx.db)).toEqual(SCIM_TABLES);
      const { user } = await phase3Auth(ctx.db).api.createUser({
        body: {
          email: "before@example.com",
          password: "before-secret-1",
          name: "before",
        },
      });

      await expect(migrateAll(ctx.config)).resolves.toBeUndefined();

      expect(await missingTables(ctx.db)).toEqual([]);
      const adapter = (await phase3Auth(ctx.db).$context).adapter;
      const found = await adapter.findOne<{ email: string }>({
        model: "user",
        where: [{ field: "id", value: user.id }],
      });
      expect(found?.email).toBe("before@example.com");
    });
  },
  {
    authMigrations: async (db) => {
      const { compileMigrations } = await getMigrations(phase3Auth(db).options);
      return authStatements(await compileMigrations());
    },
  },
);

forEachServerEngine("the SCIM tables", (get) => {
  it("aios_app cannot read SCIM rows", async () => {
    const kit = get();
    await expect(
      withUser(kit.deps.db, kit.users.alice.id, (trx) =>
        sql`select * from auth."scimUser"`.execute(trx),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
