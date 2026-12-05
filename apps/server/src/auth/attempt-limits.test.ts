import { asOwner, sql } from "@aios/core/testing";
import { beforeAll, expect, it, vi } from "vitest";
import { createApp } from "../http/app.js";
import {
  forEachServerEngine,
  type Kit,
  newMember,
  type TestUser,
} from "../testing/kit.js";
import { DEVICE_COOKIE, DEVICE_TTL_SECONDS } from "./attempt-limits.js";
import { createAuth } from "./auth.js";
import { createInvite } from "./invites.js";

// A test here makes a dozen or more password hashes, each tens of milliseconds
// alone and several times that while other suites share the machine.
vi.setConfig({ testTimeout: 60_000 });

const TEN_MINUTES = 10 * 60_000;

let addressSeq = 0;
/** A client address of its own, so the per-address ceiling never mixes tests. */
const newAddress = () => {
  addressSeq += 1;
  return `10.${addressSeq >> 8}.${addressSeq & 255}.1`;
};

type Client = { address?: string; cookie?: string };

async function post(
  kit: Kit,
  path: string,
  body: unknown,
  client: Client = {},
): Promise<Response> {
  const headers = new Headers({
    origin: kit.deps.config.publicUrl,
    "content-type": "application/json",
  });
  if (client.address) headers.set("x-real-ip", client.address);
  if (client.cookie) headers.set("cookie", client.cookie);
  return kit.app.request(`${kit.deps.config.publicUrl}/api/auth${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const signInHttp = (
  kit: Kit,
  email: string,
  password: string,
  client: Client = {},
) => post(kit, "/sign-in/email", { email, password }, client);

/** The `name=value` of the device cookie a response set. */
function deviceCookieOf(r: Response): string {
  const c = r.headers
    .getSetCookie()
    .find((h) => h.startsWith(`${DEVICE_COOKIE}=`));
  if (c === undefined) throw new Error("no device cookie");
  return c.split(";")[0] as string;
}

/** Counts every password verification Better Auth makes from now on. */
async function countChecks(kit: Kit): Promise<() => number> {
  const { password } = await kit.auth.$context;
  const verify = password.verify;
  let n = 0;
  password.verify = (data) => {
    n += 1;
    return verify(data);
  };
  return () => n;
}

/** Status, headers and body, for comparing two answers byte for byte. */
async function wire(r: Response) {
  return { status: r.status, headers: [...r.headers], body: await r.text() };
}

async function failTimes(
  kit: Kit,
  email: string,
  n: number,
  client: Client,
): Promise<void> {
  for (let i = 0; i < n; i++) {
    const r = await signInHttp(kit, email, "wrong-password-0", client);
    expect(r.status).toBe(401);
  }
}

forEachServerEngine(
  "sign-in attempt limits",
  (get) => {
    let checks: () => number;
    let user: TestUser;
    let client: Client;

    const signInRight = (c: Client = client) =>
      signInHttp(get(), user.email, user.password, c);

    beforeAll(async () => {
      checks = await countChecks(get());
    });

    it("the 11th attempt in 10 minutes is answered as a wrong password without a check, until the window passes", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      client = { address: newAddress() };
      const before = checks();
      // Each of the ten reaches the check: the before-hook counts by the
      // submitted email before the password is verified.
      await failTimes(kit, user.email, 10, client);
      expect(checks() - before).toBe(10);
      const r = await signInRight();
      expect(r.status).toBe(401);
      expect(await r.json()).toMatchObject({
        code: "INVALID_EMAIL_OR_PASSWORD",
      });
      expect(checks() - before).toBe(10);
      const locks = kit.log.lines.filter((l) => l.includes("refuses clients"));
      expect(locks).toHaveLength(1);

      kit.clock.advance(TEN_MINUTES);
      expect((await signInRight()).status).toBe(200);
    });

    it("a success clears the count: the after-hook tells success from failure", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      client = { address: newAddress() };
      await failTimes(kit, user.email, 9, client);
      expect((await signInRight()).status).toBe(200);
      const before = checks();
      await failTimes(kit, user.email, 10, client);
      expect(checks() - before).toBe(10);
      expect((await signInRight()).status).toBe(401);
    });

    it("an unknown email is answered byte for byte as a known one, throttled and not", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      const unknown = "nobody-here@example.com";
      client = { address: newAddress() };
      const known = await wire(
        await signInHttp(kit, user.email, "wrong-password-0", client),
      );
      const stranger = await wire(
        await signInHttp(kit, unknown, "wrong-password-0", client),
      );
      expect(stranger).toEqual(known);
      await failTimes(kit, user.email, 9, client);
      await failTimes(kit, unknown, 9, client);
      const knownThrottled = await wire(
        await signInHttp(kit, user.email, "wrong-password-0", client),
      );
      const strangerThrottled = await wire(
        await signInHttp(kit, unknown, "wrong-password-0", client),
      );
      expect(strangerThrottled).toEqual(knownThrottled);
      expect(knownThrottled).toEqual(known);
    });

    it("with every client on one address, three quick sign-ins by one person do not block another", async () => {
      const kit = get();
      const a = await newMember(kit, "member");
      const b = await newMember(kit, "member");
      // No address header: every request shares Better Auth's one bucket.
      for (let i = 0; i < 3; i++) {
        await signInHttp(kit, a.email, "wrong-password-0");
      }
      expect((await signInHttp(kit, b.email, b.password)).status).toBe(200);
    });

    it("a browser holding the account's device cookie signs in while the account is locked to others", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      client = { address: newAddress() };
      const cookie = deviceCookieOf(await signInRight());
      await failTimes(kit, user.email, 11, client);
      expect((await signInRight()).status).toBe(401);
      expect((await signInRight({ ...client, cookie })).status).toBe(200);
      // The known browser's success leaves the strangers' count in place.
      expect((await signInRight()).status).toBe(401);
    });

    it("another spelling of the email's case shares the account's count", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      client = { address: newAddress() };
      await failTimes(kit, user.email.toUpperCase(), 10, client);
      const before = checks();
      expect((await signInRight()).status).toBe(401);
      expect(checks()).toBe(before);
    });

    it("a device cookie is locked after its own 10 failures, and the lock reaches no other cookie", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      client = { address: newAddress() };
      const c1 = deviceCookieOf(await signInRight());
      const c2 = deviceCookieOf(await signInRight());
      expect(c2).not.toBe(c1);
      const before = checks();
      await failTimes(kit, user.email, 10, { ...client, cookie: c1 });
      expect(checks() - before).toBe(10);
      expect((await signInRight({ ...client, cookie: c1 })).status).toBe(401);
      expect(checks() - before).toBe(10);
      expect((await signInRight({ ...client, cookie: c2 })).status).toBe(200);
      // Nor did it count against the account.
      expect((await signInRight()).status).toBe(200);
    });

    it("a tampered cookie or another account's cookie counts as no cookie", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      const other = await newMember(kit, "member");
      client = { address: newAddress() };
      const own = deviceCookieOf(await signInRight());
      const others = deviceCookieOf(
        await signInHttp(kit, other.email, other.password, client),
      );
      await failTimes(kit, user.email, 11, client);
      // The signed value's expiry moved one millisecond later.
      const parts = own.slice(DEVICE_COOKIE.length + 1).split(".");
      parts[2] = String(Number(parts[2]) + 1);
      const tampered = `${DEVICE_COOKIE}=${parts.join(".")}`;
      for (const cookie of [tampered, others, `${DEVICE_COOKIE}=junk`]) {
        expect((await signInRight({ ...client, cookie })).status).toBe(401);
      }
      expect((await signInRight({ ...client, cookie: own })).status).toBe(200);
    });

    it("after the auth secret rotates, an old device cookie counts as no cookie", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      client = { address: newAddress() };
      const cookie = deviceCookieOf(await signInRight());
      const { config } = kit.deps;
      const auth = createAuth({
        ...kit.deps,
        onAccessChange: () => {},
        config: {
          ...config,
          authSecrets: `2:rotated-secret-for-tests-only-0123456789,${config.authSecrets}`,
        },
        now: kit.clock.now,
      });
      const rotated = { ...kit, app: createApp({ ...kit.deps, auth }) };
      const signInRotated = (c: Client) =>
        signInHttp(rotated, user.email, user.password, c);
      const fresh = deviceCookieOf(await signInRotated(client));
      await failTimes(rotated, user.email, 11, client);
      expect((await signInRotated({ ...client, cookie })).status).toBe(401);
      expect((await signInRotated({ ...client, cookie: fresh })).status).toBe(
        200,
      );
    });

    it("an expired device cookie counts as no cookie", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      client = { address: newAddress() };
      const cookie = deviceCookieOf(await signInRight());
      kit.clock.advance(DEVICE_TTL_SECONDS * 1000);
      await failTimes(kit, user.email, 11, client);
      expect((await signInRight({ ...client, cookie })).status).toBe(401);
    });

    it("of 30 concurrent wrong sign-ins at one account, 10 reach the password check", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      const before = checks();
      const rs = await Promise.all(
        Array.from({ length: 30 }, () =>
          signInHttp(kit, user.email, "wrong-password-0", {
            address: newAddress(),
          }),
        ),
      );
      expect(rs.map((r) => r.status)).toEqual(Array(30).fill(401));
      expect(checks() - before).toBe(10);
    });

    it("a wrong current password counts towards the limit on change-password", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      client = {
        address: newAddress(),
        cookie: user.headers.get("cookie") ?? "",
      };
      const change = (currentPassword: string) =>
        post(
          kit,
          "/change-password",
          { currentPassword, newPassword: "a-new-long-password" },
          client,
        );
      const before = checks();
      for (let i = 0; i < 10; i++) {
        expect((await change("wrong-password-0")).status).toBe(400);
      }
      expect(checks() - before).toBe(10);
      const r = await change(user.password);
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({ code: "INVALID_PASSWORD" });
      expect(checks() - before).toBe(10);
    });

    it("send-verification-email, which mails on anyone's request, is not reachable over HTTP", async () => {
      const kit = get();
      const before = kit.mail.sent.length;
      const r = await post(
        kit,
        "/send-verification-email",
        { email: kit.users.alice.email },
        { address: newAddress() },
      );
      expect(r.status).toBe(404);
      expect(kit.mail.sent.length).toBe(before);
    });

    it("verify-password, which checks a password, is not reachable over HTTP", async () => {
      const kit = get();
      user = await newMember(kit, "member");
      const r = await post(
        kit,
        "/verify-password",
        { password: user.password },
        { cookie: user.headers.get("cookie") ?? "" },
      );
      expect(r.status).toBe(404);
    });

    // A measurement, not a check: MEASURE_TIMING=1 prints the medians.
    it.runIf(process.env.MEASURE_TIMING)(
      "a throttled answer takes about as long as a wrong password's",
      async () => {
        const kit = get();
        user = await newMember(kit, "member");
        const time = async () => {
          const start = performance.now();
          await signInHttp(kit, user.email, "wrong-password-0", {
            address: newAddress(),
          });
          return performance.now() - start;
        };
        const median = (xs: number[]) =>
          [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
        const wrong: number[] = [];
        for (let i = 0; i < 20; i++) {
          if (i % 10 === 0) kit.clock.advance(TEN_MINUTES);
          wrong.push(await time());
        }
        kit.clock.advance(TEN_MINUTES);
        await failTimes(kit, user.email, 10, { address: newAddress() });
        const throttled: number[] = [];
        for (let i = 0; i < 20; i++) throttled.push(await time());
        console.log(
          `timing ${kit.deps.config.engine}: wrong password ${median(wrong).toFixed(1)} ms, throttled ${median(throttled).toFixed(1)} ms`,
        );
      },
    );

    it("an invitation is accepted while its email is locked to strangers", async () => {
      const kit = get();
      const email = "locked-invitee@example.com";
      const { id } = await createInvite(kit.deps, kit.users.admin, {
        email,
        role: "member",
      });
      await failTimes(kit, email, 11, { address: newAddress() });
      const r = await kit.request(null, "POST", `/api/invite/${id}`, {
        name: "Invitee",
        password: "invitee-secret-1",
      });
      expect(r.status).toBe(200);
      expect(deviceCookieOf(r)).toMatch(/^aios\.device=/);
    });
  },
  { withMail: true },
);

forEachServerEngine(
  "sign-in flood ceiling",
  (get) => {
    it("31 sign-in requests in 10 seconds from one address get 429", async () => {
      const kit = get();
      const statuses: number[] = [];
      for (let i = 0; i < 31; i++) {
        const r = await signInHttp(
          kit,
          `flood-${i}@example.com`,
          "wrong-password-0",
        );
        statuses.push(r.status);
      }
      expect(statuses.slice(0, 30)).toEqual(Array(30).fill(401));
      expect(statuses[30]).toBe(429);
    });

    // Better Auth limits these paths to 3 requests per window per address, and
    // behind the bundled proxy one address can be everyone. Each needs a
    // ceiling in rateLimit.customRules, or a line here saying why not.
    const SHARED_TRIPWIRE: Record<string, string> = {
      "/sign-up/email": "sign-up is disabled, so the path only refuses",
      "/sign-in/social": "no social provider is configured",
      "/change-email":
        "the web app does not call it; give it a ceiling with the screen that does",
    };
    const tight = (path: string) =>
      ["/sign-in", "/sign-up", "/change-password", "/change-email"].some((p) =>
        path.startsWith(p),
      ) ||
      path.startsWith("/forget-password") ||
      [
        "/request-password-reset",
        "/send-verification-email",
        "/email-otp/send-verification-otp",
        "/email-otp/request-password-reset",
      ].includes(path);

    it("no auth path lets four quick requests from one address block that address", async () => {
      const kit = get();
      const api = kit.auth.api as unknown as Record<string, { path?: string }>;
      const paths = [
        ...new Set(
          Object.values(api)
            .map((e) => e?.path)
            .filter((p): p is string => typeof p === "string" && tight(p)),
        ),
      ];
      expect(paths).toContain("/sign-in/email");
      const blocked: Record<string, number[]> = {};
      for (const path of paths) {
        const address = newAddress();
        const statuses: number[] = [];
        for (let i = 0; i < 4; i++) {
          statuses.push((await post(kit, path, {}, { address })).status);
        }
        if (statuses.includes(429)) blocked[path] = statuses;
      }
      expect(Object.keys(blocked).sort()).toEqual(
        Object.keys(SHARED_TRIPWIRE).sort(),
      );
    });

    // The walk's tight filter does not match these, and Better Auth's default
    // ceiling (100 in 10 seconds) is not the one meant.
    it.each([
      [
        "approvals",
        "/electron/transfer-user?client_id=electron&state=s&code_challenge=c",
      ],
      ["exchanges", "/electron/token"],
    ])(
      "sixty-one %s in a minute from one address: the first sixty are not 429 and the sixty-first is",
      async (_, path) => {
        const kit = get();
        const address = newAddress();
        const statuses: number[] = [];
        for (let i = 0; i < 61; i++) {
          statuses.push((await post(kit, path, {}, { address })).status);
        }
        expect(statuses.slice(0, 60)).not.toContain(429);
        expect(statuses[60]).toBe(429);
      },
    );

    it("four single sign-on starts in 10 seconds from one address are not rate limited", async () => {
      const kit = get();
      const address = newAddress();
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) {
        const r = await post(
          kit,
          "/sign-in/sso",
          { providerId: "none", callbackURL: "/" },
          { address },
        );
        statuses.push(r.status);
      }
      expect(statuses).not.toContain(429);
    });

    it("four passkey sign-in starts in 10 seconds from one address are not rate limited", async () => {
      const kit = get();
      const address = newAddress();
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) {
        const r = await kit.app.request(
          `${kit.deps.config.publicUrl}/api/auth/passkey/generate-authenticate-options`,
          { headers: { "x-real-ip": address } },
        );
        statuses.push(r.status);
      }
      expect(statuses).toEqual([200, 200, 200, 200]);
    });
  },
  { config: { passkeys: true } },
);

forEachServerEngine(
  "reset request limits",
  (get) => {
    const reset = (kit: Kit, email: string, address: string) =>
      post(kit, "/request-password-reset", { email }, { address });

    it("a completed password reset lets the person in with the new password while strangers had the account locked", async () => {
      const kit = get();
      const user = await newMember(kit, "member");
      const client = { address: newAddress() };
      await failTimes(kit, user.email, 10, client);
      expect(
        (await signInHttp(kit, user.email, user.password, client)).status,
      ).toBe(401);
      const before = kit.mail.sent.length;
      await reset(kit, user.email, client.address);
      const token = kit.mail.sent
        .slice(before)
        .find((m) => m.to === user.email)
        ?.text.match(/reset-password\/([^?\s]+)/)?.[1];
      expect(token).toBeDefined();
      await kit.auth.api.resetPassword({
        body: { newPassword: "new-secret-12345", token },
      });
      expect(
        (await signInHttp(kit, user.email, "new-secret-12345", client)).status,
      ).toBe(200);
    });

    it("a fourth reset request for one email in an hour is answered the same and sends no mail", async () => {
      const kit = get();
      const user = await newMember(kit, "member");
      const address = newAddress();
      const mailsTo = (to: string) =>
        kit.mail.sent.filter((m) => m.to === to).length;
      const answers = [];
      for (let i = 0; i < 4; i++) {
        answers.push(await wire(await reset(kit, user.email, address)));
      }
      expect(answers[0]?.status).toBe(200);
      for (const a of answers) expect(a).toEqual(answers[0]);
      expect(mailsTo(user.email)).toBe(3);

      // Per email: another one is untouched.
      const other = await newMember(kit, "member");
      expect((await reset(kit, other.email, address)).status).toBe(200);
      expect(mailsTo(other.email)).toBe(1);

      kit.clock.advance(60 * 60_000);
      await reset(kit, user.email, address);
      expect(mailsTo(user.email)).toBe(4);
    });

    it("an unknown email's fourth request is answered as a known one's", async () => {
      const kit = get();
      const user = await newMember(kit, "member");
      const address = newAddress();
      for (let i = 0; i < 3; i++) {
        await reset(kit, user.email, address);
        await reset(kit, "no-account@example.com", address);
      }
      expect(
        await wire(await reset(kit, "no-account@example.com", address)),
      ).toEqual(await wire(await reset(kit, user.email, address)));
    });

    it("neither the log nor the table holds a submitted email or password", async () => {
      const kit = get();
      const canaryEmail = "Canary-Q7X@Example.com";
      const canaryPassword = "canary-password-z9";
      const user = await newMember(kit, "member");
      const address = newAddress();
      for (let i = 0; i < 12; i++) {
        await signInHttp(kit, canaryEmail, canaryPassword, { address });
        await signInHttp(kit, user.email, canaryPassword, { address });
      }
      for (let i = 0; i < 4; i++) {
        await reset(kit, canaryEmail, address);
        await reset(kit, user.email, address);
      }
      const dump = JSON.stringify(
        (
          await asOwner(
            kit.deps.db,
            sql`select key, count, expires_at from app.attempt_counts`,
          )
        ).rows,
      ).toLowerCase();
      expect(dump).toContain("account:");
      expect(dump).toContain("reset:");
      const text = kit.log.text().toLowerCase();
      for (const canary of [
        canaryEmail.toLowerCase(),
        "canary-q7x",
        canaryPassword,
        user.email,
      ]) {
        expect(dump).not.toContain(canary);
        expect(text).not.toContain(canary);
      }
    });
  },
  { withMail: true },
);
