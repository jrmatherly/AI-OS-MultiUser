import { inflateRawSync } from "node:zlib";
import type { SamlProvider } from "@aios/core";
import { forEachEngine } from "@aios/core/testing";
import { beforeAll, expect, it } from "vitest";
import { authMigrationsFor } from "../migrate-all.js";
import {
  countUsers,
  countUsersWithEmail,
  findUser,
  type Kit,
  makeKit,
  orgRoleOf,
  schemaConfig,
  storedAuditRows,
} from "../testing/kit.js";
import {
  postSamlResponse,
  runSamlLogin,
  signSamlResponse,
  spMetadata,
  startMockSaml,
  startSamlSignIn,
} from "../testing/mock-saml.js";
import { authorize, testClient } from "../testing/oauth.js";
import { createInvite } from "./invites.js";
import { removeMember } from "./membership.js";

const saml = startMockSaml();

const provider = (id: string, p: Partial<SamlProvider> = {}): SamlProvider => ({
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

const CLAIMS_EMAIL =
  "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress";

const config = {
  samlProviders: [
    provider("auto"),
    provider("invite", { join: "invite" }),
    provider("other"),
    provider("rotated", {
      certificates: [saml.otherCertificate, saml.certificate],
    }),
    provider("claims", { emailAttribute: CLAIMS_EMAIL }),
  ],
};

const location = (r: Response) => r.headers.get("location") ?? "";

const sessionCookie = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] ?? "")
    .find((c) => /session_token=./.test(c));

const sessionCount = async (kit: Kit) =>
  (await kit.auth.$context).adapter.count({ model: "session" });

async function accountsOf(kit: Kit, userId: string) {
  return (await kit.auth.$context).adapter.findMany<{
    providerId: string;
    accountId: string;
  }>({ model: "account", where: [{ field: "userId", value: userId }] });
}

/** Our sign-in page, relative or absolute, with this error. */
function atSignIn(r: Response, error: string): void {
  expect(location(r)).toMatch(/^(http:\/\/localhost:8787)?\/sign-in\?/);
  expect(new URL(location(r), "http://x").searchParams.get("error")).toBe(
    error,
  );
  expect(location(r)).not.toMatch(/^http:\/\/localhost:8787\/api\/auth\/error/);
}

/** No session made: no cookie and no new row. */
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

const invitationStatus = async (kit: Kit, id: string) =>
  (
    await (
      await kit.auth.$context
    ).adapter.findOne<{ status: string }>({
      model: "invitation",
      where: [{ field: "id", value: id }],
    })
  )?.status;

