import { randomUUID, X509Certificate } from "node:crypto";
import type { Db, SamlProvider } from "@aios/core";
import { asOwner, forEachEngine, sql } from "@aios/core/testing";
import { sso } from "@better-auth/sso";
import { type BetterAuthPlugin, betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { expect, it, vi } from "vitest";
import { authStatements, migrateAll } from "../migrate-all.js";
import {
  countUsersWithEmail,
  findUser,
  forEachServerEngine,
  type Kit,
  orgRoleOf,
  schemaConfig,
  storedAuditRows,
  type TestUser,
} from "../testing/kit.js";
import { runSamlLogin, startMockSaml } from "../testing/mock-saml.js";
import { connect, refresh, testClient } from "../testing/oauth.js";
import { createAuth } from "./auth.js";
import { assertNoShadowedProviders } from "./providers.js";
import { samlConfigOf, samlEntityId } from "./sso-rules.js";

const saml = startMockSaml();

const deployed: SamlProvider = {
  id: "deployed",
  label: "Deployed",
  domains: ["example.com"],
  join: "auto",
  defaultRole: "member",
  trusted: true,
  entityId: saml.entityId,
  ssoUrl: saml.ssoUrl,
  certificates: [saml.certificate],
  emailAttribute: "email",
  nameAttribute: "displayName",
};

const config = { samlProviders: [deployed] };

/** One `AUTH_SAML_PROVIDERS` entry, as the page sends it. */
const entry = (id: string, p: Record<string, unknown> = {}) => ({
  id,
  label: `Label ${id}`,
  domains: ["example.com"],
  join: "auto",
  defaultRole: "editor",
  trusted: true,
  entityId: saml.entityId,
  ssoUrl: saml.ssoUrl,
  certificate: saml.certificate,
  ...p,
});

type Cookied = Pick<TestUser, "headers">;

const PATH = "/api/admin/providers";

const location = (r: Response) => r.headers.get("location") ?? "";

const adapterOf = async (kit: Kit) => (await kit.auth.$context).adapter;

async function add(kit: Kit, input: object): Promise<void> {
  const r = await kit.request(kit.users.owner, "POST", PATH, input);
  expect(r.status).toBe(201);
}

/** Signs in through a provider and returns the session's cookie. */
async function signInThrough(
  kit: Kit,
  providerId: string,
  nameId: string,
  email: string,
  opts: Parameters<typeof runSamlLogin>[4] = {},
): Promise<Cookied> {
  const r = await runSamlLogin(
    kit,
    saml,
    providerId,
    { nameId, attributes: { email } },
    opts,
  );
  expect(location(r)).toBe("/");
  // Every cookie, the cookie cache's included, as a browser keeps them.
  const cookies = r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] ?? "")
    .filter((c) => !c.endsWith("="));
  expect(cookies.join("; ")).toMatch(
    /session_token=.+session_data=|session_data=.+session_token=/,
  );
  return { headers: new Headers({ cookie: cookies.join("; ") }) };
}

async function signInOptions(kit: Kit): Promise<string[]> {
  const r = await kit.request(null, "GET", "/api/sign-in-options");
  const { providers } = (await r.json()) as { providers: { id: string }[] };
  return providers.map((p) => p.id);
}

const storedRow = async (kit: Kit, id: string) =>
  (await adapterOf(kit)).findOne<{
    issuer: string;
    samlConfig: string;
    joinRule: string;
    defaultRole: string;
  }>({ model: "ssoProvider", where: [{ field: "providerId", value: id }] });

const accountCount = async (kit: Kit, providerId: string) =>
  (await adapterOf(kit)).count({
    model: "account",
    where: [{ field: "providerId", value: providerId }],
  });

const errorOf = async (r: Response) =>
  ((await r.json()) as { error: { code: string; field?: string } }).error;

