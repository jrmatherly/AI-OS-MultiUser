// Server side of @better-auth/electron 1.7.28, driven with fetch-style requests. No Electron needed.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { electron } from "@better-auth/electron";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";

const SCHEME = "com.example.aios";
const BASE = "http://localhost:3000";
const db = { user: [], session: [], account: [], verification: [], rateLimit: [] };
const make = (trusted) =>
  betterAuth({
    baseURL: BASE,
    secret: "x".repeat(40),
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    trustedOrigins: trusted,
    rateLimit: { enabled: false },
    plugins: [electron()],
  });
const auth = make([BASE, `${SCHEME}:/`]);
const authNoScheme = make([BASE]);

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url"), state: randomBytes(8).toString("hex") };
};
const call = (a, path, { body, cookie, origin = BASE, method = "POST" } = {}) =>
  a.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method,
      headers: { "content-type": "application/json", origin, ...(cookie && { cookie }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
const cookiesOf = (res) => res.headers.getSetCookie().map((c) => c.split(";")[0]);
const q = (p) => `client_id=electron&code_challenge=${p.challenge}&state=${p.state}`;

await auth.api.signUpEmail({ body: { email: "a@example.com", password: "correct horse battery", name: "A" } });
const creds = { email: "a@example.com", password: "correct horse battery" };
const out = {};

// 1. Browser sign-in carrying the app's challenge and state.
let p = pkce();
let res = await call(auth, `/sign-in/email?${q(p)}`, { body: creds });
let json = await res.json();
const browserCookies = cookiesOf(res);
out.signInStatus = res.status;
out.codeLength = json.electron_authorization_code?.length;
const redirect = res.headers.getSetCookie().find((c) => c.startsWith("better-auth.electron="));
out.redirectCookieHttpOnly = /httponly/i.test(redirect ?? "");
const browserSession = browserCookies.find((c) => c.includes("session_token"));

// 2. A thief holding the deep link (code and state) but no verifier.
res = await call(auth, "/electron/token", { body: { token: json.electron_authorization_code, state: p.state, code_verifier: "guess" }, origin: `${SCHEME}:/` });
out.thiefStatus = res.status;
// ... and then the real app with the right verifier.
res = await call(auth, "/electron/token", { body: { token: json.electron_authorization_code, state: p.state, code_verifier: p.verifier }, origin: `${SCHEME}:/` });
out.realAppAfterThiefStatus = res.status;

// 3. A clean exchange.
p = pkce();
res = await call(auth, `/sign-in/email?${q(p)}`, { body: creds });
json = await res.json();
const src = cookiesOf(res).find((c) => c.includes("session_token"));
res = await call(auth, "/electron/token", { body: { token: json.electron_authorization_code, state: p.state, code_verifier: p.verifier }, origin: `${SCHEME}:/` });
const exchanged = await res.json();
out.cleanStatus = res.status;
out.appSessionDiffersFromBrowser = !src.includes(encodeURIComponent(exchanged.token)) && !src.includes(exchanged.token);
out.sessionsNow = db.session.length;

// 4. Same exchange without the scheme in trustedOrigins.
p = pkce();
res = await call(authNoScheme, `/sign-in/email?${q(p)}`, { body: creds });
json = await res.json();
res = await call(authNoScheme, "/electron/token", { body: { token: json.electron_authorization_code, state: p.state, code_verifier: p.verifier }, origin: `${SCHEME}:/` });
out.untrustedSchemeStatus = res.status;

// 5. Already signed in in the browser: transfer with no password and no page.
p = pkce();
res = await call(auth, `/electron/transfer-user?${q(p)}`, { body: {}, cookie: browserSession });
json = await res.json();
out.transferStatus = res.status;
res = await call(auth, "/electron/token", { body: { token: json.electron_authorization_code, state: p.state, code_verifier: p.verifier }, origin: `${SCHEME}:/` });
out.transferExchangeStatus = res.status;

// 6. The browser signs out before the app exchanges.
p = pkce();
res = await call(auth, `/sign-in/email?${q(p)}`, { body: creds });
json = await res.json();
const c6 = cookiesOf(res).filter((c) => c.includes("session")).join("; ");
await call(auth, "/sign-out", { body: {}, cookie: c6 });
res = await call(auth, "/electron/token", { body: { token: json.electron_authorization_code, state: p.state, code_verifier: p.verifier }, origin: `${SCHEME}:/` });
out.afterBrowserSignOutStatus = res.status;

console.log(JSON.stringify(out, null, 1));
assert.equal(out.cleanStatus, 200);
