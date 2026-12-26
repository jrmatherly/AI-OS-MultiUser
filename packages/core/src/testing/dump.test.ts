import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Config } from "../config/config.js";
import { type Db, openDatabase } from "../db/connect.js";
import { migrate } from "../db/migrate.js";
import { asBareApp, sql } from "../db/tx.js";
import { dumpSql } from "./dump.js";
import { stubAuthTables } from "./engines.js";

const failNext = vi.hoisted(() => ({ on: false }));
vi.mock("@electric-sql/pglite-tools", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@electric-sql/pglite-tools")>();
  return {
    ...real,
    pgDump: async (o: Parameters<typeof real.pgDump>[0]) => {
      // Run as the session role, pg_dump fails the way it does without the reset.
      if (failNext.on) await o.pg.exec("set role aios_embedded");
      return real.pgDump(o);
    },
  };
});

describe("dumpSql", () => {
  let db: Db;
  const currentUser = async () =>
    (await asBareApp(db, sql<{ u: string }>`select current_user as u`)).rows[0]
      ?.u;

  beforeAll(async () => {
    const config: Config = {
      publicUrl: "http://localhost:8787",
      engine: "pglite",
      pgliteDir: `memory://${randomUUID()}`,
      authSecrets: "1:test-only-secret-not-for-deployment-0123456789",
      passwordLogin: true,
      oidcProviders: [],
      samlProviders: [],
      personalKeyPepper: Buffer.alloc(32),
      personalIdleSeconds: 900,
      clientIpHeader: "x-real-ip",
      clientIpTrustedProxies: [],
      oauthClientHosts: [],
      oauthClients: [],
      desktopSignIn: true,
      passkeys: false,
      vault: true,
      recovery: { mode: "codes", modeSet: false, threshold: 2, custodians: [] },
    };
    // Opened first, so migrate shares this instance.
    db = await openDatabase(config);
    await migrate(config, { authMigrations: stubAuthTables });
    await asBareApp(
      db,
      sql`insert into auth."user" (id, email) values ('u1', 'dumped@example.com')`,
    );
  });
  afterAll(() => db?.close());

  it("returns the rows of every schema, Better Auth's and the migrations table included", async () => {
    const dump = await dumpSql(db);
    expect(dump).toContain("dumped@example.com");
    expect(dump).toContain("0008_revision_client");
  });

  it("leaves the session as aios_embedded", async () => {
    await dumpSql(db);
    expect(await currentUser()).toBe("aios_embedded");
  });

  it("leaves no transaction open, so the next statement can write", async () => {
    await dumpSql(db);
    await asBareApp(
      db,
      sql`insert into auth."user" (id, email) values ('u2', 'after@example.com')`,
    );
    expect(await dumpSql(db)).toContain("after@example.com");
  });

  it("leaves the session as aios_embedded when the dump throws", async () => {
    failNext.on = true;
    try {
      await expect(dumpSql(db)).rejects.toThrow();
    } finally {
      failNext.on = false;
    }
    expect(await currentUser()).toBe("aios_embedded");
  });
});
