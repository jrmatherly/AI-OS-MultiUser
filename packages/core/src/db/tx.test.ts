import { expect, it } from "vitest";
import {
  asOwner,
  asRawApp,
  forEachEngine,
  stubAuthTables,
} from "../testing/index.js";
import { migrate } from "./migrate.js";
import { sql, withSystem, withUser } from "./tx.js";

forEachEngine(
  "transactions",
  (ctx) => {
    const userId = sql<{
      id: string | null;
    }>`select app.current_user_id() as id`;

    it("withUser sets the user id inside", async () => {
      const r = await withUser(ctx.db, "u1", (trx) => userId.execute(trx));
      expect(r.rows[0]?.id).toBe("u1");
    });

    it("the setting is cleared after commit", async () => {
      await withUser(ctx.db, "u1", (trx) => userId.execute(trx));
      // Read raw first: withSystem writes the setting itself, which would hide a leak.
      const raw = await asRawApp(ctx.db, userId);
      expect(raw.rows[0]?.id).toBeNull();
      const r = await withSystem(ctx.db, (trx) => userId.execute(trx));
      expect(r.rows[0]?.id).toBeNull();
    });

    it("aios_app cannot create a temporary table", async () => {
      await expect(
        withUser(ctx.db, "u1", (trx) =>
          sql`create temp table t(x int)`.execute(trx),
        ),
      ).rejects.toThrow(/permission denied/);
    });

    it("the three roles have no memberships but PGlite's session role", async () => {
      const r = await asOwner(
        ctx.db,
        sql<{ role: string; member: string }>`
          select r.rolname as role, m.rolname as member from pg_auth_members a
          join pg_roles r on r.oid = a.roleid
          join pg_roles m on m.oid = a.member
          where r.rolname in ('aios_owner', 'aios_auth', 'aios_app')
             or m.rolname in ('aios_owner', 'aios_auth', 'aios_app')
          order by 1, 2`,
      );
      expect(r.rows).toEqual(
        ctx.db.engine === "pglite"
          ? [
              { role: "aios_app", member: "aios_embedded" },
              { role: "aios_auth", member: "aios_embedded" },
            ]
          : [],
      );
    });

    it("the transaction runs as aios_app", async () => {
      const r = await withUser(ctx.db, "u1", (trx) =>
        sql<{ role: string }>`select current_user as role`.execute(trx),
      );
      expect(r.rows[0]?.role).toBe("aios_app");
    });

    it("withUser rejects an empty user id", async () => {
      await expect(
        withUser(ctx.db, "", (trx) => userId.execute(trx)),
      ).rejects.toThrow();
    });

    it("migrate is idempotent", async () => {
      const opts = { authMigrations: stubAuthTables };
      await expect(migrate(ctx.config, opts)).resolves.toBeUndefined();
      await expect(migrate(ctx.config, opts)).resolves.toBeUndefined();
    });

    it("aios_app owns nothing", async () => {
      const r = await asOwner(
        ctx.db,
        sql<{
          count: number | string;
        }>`select count(*) from pg_class c join pg_roles r on r.oid = c.relowner where r.rolname = 'aios_app'`,
      );
      expect(Number(r.rows[0]?.count)).toBe(0);
    });

    it("aios_auth owns the auth tables", async () => {
      const r = await asOwner(
        ctx.db,
        sql<{ owner: string }>`
          select r.rolname as owner from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          join pg_roles r on r.oid = c.relowner
          where n.nspname = 'auth' and c.relkind = 'r'`,
      );
      expect(new Set(r.rows.map((row) => row.owner))).toEqual(
        new Set(["aios_auth"]),
      );
    });
  },
  { authMigrations: stubAuthTables },
);
