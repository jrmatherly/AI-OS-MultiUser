// Phase 4 identity research: passkey register and sign-in with a software authenticator, Better Auth 1.7.29 on PGlite.
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PGliteDialect } from "kysely";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { admin } from "better-auth/plugins";
import { passkey } from "@better-auth/passkey";
import { encodeCBOR } from "@levischuck/tiny-cbor";

const PUBLIC = "https://aios.example.test";
const RP_ID = "aios.example.test";
const b64u = (b) => Buffer.from(b).toString("base64url");
const sha256 = (b) => createHash("sha256").update(b).digest();
const log = (k, v) => console.log(`\n## ${k}\n`, typeof v === "string" ? v : JSON.stringify(v, null, 1));

function makeAuth(pg, { trustedOrigins = [], passkeyOptions = {} } = {}) {
  const sessions = [];
  const auth = betterAuth({
    baseURL: PUBLIC,
    secret: "x".repeat(16) + "proto-secret-not-real-0123456789",
    trustedOrigins,
    database: { dialect: new PGliteDialect({ pglite: pg }), type: "postgres", schemaName: "auth", transaction: true },
    emailAndPassword: { enabled: true, disableSignUp: true },
    logger: { level: "error", log: () => {} },
    databaseHooks: { session: { create: { after: async (s, ctx) => sessions.push(ctx?.path) } } },
    plugins: [admin(), passkey({ rpName: "AIOS", ...passkeyOptions })],
  });
  return { auth, sessions };
}

// A software authenticator: one P-256 credential, attestation "none".
function authenticator(rpId) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const credId = randomBytes(16);
  const cose = encodeCBOR(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
  let counter = 0;
  const clientData = (type, challenge, origin) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    register(challenge, origin) {
      const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
      const authData = Buffer.concat([sha256(rpId), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), len, credId, Buffer.from(cose)]);
      const attestationObject = encodeCBOR(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
      return { id: b64u(credId), rawId: b64u(credId), type: "public-key", clientExtensionResults: {}, authenticatorAttachment: "platform",
        response: { clientDataJSON: b64u(clientData("webauthn.create", challenge, origin)), attestationObject: b64u(attestationObject), transports: ["internal"] } };
    },
    assert(challenge, origin) {
      const cd = clientData("webauthn.get", challenge, origin);
      const count = Buffer.alloc(4); count.writeUInt32BE(++counter);
      const authData = Buffer.concat([sha256(rpId), Buffer.from([0x05]), count]);
      const signature = createSign("SHA256").update(Buffer.concat([authData, sha256(cd)])).sign(privateKey);
      return { id: b64u(credId), rawId: b64u(credId), type: "public-key", clientExtensionResults: {}, authenticatorAttachment: "platform",
        response: { clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(signature) } };
    },
  };
}

const jar = () => {
  const cookies = new Map();
  return {
    header: () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
    take: (r) => { for (const c of r.headers.getSetCookie()) { const [kv] = c.split(";"); const i = kv.indexOf("="); cookies.set(kv.slice(0, i), kv.slice(i + 1)); } },
    has: (part) => [...cookies].some(([k, v]) => k.includes(part) && v !== ""),
  };
};
const call = async (auth, j, method, path, body, origin = PUBLIC) => {
  const r = await auth.handler(new Request(`${PUBLIC}/api/auth${path}`, {
    method, headers: { cookie: j.header(), origin, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined,
  }));
  j.take(r);
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json };
};

const pg = new PGlite();
const { auth, sessions } = makeAuth(pg);
await (await getMigrations(auth.options)).runMigrations();
const u = await auth.api.createUser({ body: { email: "pat@example.org", password: "pat-password-12345", name: "Pat", role: "user" } });

// register while signed in
const j1 = jar();
await call(auth, j1, "POST", "/sign-in/email", { email: "pat@example.org", password: "pat-password-12345" });
const regOpts = await call(auth, j1, "GET", "/passkey/generate-register-options");
log("register options", { status: regOpts.status, rp: regOpts.json.rp, residentKey: regOpts.json.authenticatorSelection?.residentKey, userVerification: regOpts.json.authenticatorSelection?.userVerification, attestation: regOpts.json.attestation, challengeCookie: j1.has("passkey") });
const key = authenticator(RP_ID);
const reg = await call(auth, j1, "POST", "/passkey/verify-registration", { response: key.register(regOpts.json.challenge, PUBLIC), name: "software key" });
log("register", { status: reg.status, body: reg.status === 200 ? { deviceType: reg.json.deviceType, backedUp: reg.json.backedUp } : reg.json });
log("register options without a session", (await call(auth, jar(), "GET", "/passkey/generate-register-options")).status);

// sign in with no session
const signIn = async (a, origin, k = key) => {
  const j = jar();
  const o = await call(a, j, "GET", "/passkey/generate-authenticate-options");
  const v = await call(a, j, "POST", "/passkey/verify-authentication", { response: k.assert(o.json.challenge, origin) }, origin);
  return { status: v.status, code: v.json?.code, user: v.json?.user?.email, sessionCookie: j.has("session_token"), rpId: o.json.rpId };
};
sessions.length = 0;
log("sign in, origin = public URL", await signIn(auth, PUBLIC));
log("session.create hook saw path", sessions);
log("sign in, origin = app://aios (untrusted)", await signIn(auth, "app://aios"));
log("sign in, origin = https://evil.example.test", await signIn(auth, "https://evil.example.test"));

// same database, a server that trusts the desktop window's origin
const trusting = makeAuth(pg, { trustedOrigins: ["app://aios"] }).auth;
log("sign in, origin = app://aios, listed in trustedOrigins", await signIn(trusting, "app://aios"));

// banned (what removeMember does) and then sessions
const ctx = await auth.$context;
await ctx.internalAdapter.updateUser(u.user.id, { banned: true, banReason: "Removed from the organization", banExpires: null });
log("sign in after ban", await signIn(auth, PUBLIC));
await ctx.internalAdapter.updateUser(u.user.id, { banned: false });

// what is left when the user row goes
log("passkey rows", (await pg.query(`select name, "deviceType", "backedUp", counter, transports, aaguid from auth.passkey`)).rows);
log("passkey foreign key", (await pg.query(`select confdeltype from pg_constraint where conrelid = 'auth.passkey'::regclass and contype='f'`)).rows);
await pg.close();