async function addPasskey(kit: Kit, userId: string): Promise<void> {
  await (await adapterOf(kit)).create({
    model: "passkey",
    data: {
      userId,
      publicKey: "public-key",
      credentialID: `credential-${userId}`,
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
      createdAt: new Date(),
    },
  });
}

forEachServerEngine(
  "stored identity providers",
  (get) => {
    it("an owner adds a SAML provider and people sign in through it", async () => {
      const kit = get();
      const r = await kit.request(
        kit.users.owner,
        "POST",
        PATH,
        entry("s-add"),
      );
      expect(r.status).toBe(201);
      expect(await r.json()).toMatchObject({
        id: "s-add",
        label: "Label s-add",
        kind: "saml",
        source: "stored",
        domains: ["example.com"],
        join: "auto",
        defaultRole: "editor",
        entityId: saml.entityId,
        ssoUrl: saml.ssoUrl,
        certificateExpires: [
          new Date(new X509Certificate(saml.certificate).validTo).toISOString(),
        ],
        ours: {
          entityId: "http://localhost:8787/saml/s-add",
          acsUrl: "http://localhost:8787/api/auth/sso/saml2/sp/acs/s-add",
          metadataUrl:
            "http://localhost:8787/api/auth/sso/saml2/sp/metadata?providerId=s-add",
        },
      });
      expect(await signInOptions(kit)).toContain("s-add");

      await signInThrough(kit, "s-add", "u-sam", "sam@example.com");
      expect(await orgRoleOf(kit, "sam@example.com")).toBe("editor");

      const added = (await storedAuditRows(kit, "provider.added")).filter(
        (a) => a.data.providerId === "s-add",
      );
      expect(added).toEqual([
        {
          actorId: kit.users.owner.id,
          subjectId: null,
          data: { providerId: "s-add" },
        },
      ]);
      const row = await storedRow(kit, "s-add");
      const entityId = samlEntityId(kit.deps.config.publicUrl, "s-add");
      expect(row?.issuer).toBe(entityId);
      expect(JSON.parse(row?.samlConfig ?? "{}").issuer).toBe(entityId);

      const list = await kit.request(kit.users.owner, "GET", PATH);
      expect(list.status).toBe(200);
      const body = (await list.json()) as {
        providers: { id: string; source: string }[];
        scim: unknown;
        passkeys: unknown;
      };
      expect(body.providers.map((p) => [p.id, p.source])).toEqual(
        expect.arrayContaining([
          ["deployed", "deployment"],
          ["s-add", "stored"],
        ]),
      );
      expect(body.scim).toEqual({
        on: false,
        address: "http://localhost:8787/api/auth/scim/v2",
      });
      expect(body.passkeys).toBe(false);

      // A stored provider's own values come back, read from its row, so a
      // change can start from them; a deployment's do not.
      await add(
        kit,
        entry("s-attrs", {
          domains: ["attrs.example.com"],
          emailAttribute: "mail",
          nameAttribute: "cn",
        }),
      );
      const views = (
        (await (await kit.request(kit.users.owner, "GET", PATH)).json()) as {
          providers: Record<string, unknown>[];
        }
      ).providers;
      expect(views.find((p) => p.id === "s-attrs")).toMatchObject({
        certificates: [saml.certificate],
        emailAttribute: "mail",
        nameAttribute: "cn",
      });
      expect(views.find((p) => p.id === "deployed")).not.toHaveProperty(
        "certificates",
      );
      expect(
        (await kit.request(kit.users.owner, "DELETE", `${PATH}/s-attrs`))
          .status,
      ).toBe(200);
    });

    it("a SHA-1 answer through a stored provider is refused", async () => {
      const kit = get();
      await add(kit, entry("s-sha1"));
      const r = await runSamlLogin(
        kit,
        saml,
        "s-sha1",
        { nameId: "u-sid", attributes: { email: "sid@example.com" } },
        { algorithm: "sha1" },
      );
      expect(location(r)).toBe(
        "http://localhost:8787/sign-in?error=saml_error",
      );
      expect(await countUsersWithEmail(kit, "sid@example.com")).toBe(0);
    });

    it("an administrator, an editor and a member are told the routes are not there", async () => {
      const kit = get();
      await add(kit, entry("s-hidden"));
      for (const user of [kit.users.admin, kit.users.alice, kit.users.bob]) {
        for (const [method, path, body] of [
          ["GET", PATH, undefined],
          ["POST", PATH, entry("s-theirs")],
          ["PUT", `${PATH}/s-hidden`, entry("s-hidden", { label: "Theirs" })],
          ["DELETE", `${PATH}/s-hidden`, undefined],
        ] as const) {
          const r = await kit.request(user, method, path, body);
          expect([user.email, method, r.status]).toEqual([
            user.email,
            method,
            404,
          ]);
        }
      }
      expect(await storedRow(kit, "s-hidden")).not.toBeNull();
      expect(await storedRow(kit, "s-theirs")).toBeNull();
    });

    it("the plugin's own provider paths are closed", async () => {
      const kit = get();
      await add(kit, entry("s-closed"));
      const providerId = { providerId: "s-closed" };
      for (const [method, path, body] of [
        ["POST", "/sso/register", { ...entry("s-direct"), issuer: "x" }],
        ["GET", "/sso/providers", undefined],
        ["GET", "/sso/get-provider?providerId=s-closed", undefined],
        ["POST", "/sso/update-provider", { ...providerId, domain: "x.test" }],
        ["POST", "/sso/delete-provider", providerId],
        ["POST", "/sso/request-domain-verification", providerId],
        ["POST", "/sso/verify-domain", providerId],
      ] as const) {
        const r = await kit.request(
          kit.users.owner,
          method,
          `/api/auth${path}`,
          body,
        );
        expect([path, r.status]).toEqual([path, 404]);
      }
      expect(await storedRow(kit, "s-closed")).not.toBeNull();
    });

    it("an administrator cannot register through the plugin even server-side", async () => {
      const kit = get();
      const { issuer: _, ...samlConfig } = samlConfigOf(
        kit.deps.config.publicUrl,
        { ...deployed, id: "s-admin" },
      );
      await expect(
        kit.auth.api.registerSSOProvider({
          headers: kit.users.admin.headers,
          body: {
            providerId: "s-admin",
            issuer: samlEntityId(kit.deps.config.publicUrl, "s-admin"),
            domain: "example.com",
            organizationId: kit.organizationId,
            samlConfig,
          },
        }),
      ).rejects.toMatchObject({ statusCode: 403 });
      expect(await storedRow(kit, "s-admin")).toBeNull();
    });

    it("the plugin refuses a change or removal made outside the owner's routes", async () => {
      const kit = get();
      await add(kit, entry("s-guarded"));
      const providerId = "s-guarded";
      await expect(
        kit.auth.api.updateSSOProvider({
          headers: kit.users.owner.headers,
          body: { providerId, domain: "elsewhere.test" },
        }),
      ).rejects.toMatchObject({
        statusCode: 409,
        body: { code: "SSO_PROVIDER_MUTATION_REJECTED" },
      });
      await expect(
        kit.auth.api.deleteSSOProvider({
          headers: kit.users.owner.headers,
          body: { providerId },
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
      expect(await storedRow(kit, providerId)).toMatchObject({
        domain: "example.com",
      });
    });

    it("a stored provider's rule is the one it was saved with", async () => {
      const kit = get();
      await add(kit, entry("s-invite", { join: "invite" }));
      const r = await runSamlLogin(kit, saml, "s-invite", {
        nameId: "u-uma",
        attributes: { email: "uma@example.com" },
      });
      expect(location(r)).toMatch(/error=INVITATION_REQUIRED$/);
      expect(await countUsersWithEmail(kit, "uma@example.com")).toBe(0);
    });

    it("a deploy-time id cannot be stored", async () => {
      const kit = get();
      const r = await kit.request(
        kit.users.owner,
        "POST",
        PATH,
        entry("deployed"),
      );
      expect(r.status).toBe(409);
      expect(await errorOf(r)).toMatchObject({ code: "ID_TAKEN" });
      await add(kit, entry("s-twice"));
      const again = await kit.request(
        kit.users.owner,
        "POST",
        PATH,
        entry("s-twice"),
      );
      expect(again.status).toBe(409);
      expect(await errorOf(again)).toMatchObject({ code: "ID_TAKEN" });
    });

    it("a bad certificate is refused with its field", async () => {
      const kit = get();
      const r = await kit.request(
        kit.users.owner,
        "POST",
        PATH,
        entry("s-bad", { certificate: "not a certificate" }),
      );
      expect(r.status).toBe(400);
      expect(await errorOf(r)).toMatchObject({
        code: "INVALID",
        field: "certificate",
      });
      expect(JSON.stringify(kit.log.lines)).not.toContain("not a certificate");
      expect(await storedRow(kit, "s-bad")).toBeNull();
    });

    it("the certificate can be replaced while people are linked", async () => {
      const kit = get();
      await add(kit, entry("s-cert"));
      await signInThrough(kit, "s-cert", "u-cora", "cora@example.com");
      const cora = await findUser(kit, "cora@example.com");

      const r = await kit.request(
        kit.users.owner,
        "PUT",
        `${PATH}/s-cert`,
        entry("s-cert", { certificate: saml.otherCertificate }),
      );
      expect(r.status).toBe(200);
      await signInThrough(kit, "s-cert", "u-cora", "cora@example.com", {
        signedBy: "other",
      });
      expect((await findUser(kit, "cora@example.com"))?.id).toBe(cora?.id);
      expect(await countUsersWithEmail(kit, "cora@example.com")).toBe(1);

      const changed = (await storedAuditRows(kit, "provider.changed")).filter(
        (a) => a.data.providerId === "s-cert",
      );
      expect(changed).toEqual([
        {
          actorId: kit.users.owner.id,
          subjectId: null,
          data: {
            providerId: "s-cert",
            fields: "certificate",
            fingerprints: new X509Certificate(saml.otherCertificate)
              .fingerprint256,
          },
        },
      ]);
    });

    it("a stored rule the server did not write is refused", async () => {
      const kit = get();
      await add(kit, entry("s-raw"));
      const adapter = await adapterOf(kit);
      const set = (update: Record<string, unknown>) =>
        adapter.update({
          model: "ssoProvider",
          where: [{ field: "providerId", value: "s-raw" }],
          update,
        });
      for (const [n, update] of [
        { defaultRole: "owner" },
        { defaultRole: "member", joinRule: "anyone" },
        { joinRule: null },
      ].entries()) {
        await set(update);
        const email = `raw-${n}@example.com`;
        const r = await runSamlLogin(kit, saml, "s-raw", {
          nameId: `u-raw-${n}`,
          attributes: { email },
        });
        expect(location(r)).toMatch(/error=UNKNOWN_PROVIDER$/);
        expect(await countUsersWithEmail(kit, email)).toBe(0);
        expect(await signInOptions(kit)).not.toContain("s-raw");
        const list = (await (
          await kit.request(kit.users.owner, "GET", PATH)
        ).json()) as { providers: { id: string }[] };
        expect(list.providers.find((p) => p.id === "s-raw")).toMatchObject({
          invalid: true,
          join: "invite",
          defaultRole: "member",
        });
      }
      // A certificate Node cannot read still lists, so it can be removed.
      const row = await storedRow(kit, "s-raw");
      await set({
        joinRule: "auto",
        samlConfig: JSON.stringify({
          ...JSON.parse(row?.samlConfig ?? "{}"),
          cert: "not a certificate",
        }),
      });
      const listed = (await (
        await kit.request(kit.users.owner, "GET", PATH)
      ).json()) as { providers: { id: string }[] };
      expect(listed.providers.find((p) => p.id === "s-raw")).toMatchObject({
        invalid: true,
      });
      const removed = await kit.request(
        kit.users.owner,
        "DELETE",
        `${PATH}/s-raw`,
      );
      expect(removed.status).toBe(200);
    });

    it("the entity ID cannot change while people are linked", async () => {
      const kit = get();
      await add(kit, entry("s-entity"));
      await signInThrough(kit, "s-entity", "u-eli", "eli@example.com");
      const r = await kit.request(
        kit.users.owner,
        "PUT",
        `${PATH}/s-entity`,
        entry("s-entity", { entityId: "https://idp.example.com/other" }),
      );
      expect(r.status).toBe(409);
      expect(await errorOf(r)).toMatchObject({ code: "IN_USE" });
      expect(
        JSON.parse((await storedRow(kit, "s-entity"))?.samlConfig ?? "{}")
          .idpMetadata.entityID,
      ).toBe(saml.entityId);
    });

    it("removing a provider signs its people out and keeps the owner in", async () => {
      const kit = get();
      const { owner } = kit.users;
      await add(kit, entry("s-remove"));
      // The owner links their password account; their kit session stays the request's.
      const ownerThere = await signInThrough(
        kit,
        "s-remove",
        "u-owner",
        owner.email,
      );
      await signInThrough(kit, "s-remove", "u-dana", "dana@example.com");
      // A second sign-in, so this session is newer than Dana's member row.
      const dana = await signInThrough(
        kit,
        "s-remove",
        "u-dana",
        "dana@example.com",
      );
      const danaId = (await findUser(kit, "dana@example.com"))?.id ?? "";
      const client = testClient(kit);
      const { refreshToken } = await connect(kit, client, dana as TestUser, [
        "notes:org:read",
        "offline_access",
      ]);
      await addPasskey(kit, danaId);
      expect((await kit.request(dana, "GET", "/api/me")).status).toBe(200);
      expect((await kit.request(ownerThere, "GET", "/api/me")).status).toBe(
        200,
      );

      const r = await kit.request(owner, "DELETE", `${PATH}/s-remove`);
      expect(r.status).toBe(200);
      expect((await kit.request(dana, "GET", "/api/me")).status).toBe(401);
      expect((await kit.request(ownerThere, "GET", "/api/me")).status).toBe(
        401,
      );
      expect((await kit.request(owner, "GET", "/api/me")).status).toBe(200);
      const refused = await refresh(kit, client, refreshToken ?? "");
      expect(refused.status).toBe(400);
      expect(
        await (await adapterOf(kit)).count({
          model: "passkey",
          where: [{ field: "userId", value: danaId }],
        }),
      ).toBe(0);
      expect(
        (await storedAuditRows(kit, "provider.removed")).filter(
          (a) => a.data.providerId === "s-remove",
        ),
      ).toEqual([
        {
          actorId: owner.id,
          subjectId: null,
          data: { providerId: "s-remove", accounts: 2 },
        },
      ]);
      expect(
        (await storedAuditRows(kit, "passkey.removed")).filter(
          (a) => a.subjectId === danaId,
        ),
      ).toEqual([
        {
          actorId: owner.id,
          subjectId: danaId,
          data: { by: "provider", passkeys: 1 },
        },
      ]);
      expect(
        (await storedAuditRows(kit, "connector.disconnected")).filter(
          (a) => a.subjectId === danaId,
        ),
      ).toEqual([
        {
          actorId: owner.id,
          subjectId: danaId,
          data: { by: "provider", count: 1 },
        },
      ]);
      expect(await signInOptions(kit)).not.toContain("s-remove");
      expect(await storedRow(kit, "s-remove")).toBeNull();
      expect(await accountCount(kit, "s-remove")).toBe(0);
    });

    it("a removal that fails leaves the provider", async () => {
      const kit = get();
      await add(kit, entry("s-fail"));
      await signInThrough(kit, "s-fail", "u-fay", "fay@example.com");
      await signInThrough(kit, "s-fail", "u-gus", "gus@example.com");
      const spy = vi
        .spyOn(kit.auth.api, "deleteSSOProvider")
        .mockRejectedValueOnce(new Error("test: delete failed"));
      try {
        const r = await kit.request(
          kit.users.owner,
          "DELETE",
          `${PATH}/s-fail`,
        );
        expect(r.status).toBe(500);
      } finally {
        spy.mockRestore();
      }
      expect(await storedRow(kit, "s-fail")).not.toBeNull();
      expect(await accountCount(kit, "s-fail")).toBe(2);
      // Half removed, it admits nobody and lists as invalid.
      const r = await runSamlLogin(kit, saml, "s-fail", {
        nameId: "u-fay",
        attributes: { email: "fay@example.com" },
      });
      expect(location(r)).toMatch(/error=UNKNOWN_PROVIDER$/);
      expect(await signInOptions(kit)).not.toContain("s-fail");
      const list = (await (
        await kit.request(kit.users.owner, "GET", PATH)
      ).json()) as { providers: { id: string }[] };
      expect(list.providers.find((p) => p.id === "s-fail")).toMatchObject({
        invalid: true,
      });
      const again = await kit.request(
        kit.users.owner,
        "DELETE",
        `${PATH}/s-fail`,
      );
      expect(again.status).toBe(200);
      expect(await storedRow(kit, "s-fail")).toBeNull();
    });

    it("a provider that is an owner's only way in is not removed", async () => {
      const kit = get();
      await add(kit, entry("s-only"));
      await signInThrough(kit, "s-only", "u-olga", "olga@example.com");
      // A member in the same position does not block the removal.
      await signInThrough(kit, "s-only", "u-milo", "milo@example.com");
      const olga = await findUser(kit, "olga@example.com");
      if (olga === null) throw new Error("test: no olga");
      const ctx = await kit.auth.$context;
      await ctx.adapter.update({
        model: "member",
        where: [{ field: "userId", value: olga.id }],
        update: { role: "owner" },
      });
      const remove = () =>
        kit.request(kit.users.owner, "DELETE", `${PATH}/s-only`);
      const r = await remove();
      expect(r.status).toBe(409);
      expect(await errorOf(r)).toMatchObject({ code: "ONLY_WAY_IN", count: 1 });
      expect(await storedRow(kit, "s-only")).toMatchObject({
        joinRule: "auto",
      });
      expect(await accountCount(kit, "s-only")).toBe(2);
      await signInThrough(kit, "s-only", "u-olga", "olga@example.com");

      await ctx.internalAdapter.createAccount({
        userId: olga.id,
        providerId: "credential",
        accountId: olga.id,
        password: await ctx.password.hash("olga-password-1"),
      });
      expect((await remove()).status).toBe(200);
      expect(await storedRow(kit, "s-only")).toBeNull();
    });

    it("a person whose provider was removed signs in through its replacement", async () => {
      const kit = get();
      await add(kit, entry("s-old"));
      await signInThrough(kit, "s-old", "u-hal", "hal@example.com");
      const hal = await findUser(kit, "hal@example.com");
      const r = await kit.request(kit.users.owner, "DELETE", `${PATH}/s-old`);
      expect(r.status).toBe(200);
      await add(kit, entry("s-new"));
      await signInThrough(kit, "s-new", "u-hal-2", "hal@example.com");
      expect(await countUsersWithEmail(kit, "hal@example.com")).toBe(1);
      expect((await findUser(kit, "hal@example.com"))?.id).toBe(hal?.id);
    });

    it("a sign-in during a removal is refused and leaves no session", async () => {
      const kit = get();
      await add(kit, entry("s-window"));
      await signInThrough(kit, "s-window", "u-ivan", "ivan@example.com");
      await signInThrough(kit, "s-window", "u-jen", "jen@example.com");
      const jenId = (await findUser(kit, "jen@example.com"))?.id ?? "";
      const ctx = await kit.auth.$context;
      const original = kit.auth.api.deleteSSOProvider;
      let during: Response[] = [];
      let late = "";
      // After every person's cleanup, before the plugin's delete.
      const spy = vi
        .spyOn(kit.auth.api, "deleteSSOProvider")
        .mockImplementationOnce(async (input) => {
          const sessions = await ctx.adapter.count({ model: "session" });
          during = [
            await runSamlLogin(kit, saml, "s-window", {
              nameId: "u-ivan",
              attributes: { email: "ivan@example.com" },
            }),
            await runSamlLogin(kit, saml, "s-window", {
              nameId: "u-kim",
              attributes: { email: "kim@example.com" },
            }),
          ];
          expect(await ctx.adapter.count({ model: "session" })).toBe(sessions);
          // Stands in for a sign-in that passed its check before the close
          // and made its session after Jen's were deleted.
          late = randomUUID();
          await ctx.adapter.create({
            model: "session",
            data: {
              token: late,
              userId: jenId,
              expiresAt: new Date(Date.now() + 3_600_000),
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          });
          return original(input);
        });
      try {
        const r = await kit.request(
          kit.users.owner,
          "DELETE",
          `${PATH}/s-window`,
        );
        expect(r.status).toBe(200);
      } finally {
        spy.mockRestore();
      }
      for (const r of during) {
        expect(location(r)).toMatch(/error=UNKNOWN_PROVIDER$/);
      }
      expect(await countUsersWithEmail(kit, "kim@example.com")).toBe(0);
      expect(await ctx.internalAdapter.findSession(late)).toBeNull();
    });

    it("a deployment's id is not changed or removed through the owner's routes", async () => {
      const kit = get();
      const lou = await signInThrough(
        kit,
        "deployed",
        "u-lou",
        "lou@example.com",
      );
      // A row with the deployment's id, as only someone with the database could write.
      await add(kit, entry("s-shadow-row"));
      const adapter = await adapterOf(kit);
      await adapter.update({
        model: "ssoProvider",
        where: [{ field: "providerId", value: "s-shadow-row" }],
        update: { providerId: "deployed" },
      });
      try {
        for (const [method, body] of [
          ["PUT", entry("deployed")],
          ["DELETE", undefined],
        ] as const) {
          const r = await kit.request(
            kit.users.owner,
            method,
            `${PATH}/deployed`,
            body,
          );
          expect([method, r.status]).toEqual([method, 404]);
        }
        expect(await accountCount(kit, "deployed")).toBe(1);
        expect((await kit.request(lou, "GET", "/api/me")).status).toBe(200);
      } finally {
        await adapter.delete({
          model: "ssoProvider",
          where: [{ field: "providerId", value: "deployed" }],
        });
      }
    });

    it("a change that changes nothing is not recorded", async () => {
      const kit = get();
      await add(kit, entry("s-same"));
      const r = await kit.request(
        kit.users.owner,
        "PUT",
        `${PATH}/s-same`,
        entry("s-same"),
      );
      expect(r.status).toBe(200);
      expect(
        (await storedAuditRows(kit, "provider.changed")).filter(
          (a) => a.data.providerId === "s-same",
        ),
      ).toEqual([]);
    });

    it("a changed rule and label take effect at the next sign-in", async () => {
      const kit = get();
      await add(kit, entry("s-edit"));
      const put = (p: Record<string, unknown>) =>
        kit.request(
          kit.users.owner,
          "PUT",
          `${PATH}/s-edit`,
          entry("s-edit", p),
        );
      expect((await put({ join: "invite", label: "Renamed" })).status).toBe(
        200,
      );
      const options = (await (
        await kit.request(null, "GET", "/api/sign-in-options")
      ).json()) as { providers: { id: string; label: string }[] };
      expect(options.providers).toContainEqual({
        id: "s-edit",
        label: "Renamed",
      });
      const refused = await runSamlLogin(kit, saml, "s-edit", {
        nameId: "u-mo",
        attributes: { email: "mo@example.com" },
      });
      expect(location(refused)).toMatch(/error=INVITATION_REQUIRED$/);

      expect((await put({ defaultRole: "member" })).status).toBe(200);
      await signInThrough(kit, "s-edit", "u-mo", "mo@example.com");
      expect(await orgRoleOf(kit, "mo@example.com")).toBe("member");
      expect(
        (await storedAuditRows(kit, "provider.changed"))
          .filter((a) => a.data.providerId === "s-edit")
          .map((a) => a.data.fields),
      ).toEqual(["label,join", "label,join,defaultRole"]);
    });

    it("the server refuses to start with a stored id the deployment also sets", async () => {
      const kit = get();
      await add(kit, entry("s-shadow"));
      await expect(
        assertNoShadowedProviders({ auth: kit.auth, config: kit.deps.config }),
      ).resolves.toBeUndefined();
      await expect(
        assertNoShadowedProviders({
          auth: kit.auth,
          config: {
            ...kit.deps.config,
            samlProviders: [
              ...kit.deps.config.samlProviders,
              { ...deployed, id: "s-shadow" },
            ],
          },
        }),
      ).rejects.toThrow(
        'Provider id "s-shadow" is set by the deployment and is also stored. Rename the deployment\'s.',
      );
    });
  },
  { config },
);

/**
 * The auth instance before this task's columns: a single sign-on plugin that
 * declares none, and no `sessionsEndedAt` on `member`. Without cimd, which
 * registers itself with the OAuth provider each time an instance is built
 * from the same plugins.
 */
function beforeColumns(db: Db) {
  const { options } = createAuth({
    config: schemaConfig,
    db,
    keyBus: { dropSession() {}, dropUser() {} },
    audit: async () => {},
    onAccessChange: () => {},
  });
  return betterAuth({
    ...options,
    plugins: options.plugins
      .filter((p) => p.id !== "cimd")
      .map((p) => {
        if (p.id === "sso") return sso({ providersLimit: 0 });
        const { schema }: BetterAuthPlugin = p;
        if (schema?.member === undefined) return p;
        const { sessionsEndedAt: _, ...fields } = schema.member.fields;
        return {
          ...p,
          schema: { ...schema, member: { ...schema.member, fields } },
        };
      }),
  });
}

const columnsOf = async (db: Db, table: string) =>
  (
    await asOwner(
      db,
      sql<{ name: string }>`
        select attname as name from pg_attribute
        where attrelid = ${`auth."${table}"`}::regclass
          and attnum > 0 and not attisdropped`,
    )
  ).rows.map((c) => c.name);

forEachEngine(
  "provider columns",
  (ctx) => {
    it("the auth migrations add the provider columns to a database that holds data", async () => {
      const { user } = await beforeColumns(ctx.db).api.createUser({
        body: {
          email: "before@example.com",
          password: "before-secret-1",
          name: "before",
        },
      });

      expect(await columnsOf(ctx.db, "ssoProvider")).not.toContain("label");
      expect(await columnsOf(ctx.db, "member")).not.toContain(
        "sessionsEndedAt",
      );

      await expect(migrateAll(ctx.config)).resolves.toBeUndefined();

      expect(await columnsOf(ctx.db, "ssoProvider")).toEqual(
        expect.arrayContaining(["label", "joinRule", "defaultRole"]),
      );
      expect(await columnsOf(ctx.db, "member")).toContain("sessionsEndedAt");
      const found = await (
        await beforeColumns(ctx.db).$context
      ).adapter.findOne<{ email: string }>({
        model: "user",
        where: [{ field: "id", value: user.id }],
      });
      expect(found?.email).toBe("before@example.com");
    });
  },
  {
    authMigrations: async (db) => {
      const { compileMigrations } = await getMigrations(
        beforeColumns(db).options,
      );
      return authStatements(await compileMigrations());
    },
  },
);
