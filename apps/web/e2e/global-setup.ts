import { type ChildProcess, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createTestDatabase, type TestDatabase } from "@aios/core/testing";
import { enginePlan } from "./engine";
import { escrowSeed } from "./escrow-seed";
import { keycloakSaml } from "./keycloak/descriptor";
import { BOOTSTRAP_ADMIN, type SeedInfo, seed } from "./seed";

/** The main server's SCIM token when Keycloak runs. Test-only, 64 characters. */
export const SCIM_TOKEN = "e2e-scim-token-".padEnd(64, "0");

export const PORTS = {
  main: 8787,
  mailFails: 8788,
  bootstrap: 8789,
  control: 8790,
  escrow: 8791,
};

const MAIN_JS = fileURLToPath(
  new URL("../../server/dist/main.js", import.meta.url),
);

// Discovery runs only when someone signs in through one, so no provider needs to exist.
const PLACEHOLDER_PROVIDERS = ["one", "two"].map((n) => ({
  id: `idp-${n}`,
  label: `Identity provider ${n}`,
  issuer: `https://idp-${n}.example.com`,
  clientId: "aios",
  clientSecret: "test-only-client-secret",
  domains: [`${n}.example.com`],
  join: "invite",
}));

// Test-only values. The pepper is 32 zero bytes, the same as the kit's.
const BASE_ENV = {
  BETTER_AUTH_SECRETS: "1:test-only-secret-not-for-deployment-0123456789",
  PERSONAL_KEY_PEPPER: Buffer.alloc(32).toString("base64"),
  AUTH_OIDC_PROVIDERS: JSON.stringify(PLACEHOLDER_PROVIDERS),
  // connector.spec.ts connects this client. The host list admits no document
  // the tests could serve: the real fetch refuses a loopback one.
  AUTH_OAUTH_CLIENTS: JSON.stringify([
    {
      id: "e2e-app",
      name: "Test App",
      redirectUris: ["http://127.0.0.1/callback"],
    },
  ]),
  AUTH_OAUTH_CLIENT_HOSTS: "unreachable.invalid",
  // passkey.spec.ts, with Chromium's virtual authenticator.
  AUTH_PASSKEYS: "true",
};

/** Keycloak with `keycloak/aios-realm.json`. Untrusted, so its `email_verified` decides who may join. */
const keycloakProviders = (issuer: string) =>
  (
    [
      ["kc-auto", "Keycloak", "auto.example.com", "auto"],
      ["kc-invite", "Keycloak guests", "guest.example.com", "invite"],
    ] as const
  ).map(([id, label, domain, join]) => ({
    id,
    label,
    issuer,
    clientId: "aios",
    clientSecret: "test-only-client-secret",
    domains: [domain],
    join,
  }));

