import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../config/config.js";
import { forEachEngine, stubAuthTables } from "../testing/index.js";
import {
  type Db,
  dumpDatabase,
  openDatabase,
  restoreDatabase,
} from "./connect.js";
import { migrate } from "./migrate.js";
import { asBareApp, asOwner, asRawApp, sql } from "./tx.js";

const config = (dir: string): Config => ({
  publicUrl: "http://localhost:8787",
  engine: "pglite",
  pgliteDir: dir,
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
  connectTimeoutMs: 10_000,
});

/** The migrations applied and the org notes' paths. */
const rows = async (db: Db) => ({
  migrations: (
    await asRawApp(
      db,
      sql<{
        name: string;
      }>`select name from public.aios_migrations order by name`,
    )
  ).rows.map((r) => r.name),
  paths: (
    await asOwner(
      db,
      sql<{ path: string }>`select path from app.notes order by path`,
    )
  ).rows.map((r) => r.path),
});

describe("dumpDatabase and restoreDatabase on PGlite", () => {
  let root: string;
  let db: Db;
  let archive: Uint8Array;
  let before: Awaited<ReturnType<typeof rows>>;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "aios-dump-"));
    const c = config(join(root, "src"));
    db = await openDatabase(c);
    await migrate(c, { authMigrations: stubAuthTables });
    await asOwner(
      db,
      sql`insert into app.notes (scope, path, title, head_revision) values ('org', 'a.md', 'A', 1), ('org', 'b.md', 'B', 1)`,
    );
    before = await rows(db);
    archive = await dumpDatabase(db);
  });

  afterAll(async () => {
    await db?.close();
    await rm(root, { recursive: true, force: true });
  });

  it("a dump restores into an empty folder with the same rows", async () => {
    const dir = join(root, "empty");
    await mkdir(dir);
    await restoreDatabase(dir, archive);
    const restored = await openDatabase(config(dir));
    try {
      expect(before.paths).toEqual(["a.md", "b.md"]);
      expect(before.migrations.length).toBeGreaterThan(0);
      expect(await rows(restored)).toEqual(before);
    } finally {
      await restored.close();
    }
  });

  it("restoreDatabase refuses a folder that is not empty", async () => {
    const dir = join(root, "taken");
    await mkdir(dir);
    await writeFile(join(dir, "keep.txt"), "mine");
    await expect(restoreDatabase(dir, archive)).rejects.toThrow(/empty/);
    expect(await readdir(dir)).toEqual(["keep.txt"]);
  });

  it("the restored folder opens restricted", async () => {
    const dir = join(root, "restricted");
    await restoreDatabase(dir, archive);
    const restored = await openDatabase(config(dir));
    try {
      const r = await asBareApp(
        restored,
        sql<{ u: string }>`select current_user as u`,
      );
      expect(r.rows).toEqual([{ u: "aios_embedded" }]);
    } finally {
      await restored.close();
    }
  });
});

forEachEngine(
  "dumpDatabase",
  (ctx) => {
    it("dumpDatabase on PostgreSQL throws", async ({ skip }) => {
      if (ctx.db.engine !== "postgres") skip();
      await expect(dumpDatabase(ctx.db)).rejects.toThrow(
        "dumpDatabase is for PGlite",
      );
    });
  },
  { authMigrations: stubAuthTables },
);
