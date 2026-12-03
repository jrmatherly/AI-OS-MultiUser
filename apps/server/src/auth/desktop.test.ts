import { forEachEngine } from "@aios/core/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { authMigrationsFor } from "../migrate-all.js";
import {
  approveDesktop,
  desktopStart,
  exchangeDesktop,
} from "../testing/desktop.js";
import {
  findUser,
  forEachServerEngine,
  type Kit,
  makeKit,
  newMember,
  schemaConfig,
  setupPersonal,
  signIn,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../testing/kit.js";
import {
  authorizeSso,
  type MockIdp,
  startMockIdp,
} from "../testing/mock-idp.js";
import { removeMember } from "./membership.js";

const cookiesOf = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

const auth = (kit: Kit, path: string, init: RequestInit = {}) =>
  kit.app.request(`${kit.deps.config.publicUrl}/api/auth${path}`, {
    ...init,
    headers: {
      origin: kit.deps.config.publicUrl,
      "content-type": "application/json",
      ...init.headers,
    },
  });

const adapterOf = async (kit: Kit) => (await kit.auth.$context).adapter;

const sessionIds = async (kit: Kit, userId: string) =>
  (
    await (
      await adapterOf(kit)
    ).findMany<{ id: string }>({
      model: "session",
      where: [{ field: "userId", value: userId }],
    })
  ).map((s) => s.id);

const codeRows = async (kit: Kit) =>
  (
    await (
      await adapterOf(kit)
    ).findMany<{ identifier: string }>({
      model: "verification",
    })
  ).filter((v) => v.identifier.startsWith("electron:")).length;

/** Approves and exchanges for `user`; returns the app's cookie. */
async function signInApp(kit: Kit, user: TestUser): Promise<string> {
  const start = desktopStart();
  const approved = await approveDesktop(kit, user, start);
  expect(approved.status).toBe(200);
  const { electron_authorization_code: code } = (await approved.json()) as {
    electron_authorization_code: string;
  };
  const exchanged = await exchangeDesktop(kit, start, code);
  expect(exchanged.status).toBe(200);
  return cookiesOf(exchanged);
}

const asCookie = (cookie: string) => ({ headers: new Headers({ cookie }) });

forEachServerEngine(
  "desktop sign-in",
  (get) => {
    it("a password sign-in that carries the desktop query is refused", async () => {
      const kit = get();
      const { alice } = kit.users;
      const r = await auth(kit, `/sign-in/email?${desktopStart().query}`, {
        method: "POST",
        body: JSON.stringify({ email: alice.email, password: alice.password }),
      });
      expect(r.status).toBe(400);
      const body = await r.text();
      expect(JSON.parse(body)).toMatchObject({
        code: "DESKTOP_APPROVAL_REQUIRED",
      });
      expect(body).not.toContain("electron_authorization_code");
      expect(cookiesOf(r)).not.toContain("session_token");
      expect(cookiesOf(r)).not.toContain("transfer_token");
    });

    it("a passkey sign-in that carries the desktop query is refused", async () => {
      const kit = get();
      const r = await auth(
        kit,
        `/passkey/verify-authentication?${desktopStart().query}`,
        { method: "POST", body: JSON.stringify({ response: {} }) },
      );
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({
        code: "DESKTOP_APPROVAL_REQUIRED",
      });
      expect(cookiesOf(r)).not.toContain("session_token");
    });

    it("approve then exchange gives the app a session of its own", async () => {
      const kit = get();
      const { alice } = kit.users;
      const browser = await signIn(kit, alice.email, alice.password);
      const browserSession = await kit.auth.api.getSession({
        headers: browser,
      });
      const before = await sessionIds(kit, alice.id);
      const start = desktopStart();
      const approved = await approveDesktop(
        kit,
        { ...alice, headers: browser },
        start,
      );
      expect(approved.status).toBe(200);
      const { electron_authorization_code: code } = (await approved.json()) as {
        electron_authorization_code: string;
      };
      const exchanged = await exchangeDesktop(kit, start, code);
      expect(exchanged.status).toBe(200);
      const me = await kit.request(
        asCookie(cookiesOf(exchanged)),
        "GET",
        "/api/me",
      );
      expect(me.status).toBe(200);
      expect(await me.json()).toMatchObject({ user: { email: alice.email } });
      const added = (await sessionIds(kit, alice.id)).filter(
        (id) => !before.includes(id),
      );
      expect(added).toHaveLength(1);
      expect(added[0]).not.toBe(browserSession?.session.id);
      expect(before).toContain(browserSession?.session.id);
    });

    it("the app's session starts locked", async () => {
      const kit = get();
      const user = await newMember(kit, "member");
      const { dek } = await setupPersonal(kit, user);
      await unlockAs(kit, user, dek);
      const status = async (u: { headers: Headers }) =>
        (await (
          await kit.request(u, "GET", "/api/personal/status")
        ).json()) as { unlocked: boolean };
      expect(await status(user)).toMatchObject({ unlocked: true });
      const app = asCookie(await signInApp(kit, user));
      expect(await status(app)).toMatchObject({ unlocked: false });
    });

    it("an exchange with the wrong verifier is refused and spends the code", async () => {
      const kit = get();
      const start = desktopStart();
      const approved = await approveDesktop(kit, kit.users.alice, start);
      const { electron_authorization_code: code } = (await approved.json()) as {
        electron_authorization_code: string;
      };
      const wrong = await exchangeDesktop(
        kit,
        { ...start, verifier: desktopStart().verifier },
        code,
      );
      expect(wrong.status).toBe(400);
      expect((await exchangeDesktop(kit, start, code)).status).toBe(404);
    });

    it("an exchange from an untrusted origin is refused", async () => {
      const kit = get();
      const start = desktopStart();
      const approved = await approveDesktop(kit, kit.users.alice, start);
      const { electron_authorization_code: code } = (await approved.json()) as {
        electron_authorization_code: string;
      };
      for (const origin of ["other:/", ""]) {
        const r = await exchangeDesktop(kit, start, code, origin);
        expect({ origin, status: r.status }).toEqual({ origin, status: 403 });
        expect(await r.json()).toMatchObject({ code: "INVALID_ORIGIN" });
      }
      expect((await exchangeDesktop(kit, start, code)).status).toBe(200);
    });

    it("the desktop query is refused on every other path", async () => {
      const kit = get();
      const { query } = desktopStart();
      for (const [method, path, body] of [
        [
          "POST",
          "/sign-up/email",
          { email: "new@example.com", password: "x".repeat(14), name: "N" },
        ],
        ["POST", "/sign-in/sso", { providerId: "x", callbackURL: "/" }],
        ["GET", "/verify-email?token=x"],
        ["GET", "/sso/callback/x?code=x&state=x"],
        ["GET", "/get-session"],
      ] as const) {
        const sep = path.includes("?") ? "&" : "?";
        const r = await auth(kit, `${path}${sep}${query}`, {
          method,
          ...(body && { body: JSON.stringify(body) }),
        });
        expect({ path, status: r.status }).toEqual({ path, status: 400 });
        expect(await r.json()).toMatchObject({
          code: "DESKTOP_APPROVAL_REQUIRED",
        });
      }
    });

    it("every open Better Auth path but the approval and the exchange refuses the desktop query", async () => {
      const kit = get();
      const { query } = desktopStart();
      const api = kit.auth.api as unknown as Record<
        string,
        { path?: string; options?: { method?: string | string[] } }
      >;
      const answers: Record<string, number> = {};
      for (const e of Object.values(api)) {
        if (typeof e?.path !== "string") continue;
        const method = [e.options?.method ?? "GET"].flat()[0];
        const path = e.path.replace(/:[^/]+/g, "x");
        const send = (type: string, body: string) =>
          auth(kit, `${path}?${query}`, {
            method: method === "*" ? "POST" : method,
            ...(method !== "GET" && { body }),
            headers: {
              "content-type": type,
              [kit.deps.config.clientIpHeader]: `10.9.${path.length}.1`,
            },
          });
        let r = await send("application/json", "{}");
        // The token and revoke endpoints read forms only.
        if (r.status === 415) {
          r = await send("application/x-www-form-urlencoded", "");
        }
        const { code } = (await r.json().catch(() => ({}))) as {
          code?: string;
        };
        if (r.status !== 404 && code !== "DESKTOP_APPROVAL_REQUIRED") {
          answers[e.path] = r.status;
        }
      }
      expect(answers).toEqual({
        // Static metadata, served by the provider's onRequest before any hook.
        "/.well-known/oauth-authorization-server": 200,
        "/electron/token": 403,
        "/electron/transfer-user": 401,
      });
    });

    it("an aios: address is refused as a callbackURL or redirectTo", async () => {
      const kit = get();
      const { bob } = kit.users;
      const sent = kit.mail.sent.length;
      await kit.auth.api.requestPasswordReset({
        body: { email: bob.email, redirectTo: "/reset" },
      });
      const token = kit.mail.sent
        .slice(sent)
        .find((m) => m.to === bob.email)
        ?.text.match(/reset-password\/([^?\s]+)/)?.[1];
      expect(token).toBeDefined();
      const evil = encodeURIComponent("aios://evil.example.com/x");
      for (const [method, path, body] of [
        ["GET", `/reset-password/${token}?callbackURL=${evil}`],
        ["GET", `/verify-email?token=x&callbackURL=${evil}`],
        [
          "POST",
          "/request-password-reset",
          { email: bob.email, redirectTo: "AIOS:/x" },
        ],
        ["POST", "/sign-in/sso", { providerId: "x", callbackURL: "aios:/x" }],
      ] as const) {
        const r = await auth(kit, path, {
          method,
          ...(body && { body: JSON.stringify(body) }),
        });
        expect({ path, status: r.status }).toEqual({ path, status: 403 });
        expect(r.headers.get("location")).toBeNull();
      }
    });

    it("a transfer_token cookie is refused", async () => {
      const kit = get();
      const { alice } = kit.users;
      // The plugin's parser trims around the "=", so these spellings count too.
      for (const cookie of [
        "better-auth.transfer_token=x",
        "__Secure-better-auth.transfer_token=x",
        "better-auth.transfer_token =x",
        "better-auth.transfer_token= x",
      ]) {
        const before = await sessionIds(kit, alice.id);
        const r = await auth(kit, "/sign-in/email", {
          method: "POST",
          headers: { cookie },
          body: JSON.stringify({
            email: alice.email,
            password: alice.password,
          }),
        });
        expect({ cookie, status: r.status }).toEqual({ cookie, status: 400 });
        expect(await sessionIds(kit, alice.id)).toEqual(before);
      }
    });

    it("init-oauth-proxy answers 404", async () => {
      const kit = get();
      const r = await auth(
        kit,
        "/electron/init-oauth-proxy?provider=x&state=s&code_challenge=c",
        { method: "GET" },
      );
      expect(r.status).toBe(404);
    });

    it("approve from another site is refused", async () => {
      const kit = get();
      const before = await codeRows(kit);
      const r = await approveDesktop(
        kit,
        kit.users.alice,
        desktopStart(),
        "https://evil.example.com",
      );
      expect(r.status).toBe(403);
      expect(await r.text()).not.toContain("electron_authorization_code");
      expect(await codeRows(kit)).toBe(before);
    });

    it("approve without a session is refused", async () => {
      const kit = get();
      const before = await codeRows(kit);
      const r = await approveDesktop(
        kit,
        { ...kit.users.alice, headers: new Headers() },
        desktopStart(),
      );
      expect(r.status).toBe(401);
      expect(await codeRows(kit)).toBe(before);
    });

    it("a non-member cannot approve", async () => {
      const kit = get();
      const before = await codeRows(kit);
      const refused = async (user: { headers: Headers }) => {
        const r = await approveDesktop(
          kit,
          { ...kit.users.mallory, headers: user.headers },
          desktopStart(),
        );
        return { status: r.status, body: await r.json() };
      };
      expect(await refused(kit.users.mallory)).toMatchObject({
        status: 403,
        body: { code: "NOT_A_MEMBER" },
      });

      const adapter = await adapterOf(kit);
      const banned = await newMember(kit, "member");
      await adapter.update({
        model: "user",
        where: [{ field: "id", value: banned.id }],
        update: { banned: true },
      });
      expect(await refused(banned)).toMatchObject({
        status: 403,
        body: { code: "NOT_A_MEMBER" },
      });

      // Through the app the session gate may answer first; the hook holds without it.
      const held = await newMember(kit, "member");
      await adapter.update({
        model: "user",
        where: [{ field: "id", value: held.id }],
        update: { mustChangePassword: true },
      });
      expect((await refused(held)).status).toBe(403);
      const direct = await kit.auth.handler(
        new Request(
          `${kit.deps.config.publicUrl}/api/auth/electron/transfer-user?${desktopStart().query}`,
          {
            method: "POST",
            headers: {
              origin: kit.deps.config.publicUrl,
              "content-type": "application/json",
              cookie: held.headers.get("cookie") ?? "",
            },
            body: "{}",
          },
        ),
      );
      expect({
        status: direct.status,
        body: await direct.json(),
      }).toMatchObject({ status: 403, body: { code: "NOT_A_MEMBER" } });
      expect(await codeRows(kit)).toBe(before);
    });

    it("removing the member ends the app's session", async () => {
      const kit = get();
      const { carol } = kit.users;
      const app = asCookie(await signInApp(kit, carol));
      expect((await kit.request(app, "GET", "/api/me")).status).toBe(200);
      await removeMember(kit.deps, kit.users.admin, carol.id);
      expect((await kit.request(app, "GET", "/api/me")).status).toBe(401);
    });

    it("approval and exchange are audited", async () => {
      const kit = get();
      const { alice } = kit.users;
      const approvedBefore = (await storedAuditRows(kit, "desktop.approved"))
        .length;
      const signInsBefore = (await storedAuditRows(kit, "sign-in")).length;
      await signInApp(kit, alice);
      const approved = (await storedAuditRows(kit, "desktop.approved")).slice(
        approvedBefore,
      );
      expect(approved).toEqual([
        { actorId: alice.id, subjectId: null, data: {} },
      ]);
      const signIns = (await storedAuditRows(kit, "sign-in")).slice(
        signInsBefore,
      );
      expect(signIns).toEqual([
        { actorId: alice.id, subjectId: null, data: { method: "desktop" } },
      ]);
    });

    it("/api/audit/verify stays ok after all of the above", async () => {
      const kit = get();
      const r = await kit.request(kit.users.owner, "GET", "/api/audit/verify");
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ ok: true });
    });
  },
  // Passkeys on, so the walk above covers their paths.
  { withMail: true, config: { passkeys: true } },
);

