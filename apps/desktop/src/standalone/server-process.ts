import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { createAdaptorServer } from "@hono/node-server";
import type {} from "electron";
import { Hono } from "hono";

type Start = { socket: string; token: string; dataDir: string };

process.parentPort.once("message", async ({ data }: { data: Start }) => {
  const db = await PGlite.create(join(data.dataDir, "db"));
  await db.exec(
    "create table if not exists launches (id serial primary key, at timestamptz not null default now()); insert into launches default values;",
  );

  const app = new Hono();
  app.use(async (c, next) => {
    if (c.req.header("x-launch-token") !== data.token)
      return c.text("no token", 401);
    await next();
  });
  app.get("/", (c) =>
    c.html("<!doctype html><title>AIOS</title><p>AIOS standalone</p>"),
  );
  app.get("/api/rows", async (c) => {
    const { rows } = await db.query<{ count: number }>(
      "select count(*)::int as count from launches",
    );
    return c.json({ count: rows[0]?.count ?? 0 });
  });

  createAdaptorServer({ fetch: app.fetch }).listen(data.socket, () => {
    console.log(`listening on ${data.socket}`);
    process.parentPort.postMessage("ready");
  });
});