/** The main server's extra variables: Keycloak's OIDC and SAML providers, and SCIM paired with the SAML one, when `E2E_OIDC_ISSUER` names its realm. */
async function oidcEnv(): Promise<Record<string, string>> {
  const issuer = process.env.E2E_OIDC_ISSUER;
  if (!issuer) {
    if (process.env.CI) {
      throw new Error(
        "E2E_OIDC_ISSUER is unset: CI must run the single sign-on tests against Keycloak",
      );
    }
    return {};
  }
  const discovery = `${issuer}/.well-known/openid-configuration`;
  const answers = () =>
    fetch(discovery, { signal: AbortSignal.timeout(2000) }).then(
      (r) => r.ok,
      () => false,
    );
  const deadline = Date.now() + 30_000;
  while (!(await answers())) {
    if (Date.now() > deadline) {
      throw new Error(
        `E2E_OIDC_ISSUER is set but ${discovery} does not answer. Start Keycloak with apps/web/e2e/keycloak/up.sh, or unset E2E_OIDC_ISSUER.`,
      );
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return {
    AUTH_OIDC_PROVIDERS: JSON.stringify([
      ...PLACEHOLDER_PROVIDERS,
      ...keycloakProviders(issuer),
    ]),
    AUTH_SAML_PROVIDERS: JSON.stringify([
      {
        id: "kc-saml",
        label: "Keycloak SAML",
        domains: ["saml.example.com"],
        join: "auto",
        trusted: true,
        ...(await keycloakSaml(issuer)),
      },
    ]),
    // From here kc-saml refuses anyone the directory has not sent.
    AUTH_SCIM_PROVIDER: "kc-saml",
    AUTH_SCIM_TOKENS: SCIM_TOKEN,
  };
}

type Server = { stop(): Promise<void> };

/** The variables that pick a server's database: PGLITE_DIR, or PostgreSQL's three URLs. */
type DbEnv = Record<string, string>;

async function waitReady(
  url: string,
  child: ChildProcess,
  log: string,
): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited with ${child.exitCode}; see ${log}`);
    }
    try {
      if ((await fetch(`${url}/readyz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server at ${url} not ready in 60 s; see ${log}`);
}

/** The built server on `port`, with only these variables: a DATABASE_URL in the caller's environment would switch it to PostgreSQL. */
async function start(
  name: string,
  port: number,
  dir: string,
  db: DbEnv,
  extra: Record<string, string> = {},
): Promise<Server> {
  const url = `http://localhost:${port}`;
  const log = join(dir, `${name}.log`);
  const out = createWriteStream(log, { flags: "a" });
  const child = spawn(process.execPath, [MAIN_JS], {
    env: {
      PATH: process.env.PATH,
      ...BASE_ENV,
      PORT: String(port),
      PUBLIC_URL: url,
      ...db,
      ...extra,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.pipe(out);
  child.stderr?.pipe(out);
  await waitReady(url, child, log);
  return {
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once("exit", () => resolve());
        child.kill("SIGTERM");
      }),
  };
}

/** The escrow server's seed: its own folder, so its seed.json does not replace the main server's. */
const ESCROW_DIR = "escrow";

/** One database per server, seeded but for bootstrap's, on PGlite or, with `E2E_PG_URL`, on PostgreSQL. */
async function databases(dir: string): Promise<{
  dbs: Record<"main" | "mailFails" | "bootstrap" | "escrow", DbEnv>;
  escrow: SeedInfo;
  drop(): Promise<void>;
}> {
  const plan = enginePlan(process.env);
  await mkdir(join(dir, ESCROW_DIR));
  if (plan.engine === "pglite") {
    await seed(dir);
    const escrow = await seed(join(dir, ESCROW_DIR), undefined, escrowSeed);
    // PGlite opens a directory from one process only, so the second server gets a copy.
    await cp(join(dir, "db"), join(dir, "db-mail-fails"), { recursive: true });
    return {
      dbs: {
        main: { PGLITE_DIR: join(dir, "db") },
        mailFails: { PGLITE_DIR: join(dir, "db-mail-fails") },
        bootstrap: { PGLITE_DIR: join(dir, "db-bootstrap") },
        escrow: { PGLITE_DIR: join(dir, ESCROW_DIR, "db") },
      },
      escrow,
      drop: async () => {},
    };
  }
  const made: TestDatabase[] = [];
  const drop = async () => {
    await Promise.all(made.map((t) => t.drop()));
  };
  try {
    const one = async () => {
      const t = await createTestDatabase(plan.superUrl);
      made.push(t);
      return t.config;
    };
    const main = await one();
    const mailFails = await one();
    const bootstrap = await one();
    const escrowDb = await one();
    await seed(dir, main);
    const escrow = await seed(join(dir, ESCROW_DIR), escrowDb, escrowSeed);
    // Its own folder, so its seed.json does not replace the main server's.
    await mkdir(join(dir, "mail-fails"));
    await seed(join(dir, "mail-fails"), mailFails);
    const env = (c: typeof main): DbEnv => ({
      DATABASE_URL: c.databaseUrl ?? "",
      AUTH_DATABASE_URL: c.authDatabaseUrl ?? "",
      MIGRATE_DATABASE_URL: c.migrateDatabaseUrl ?? "",
    });
    return {
      dbs: {
        main: env(main),
        mailFails: env(mailFails),
        bootstrap: env(bootstrap),
        escrow: env(escrowDb),
      },
      escrow,
      drop,
    };
  } catch (e) {
    await drop();
    throw e;
  }
}

export default async function globalSetup() {
  const mainEnv = await oidcEnv();
  const dir = await mkdtemp(join(tmpdir(), "aios-e2e-"));
  const { dbs, escrow, drop } = await databases(dir);

  // Every server that started, main first, so a failed start can stop the rest.
  const up: Server[] = [];
  const run = async (...args: Parameters<typeof start>) => {
    const s = await start(...args);
    up.push(s);
    return s;
  };
  let main: Server;
  try {
    main = await run("main", PORTS.main, dir, dbs.main, mainEnv);
    const settled = await Promise.allSettled([
      run("mail-fails", PORTS.mailFails, dir, dbs.mailFails, {
        SMTP_URL: "smtp://127.0.0.1:1",
        SMTP_FROM: "aios@example.com",
      }),
      run("bootstrap", PORTS.bootstrap, dir, dbs.bootstrap, {
        BOOTSTRAP_ADMIN_EMAIL: BOOTSTRAP_ADMIN.email,
        BOOTSTRAP_ADMIN_PASSWORD: BOOTSTRAP_ADMIN.password,
      }),
      // The seed made the custodians' keys: start-up puts the named ones into use.
      run("escrow", PORTS.escrow, dir, dbs.escrow, {
        RECOVERY_MODE: "escrow",
        RECOVERY_THRESHOLD: "2",
        RECOVERY_CUSTODIANS: (escrow.escrow?.named ?? []).join(","),
      }),
    ]);
    for (const r of settled) if (r.status === "rejected") throw r.reason;
  } catch (e) {
    // Playwright runs no teardown when the set-up throws, and a server left running holds its port.
    await Promise.all(up.map((s) => s.stop()));
    await drop();
    throw e;
  }
  const others = up.slice(1);

  // restartServer() in a worker posts here: the servers belong to this process.
  const control = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/restart") {
      res.writeHead(404).end();
      return;
    }
    void main
      .stop()
      .then(() => start("main", PORTS.main, dir, dbs.main, mainEnv))
      .then(
        (s) => {
          main = s;
          res.writeHead(204).end();
        },
        (e: unknown) => {
          res.writeHead(500).end(String(e));
        },
      );
  });
  await new Promise<void>((r) => control.listen(PORTS.control, "127.0.0.1", r));

  process.env.E2E_SEED = join(dir, "seed.json");
  process.env.E2E_ESCROW_SEED = join(dir, ESCROW_DIR, "seed.json");
  process.env.E2E_CONTROL = `http://127.0.0.1:${PORTS.control}`;

  return async () => {
    control.close();
    await Promise.all([main.stop(), ...others.map((s) => s.stop())]);
    await drop();
    await rm(dir, { recursive: true, force: true });
  };
}