forEachServerEngine(
  "desktop sign-in turned off",
  (get) => {
    it("with desktop sign-in off both routes answer 404", async () => {
      const kit = get();
      const start = desktopStart();
      expect((await approveDesktop(kit, kit.users.alice, start)).status).toBe(
        404,
      );
      expect((await exchangeDesktop(kit, start, "x")).status).toBe(404);
    });
  },
  { config: { desktopSignIn: false } },
);

forEachEngine(
  "desktop sign-in through single sign-on",
  (ctx) => {
    let idp: MockIdp | undefined;
    let kit: Kit | undefined;
    beforeAll(async () => {
      idp = await startMockIdp({ port: 0 });
      kit = await makeKit(ctx, {
        config: {
          oidcProviders: [
            {
              id: "auto",
              join: "auto",
              trusted: true,
              issuer: idp.issuer,
              clientId: idp.clientId,
              clientSecret: idp.clientSecret,
              domains: ["example.com"],
              defaultRole: "member",
              label: "auto",
            },
          ],
        },
      });
    });
    afterAll(() => idp?.close());

    it("single sign-on does not yield a code by itself", async () => {
      if (kit === undefined) throw new Error("test: no kit");
      const start = desktopStart();
      const { callback } = await authorizeSso(
        kit,
        "auto",
        { sub: "d-1", email: "desktop-1@example.com", name: "D" },
        undefined,
        `${kit.deps.config.publicUrl}/desktop-approve?${start.query}`,
      );
      const r = await callback();
      expect(r.status).toBe(302);
      expect(r.headers.get("location")).toBe(
        `${kit.deps.config.publicUrl}/desktop-approve?${start.query}`,
      );
      expect(await r.text()).not.toContain("electron_authorization_code");
      expect(cookiesOf(r)).not.toMatch(
        /better-auth\.(electron|transfer_token)=/,
      );
      const user = await findUser(kit, "desktop-1@example.com");
      if (user === null) throw new Error("test: no user");
      const approved = await approveDesktop(
        kit,
        {
          ...kit.users.alice,
          id: user.id,
          headers: new Headers({ cookie: cookiesOf(r) }),
        },
        start,
      );
      expect(approved.status).toBe(200);
      expect(await approved.json()).toMatchObject({
        electron_authorization_code: expect.any(String),
      });
    });
  },
  { authMigrations: authMigrationsFor(schemaConfig) },
);