forEachEngine(
  "SAML sign-in",
  (ctx) => {
    let kit: Kit | undefined;
    beforeAll(async () => {
      kit = await makeKit(ctx, { config });
    });
    const get = () => {
      if (kit === undefined) throw new Error("test: not set up");
      return kit;
    };
    const login = (
      id: string,
      user: Parameters<typeof runSamlLogin>[3],
      opts?: Parameters<typeof runSamlLogin>[4],
    ) => runSamlLogin(get(), saml, id, user, opts);

    it("an auto-join SAML provider signs a new person in as a member", async () => {
      const kit = get();
      const r = await login("auto", {
        nameId: "u-nina",
        attributes: { email: "nina@example.com", displayName: "Nina" },
      });
      expect(r.status).toBe(302);
      expect(location(r)).toBe("/");
      expect(sessionCookie(r)).toBeDefined();
      expect(await orgRoleOf(kit, "nina@example.com")).toBe("member");
      const user = await findUser(kit, "nina@example.com");
      expect(user?.name).toBe("Nina");
      expect(
        (await accountsOf(kit, user?.id ?? "")).map((a) => [
          a.providerId,
          a.accountId,
        ]),
      ).toEqual([["auto", "u-nina"]]);
      expect(
        (await storedAuditRows(kit, "sign-in"))
          .filter((a) => a.actorId === user?.id)
          .map((a) => a.data),
      ).toEqual([{ method: "sso", providerId: "auto" }]);
    });

    it("an invite-only SAML provider refuses an uninvited person and creates no account", async () => {
      const r = await login("invite", { nameId: "uninvited@example.com" });
      expect(location(r)).toMatch(/error=INVITATION_REQUIRED$/);
      expect(await countUsersWithEmail(get(), "uninvited@example.com")).toBe(0);
    });

    it("an invited person joins with the invited role", async () => {
      const kit = get();
      await createInvite(kit.deps, kit.users.admin, {
        email: "ivy@example.com",
        role: "editor",
      });
      const r = await login("invite", { nameId: "ivy@example.com" });
      expect(location(r)).toBe("/");
      expect(await orgRoleOf(kit, "ivy@example.com")).toBe("editor");
    });

    it("an invite-only SAML provider refuses an invited address outside its domains", async () => {
      const kit = get();
      const { id } = await createInvite(kit.deps, kit.users.owner, {
        email: "eve@elsewhere.test",
        role: "admin",
      });
      const r = await login("invite", { nameId: "eve@elsewhere.test" });
      expect(location(r)).toMatch(/error=DOMAIN_NOT_ALLOWED$/);
      expect(await countUsersWithEmail(kit, "eve@elsewhere.test")).toBe(0);
      expect(await invitationStatus(kit, id)).toBe("pending");
    });

    it("an auto-join SAML provider refuses an address outside its domains", async () => {
      const r = await login("auto", { nameId: "guest@elsewhere.test" });
      expect(location(r)).toMatch(/error=DOMAIN_NOT_ALLOWED$/);
      expect(await countUsersWithEmail(get(), "guest@elsewhere.test")).toBe(0);
    });

    it("a password account on the provider's domain is linked", async () => {
      const kit = get();
      const { user } = await kit.auth.api.createUser({
        body: {
          email: "pat@example.com",
          password: "pat-password-1",
          name: "Pat",
        },
      });
      const r = await login("auto", { nameId: "pat@example.com" });
      expect(location(r)).toBe("/");
      expect(await countUsersWithEmail(kit, "pat@example.com")).toBe(1);
      expect(await accountsOf(kit, user.id)).toHaveLength(2);
    });

    it("an account another provider made is not linked", async () => {
      const kit = get();
      expect(
        location(await login("other", { nameId: "otto@example.com" })),
      ).toBe("/");
      const r = await login("auto", { nameId: "otto@example.com" });
      expect(location(r)).toMatch(/error=ACCOUNT_EXISTS$/);
      const user = await findUser(kit, "otto@example.com");
      expect(await accountsOf(kit, user?.id ?? "")).toHaveLength(1);
    });

    it("a person with no account at all is linked", async () => {
      const kit = get();
      const now = new Date();
      await (await kit.auth.$context).adapter.create({
        model: "user",
        data: {
          email: "nora@example.com",
          name: "Nora",
          emailVerified: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      const r = await login("auto", { nameId: "nora@example.com" });
      expect(location(r)).toBe("/");
      expect(await countUsersWithEmail(kit, "nora@example.com")).toBe(1);
      expect(await orgRoleOf(kit, "nora@example.com")).toBe("member");
    });

    it("an administrator with no account at all is not linked by address", async () => {
      const kit = get();
      const now = new Date();
      const user = await (await kit.auth.$context).adapter.create<{
        id: string;
      }>({
        model: "user",
        data: {
          email: "ada@example.com",
          name: "Ada",
          emailVerified: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      await kit.auth.api.addMember({
        body: {
          userId: user.id,
          role: "admin",
          organizationId: kit.organizationId,
        },
      });
      const r = await refused(kit, () =>
        login("auto", { nameId: "ada@example.com" }),
      );
      expect(location(r)).toMatch(/error=ACCOUNT_EXISTS$/);
    });

    it("a holder of the global admin role with no account is not linked by address", async () => {
      const kit = get();
      const now = new Date();
      const user = await (await kit.auth.$context).adapter.create<{
        id: string;
      }>({
        model: "user",
        data: {
          email: "gil@example.com",
          name: "Gil",
          emailVerified: false,
          role: "admin",
          createdAt: now,
          updatedAt: now,
        },
      });
      await kit.auth.api.addMember({
        body: {
          userId: user.id,
          role: "member",
          organizationId: kit.organizationId,
        },
      });
      const r = await refused(kit, () =>
        login("auto", { nameId: "gil@example.com" }),
      );
      expect(location(r)).toMatch(/error=ACCOUNT_EXISTS$/);
    });

    it("a removed member is refused", async () => {
      const kit = get();
      const { user } = await kit.auth.api.createUser({
        body: {
          email: "rem@example.com",
          password: "rem-password-1",
          name: "Rem",
        },
      });
      await kit.auth.api.addMember({
        body: {
          userId: user.id,
          role: "member",
          organizationId: kit.organizationId,
        },
      });
      await removeMember(kit.deps, kit.users.owner, user.id);
      const r = await login("auto", { nameId: "rem@example.com" });
      expect(location(r)).toMatch(/error=ACCOUNT_DISABLED$/);
    });

    it("a NameID that is not an address, with no email attribute, is refused", async () => {
      const kit = get();
      const users = await countUsers(kit);
      const r = await login("auto", { nameId: "a1b2c3" });
      expect(location(r)).toMatch(/error=EMAIL_MISSING$/);
      expect(await countUsers(kit)).toBe(users);
    });

    it("the email comes from the configured attribute", async () => {
      const kit = get();
      const r = await login("claims", {
        nameId: "a1b2c3",
        attributes: { [CLAIMS_EMAIL]: "dana@example.com" },
      });
      expect(location(r)).toBe("/");
      const user = await findUser(kit, "dana@example.com");
      expect(
        (await accountsOf(kit, user?.id ?? "")).map((a) => a.accountId),
      ).toEqual(["a1b2c3"]);
    });

    it("a response signed by another key ends at the sign-in page", async () => {
      const r = await refused(get(), () =>
        login("auto", { nameId: "kay@example.com" }, { signedBy: "other" }),
      );
      atSignIn(r, "saml_error");
    });

    it("an unsigned response is refused", async () => {
      const r = await refused(get(), () =>
        login(
          "auto",
          { nameId: "una@example.com" },
          {
            mutate: (xml) =>
              xml.replace(/<ds:Signature[\s\S]*?<\/ds:Signature>/g, ""),
          },
        ),
      );
      atSignIn(r, "saml_error");
    });

    it("a NameID changed after signing is refused", async () => {
      const r = await refused(get(), () =>
        login(
          "auto",
          { nameId: "carl@example.com" },
          {
            mutate: (xml) =>
              xml.replace("carl@example.com", "owner@example.com"),
          },
        ),
      );
      atSignIn(r, "saml_error");
    });

    it("a second certificate is accepted", async () => {
      expect(
        location(await login("rotated", { nameId: "rho@example.com" })),
      ).toBe("/");
      expect(
        location(
          await login(
            "rotated",
            { nameId: "rho@example.com" },
            { signedBy: "other" },
          ),
        ),
      ).toBe("/");
    });

    it("the same response twice is refused the second time", async () => {
      const kit = get();
      const before = await sessionCount(kit);
      const r = await login(
        "auto",
        { nameId: "twice@example.com" },
        { replay: true },
      );
      expect(location(r)).toMatch(/error=invalid_saml_response/);
      expect(sessionCookie(r)).toBeUndefined();
      expect(await sessionCount(kit)).toBe(before + 1);
    });

    it("a response nobody asked for is refused", async () => {
      const r = await refused(get(), () =>
        login("auto", { nameId: "uma@example.com" }, { unsolicited: true }),
      );
      atSignIn(r, "unsolicited_response");
    });

    it("a response made for one provider is refused at another's address", async () => {
      const kit = get();
      const r = await refused(kit, async () => {
        const { requestId, relayState } = await startSamlSignIn(kit, "auto");
        const answer = await signSamlResponse(
          kit,
          saml,
          "other",
          { nameId: "swap@example.com" },
          { inResponseTo: requestId },
        );
        return postSamlResponse(kit, "auto", answer, relayState);
      });
      atSignIn(r, "saml_error");
      expect(await countUsersWithEmail(kit, "swap@example.com")).toBe(0);
    });

    it("an answer posted by a browser that did not start the sign-in is refused", async () => {
      const kit = get();
      const attacker = await startSamlSignIn(kit, "auto");
      const victim = await startSamlSignIn(kit, "auto");
      const answer = await signSamlResponse(
        kit,
        saml,
        "auto",
        { nameId: "mallet@example.com" },
        { inResponseTo: attacker.requestId },
      );
      for (const cookie of [
        null,
        victim.cookie ?? "",
        // Unsigned: a browser's cookie cannot be written by hand.
        `aios.saml_start=${attacker.relayState}`,
      ]) {
        const r = await refused(kit, () =>
          postSamlResponse(kit, "auto", answer, attacker.relayState, cookie),
        );
        atSignIn(r, "saml_other_browser");
      }
      expect(await countUsersWithEmail(kit, "mallet@example.com")).toBe(0);
    });

    it("an answer posted with no RelayState is refused", async () => {
      const kit = get();
      const { requestId, cookie } = await startSamlSignIn(kit, "auto");
      const answer = await signSamlResponse(
        kit,
        saml,
        "auto",
        { nameId: "norelay@example.com" },
        { inResponseTo: requestId },
      );
      const r = await refused(kit, () =>
        postSamlResponse(kit, "auto", answer, null, cookie ?? null),
      );
      atSignIn(r, "unsolicited_response");
    });

    it("the starting browser's answer is accepted once, and its cookie is cleared", async () => {
      const kit = get();
      const { requestId, relayState, cookie } = await startSamlSignIn(
        kit,
        "auto",
      );
      expect(cookie).toBeDefined();
      const answer = await signSamlResponse(
        kit,
        saml,
        "auto",
        { nameId: "bound@example.com" },
        { inResponseTo: requestId },
      );
      const r = await postSamlResponse(kit, "auto", answer, relayState);
      expect(location(r)).toBe("/");
      expect(sessionCookie(r)).toBeDefined();
      expect(
        r.headers.getSetCookie().find((c) => c.startsWith("aios.saml_start=")),
      ).toMatch(/^aios\.saml_start=;.*Max-Age=0/);
      await refused(kit, () =>
        postSamlResponse(kit, "auto", answer, relayState, cookie ?? null),
      );
    });

    it("the start cookie is limited to the ACS, cross-site, secure and short", async () => {
      const kit = get();
      const start = await kit.deps.auth.handler(
        new Request(`${kit.deps.config.publicUrl}/api/auth/sign-in/sso`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: kit.deps.config.publicUrl,
          },
          body: JSON.stringify({ providerId: "auto", callbackURL: "/" }),
        }),
      );
      const set = start.headers
        .getSetCookie()
        .find((c) => c.startsWith("aios.saml_start="));
      const attributes = (set ?? "")
        .split(";")
        .slice(1)
        .map((a) => a.trim().toLowerCase());
      expect(attributes).toEqual(
        expect.arrayContaining([
          "max-age=600",
          "path=/api/auth/sso/saml2/sp/acs/",
          "httponly",
          "secure",
          "samesite=none",
        ]),
      );
    });

    it("a response signed on the Response only is refused", async () => {
      const r = await refused(get(), () =>
        login(
          "auto",
          { nameId: "resp@example.com" },
          { sign: "response-only" },
        ),
      );
      atSignIn(r, "invalid_saml_response");
    });

    it("a SHA-1 signature is refused", async () => {
      const r = await refused(get(), () =>
        login("auto", { nameId: "sha@example.com" }, { algorithm: "sha1" }),
      );
      atSignIn(r, "saml_error");
    });

    // The signature no longer verifies either, so this one does not single
    // out our check: saml-algorithms.test.ts does.
    it("a SHA-1 digest under a SHA-256 signature method is refused", async () => {
      const r = await refused(get(), () =>
        login(
          "auto",
          { nameId: "digest@example.com" },
          {
            mutate: (xml) =>
              xml.replace(
                'DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"',
                'DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"',
              ),
          },
        ),
      );
      atSignIn(r, "saml_error");
    });

    // Signed with SHA-1 and then respelled, so the signature still verifies
    // and only a check that reads the document as XML refuses it.
    it("a SHA-1 algorithm written with a character reference is refused", async () => {
      const r = await refused(get(), () =>
        login(
          "auto",
          { nameId: "charref@example.com" },
          {
            algorithm: "sha1",
            mutate: (xml) => xml.replaceAll("#rsa-sha1", "#rsa-&#x73;ha1"),
          },
        ),
      );
      atSignIn(r, "saml_error");
    });

    it("a response that is not XML is refused", async () => {
      const kit = get();
      const r = await refused(kit, async () => {
        const { relayState } = await startSamlSignIn(kit, "auto");
        return postSamlResponse(
          kit,
          "auto",
          Buffer.from("not xml").toString("base64"),
          relayState,
        );
      });
      atSignIn(r, "saml_error");
    });

    it("an assertion with no Conditions times is refused", async () => {
      const r = await refused(get(), () =>
        login(
          "auto",
          { nameId: "notime@example.com" },
          { omitConditionTimes: true },
        ),
      );
      atSignIn(r, "saml_error");
    });

    it("a forged assertion beside the signed one is refused", async () => {
      const r = await refused(get(), () =>
        login(
          "auto",
          { nameId: "wrap@example.com" },
          {
            mutate: (xml) => {
              const signed = /<saml:Assertion[\s\S]*<\/saml:Assertion>/.exec(
                xml,
              )?.[0];
              if (signed === undefined) throw new Error("test: no assertion");
              const forged = signed
                .replace(/<ds:Signature[\s\S]*?<\/ds:Signature>/, "")
                .replaceAll("wrap@example.com", "owner@example.com")
                .replace(/ID="[^"]+"/, 'ID="_forged"');
              return xml.replace(signed, forged + signed);
            },
          },
        ),
      );
      atSignIn(r, "saml_multiple_assertions");
    });

    it("an XML comment inside the NameID does not shorten it", async () => {
      const kit = get();
      const sessions = await sessionCount(kit);
      const r = await login(
        "auto",
        { nameId: "dora@example.com.elsewhere.test" },
        {
          mutate: (xml) =>
            xml.replace(
              "dora@example.com.elsewhere.test",
              "dora@example.com<!---->.elsewhere.test",
            ),
        },
      );
      expect(sessionCookie(r)).toBeUndefined();
      atSignIn(r, "DOMAIN_NOT_ALLOWED");
      expect(await sessionCount(kit)).toBe(sessions);
      expect(await findUser(kit, "dora@example.com")).toBeNull();
      expect(
        await (await kit.auth.$context).adapter.count({
          model: "account",
          where: [{ field: "accountId", value: "dora@example.com" }],
        }),
      ).toBe(0);
    });

    it("the same signed assertion sent twice is refused the second time", async () => {
      const kit = get();
      const before = await sessionCount(kit);
      const r = await login(
        "auto",
        { nameId: "again@example.com" },
        { replay: true },
      );
      expect(sessionCookie(r)).toBeUndefined();
      expect(await sessionCount(kit)).toBe(before + 1);
    });

    it("single logout ends no session", async () => {
      const kit = get();
      const r = await login("auto", { nameId: "sol@example.com" });
      const cookie = sessionCookie(r);
      expect(cookie).toBeDefined();
      const headers = new Headers({ cookie: cookie ?? "" });
      const slo = await kit.app.request(
        `${kit.deps.config.publicUrl}/api/auth/sso/saml2/sp/slo/auto`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ SAMLRequest: "x" }),
        },
      );
      expect(slo.status).toBe(400);
      expect(((await slo.json()) as { code?: string }).code).toBe(
        "SINGLE_LOGOUT_NOT_ENABLED",
      );
      expect((await kit.request({ headers }, "GET", "/api/me")).status).toBe(
        200,
      );
    });

    it("an assertion that expired 15 minutes ago is refused, and one that expired 3 minutes ago is accepted", async () => {
      const kit = get();
      await refused(kit, () =>
        login(
          "auto",
          { nameId: "late@example.com" },
          { expiredAgoMs: 15 * 60_000 },
        ),
      );
      const r = await login(
        "auto",
        { nameId: "late@example.com" },
        { expiredAgoMs: 3 * 60_000 },
      );
      expect(location(r)).toBe("/");
      expect(sessionCookie(r)).toBeDefined();
    });

    // The ACS keeps no authorize request, so the sign-in page carries it:
    // back to /sign-in with the signed query, then /oauth2/continue.
    it("an app's authorize request continues after a SAML sign-in", async () => {
      const kit = get();
      const client = testClient(kit);
      const authorized = await authorize(kit, client, null, ["notes:org:read"]);
      const oauthQuery = new URL(location(authorized), "http://x").search.slice(
        1,
      );
      const r = await login(
        "auto",
        { nameId: "app@example.com" },
        { oauthQuery, callbackURL: `/sign-in?${oauthQuery}` },
      );
      const cookie = sessionCookie(r);
      expect(cookie).toBeDefined();
      expect(location(r)).toBe(`/sign-in?${oauthQuery}`);
      const continued = await kit.request(
        { headers: new Headers({ cookie: cookie ?? "" }) },
        "POST",
        "/api/auth/oauth2/continue",
        { postLogin: true, oauth_query: oauthQuery },
      );
      expect(continued.status).toBe(200);
      const { url } = (await continued.json()) as { url: string };
      expect(url).toMatch(/^(http:\/\/localhost:8787)?\/consent\?/);
    });

    it("a refusal of a sign-in started without an error page ends at the sign-in page", async () => {
      const kit = get();
      const r = await refused(kit, async () => {
        const { requestId, relayState } = await startSamlSignIn(kit, "auto", {
          errorCallbackURL: null,
        });
        const answer = await signSamlResponse(
          kit,
          saml,
          "auto",
          { nameId: "nopage@example.com" },
          { inResponseTo: requestId, signedBy: "other" },
        );
        return postSamlResponse(kit, "auto", answer, relayState);
      });
      atSignIn(r, "saml_error");
    });

    it("our sign-in request asks for no NameID format", async () => {
      const kit = get();
      const start = await kit.deps.auth.handler(
        new Request(`${kit.deps.config.publicUrl}/api/auth/sign-in/sso`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: kit.deps.config.publicUrl,
          },
          body: JSON.stringify({ providerId: "auto", callbackURL: "/" }),
        }),
      );
      const { url } = (await start.json()) as { url: string };
      const request = inflateRawSync(
        Buffer.from(
          new URL(url).searchParams.get("SAMLRequest") ?? "",
          "base64",
        ),
      ).toString();
      expect(request).toMatch(/<samlp:NameIDPolicy\b/);
      expect(request).not.toMatch(/<samlp:NameIDPolicy[^>]*\bFormat=/);
      expect(await (await spMetadata(kit, "auto")).text()).not.toContain(
        "NameIDFormat",
      );
    });

    it("a GET to our ACS reaches the plugin and makes no session", async () => {
      const kit = get();
      const before = await sessionCount(kit);
      const r = await kit.deps.auth.handler(
        new Request(
          `${kit.deps.config.publicUrl}/api/auth/sso/saml2/sp/acs/auto`,
        ),
      );
      expect(r.status).toBe(302);
      // The plugin's answer to a GET with no session, sent to our sign-in page.
      expect(location(r)).toBe(
        "http://localhost:8787/sign-in?error=invalid_request",
      );
      expect(sessionCookie(r)).toBeUndefined();
      expect(await sessionCount(kit)).toBe(before);
    });

    it("our metadata names us and asks for signed assertions", async () => {
      const r = await spMetadata(get(), "auto");
      expect(r.status).toBe(200);
      const xml = await r.text();
      expect(xml).toContain('entityID="http://localhost:8787/saml/auto"');
      expect(xml).toContain('WantAssertionsSigned="true"');
    });
  },
  { authMigrations: authMigrationsFor({ ...schemaConfig, ...config }) },
);
