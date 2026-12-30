import { randomUUID } from "node:crypto";
import {
  type AssistantConfig,
  costOf,
  listPrices,
  MAX_MICROS,
  monthOf,
  PRICES_CHECKED,
  recordUsage,
  SHIPPED_PRICES,
  setPrice,
  withUser,
} from "@aios/core";
import { asOwner, sql as ownerSql } from "@aios/core/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { createPool } from "../../assistant/pool.js";
import type { SandboxRuntime } from "../../assistant/sandbox.js";
import { localSandbox, sseEvents, testMeter } from "../../testing/assistant.js";
import {
  forEachServerEngine,
  newMember,
  storedAuditRows,
  type TestUser,
} from "../../testing/kit.js";
import { type FakeTurn, startFakeModel } from "../../testing/model.js";

// The first test runs turns through the real `claude` binary.
vi.setConfig({ testTimeout: 120_000 });

const cfg: AssistantConfig = {
  sandbox: {
    kind: "openshell",
    gatewayUrl: "http://127.0.0.1:1",
    image: "sandbox:1",
  },
  model: "claude-test",
  idleSeconds: 600,
  maxSandboxes: 4,
  turnSeconds: 60,
  personalNotes: false,
  approvalSeconds: 300,
  meterUrl: "http://127.0.0.1:1",
  meterHost: "127.0.0.1",
  meterPort: 0,
};

const noRuntime: SandboxRuntime = {
  start: () => {
    throw new Error("the test that runs turns builds its own pool");
  },
};

const rates = {
  input: 7_000_000,
  output: 3_000_000,
  cacheRead: 1,
  cacheWrite5m: 2,
  cacheWrite1h: 3,
};

/** Each route, with a limit for `userId`. Give `"m"` an own price first, so a DELETE that got through would remove it. */
const routes = (userId: string) =>
  [
    ["GET", "/api/admin/usage", undefined],
    ["PUT", "/api/admin/usage/default-limit", { limit: 1 }],
    ["PUT", `/api/admin/usage/limits/${userId}`, { limit: 1 }],
    ["GET", "/api/admin/prices", undefined],
    ["PUT", "/api/admin/prices", { model: "m", ...rates }],
    ["DELETE", "/api/admin/prices", { model: "m" }],
  ] as const;

type Usage = {
  month: string;
  defaultLimit: number | null;
  people: {
    userId: string;
    spent: number;
    answers: number;
    estimated: number;
    tokens: Record<string, number>;
  }[];
  limits: { userId: string; limit: number }[];
  unpriced: string[];
};

type User = Pick<TestUser, "headers"> | null;

forEachServerEngine(
  "usage routes",
  (get) => {
    const req = (user: User, method: string, path: string, body?: unknown) =>
      get().request(user, method, path, body);
    const admin = () => get().users.admin;
    const usage = async (month?: string) => {
      const res = await req(
        admin(),
        "GET",
        `/api/admin/usage${month === undefined ? "" : `?month=${month}`}`,
      );
      expect(res.status).toBe(200);
      return (await res.json()) as Usage;
    };
    const personOf = (u: Usage, id: string) =>
      u.people.find((p) => p.userId === id);
    const setLimit = (user: User, userId: string, limit: unknown) =>
      req(user, "PUT", `/api/admin/usage/limits/${userId}`, { limit });
    const setDefault = (limit: unknown) =>
      req(admin(), "PUT", "/api/admin/usage/default-limit", { limit });
    const putPrice = (model: string, more: Partial<typeof rates> = {}) =>
      req(admin(), "PUT", "/api/admin/prices", { model, ...rates, ...more });
    const deletePrice = (model: string) =>
      req(admin(), "DELETE", "/api/admin/prices", { model });
    const rowsOf = async (userId: string) =>
      (
        await asOwner(
          get().deps.db,
          ownerSql<{ run: string; cost: string }>`
            select run_id::text as run, cost_micros::text as cost
            from app.assistant_usage where user_id = ${userId}
            order by at, cost_micros`,
        )
      ).rows.map((r) => ({ run: r.run, cost: Number(r.cost) }));
    const tokens = (input: number, output: number) => ({
      input,
      output,
      cacheRead: 0,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
    });
    /** One answer charged for `user` at `at`, on model `fake`. */
    const spend = (user: TestUser, at = get().clock.now()) =>
      withUser(get().deps.db, user.id, (trx) =>
        recordUsage(
          trx,
          {
            userId: user.id,
            runId: randomUUID(),
            served: {
              model: "fake",
              tokens: tokens(1_000, 10),
              fast: false,
              usInference: false,
              webSearches: 0,
            },
            estimated: false,
          },
          at,
        ),
      );

    it("the usage page's numbers are the sum of the recorded rows", async () => {
      const kit = get();
      const { alice, bob } = kit.users;
      const turns: FakeTurn[] = [
        { text: "a1", usage: { input: 100, output: 10 } },
        { text: "a2", usage: { input: 200, output: 20 } },
        { text: "b1", usage: { input: 300, output: 30 } },
      ];
      const model = await startFakeModel(turns);
      const meter = await testMeter(kit.deps, model);
      const pool = createPool(
        kit.deps,
        { ...cfg, meterUrl: meter.url },
        localSandbox(model),
        meter,
      );
      const kitPool = kit.deps.assistant;
      kit.deps.assistant = pool;
      onTestFinished(async () => {
        kit.deps.assistant = kitPool;
        await pool.stopAll();
        await meter.close();
        await model.close();
      });
      for (const user of [alice, alice, bob]) {
        const res = await req(user, "POST", "/api/assistant/turns", {
          prompt: "a",
        });
        expect(res.status).toBe(200);
        const { chat } = (await res.json()) as { chat: string };
        const events = await sseEvents(
          await req(user, "GET", `/api/assistant/chats/${chat}/events?after=0`),
        );
        expect(events.at(-1)?.event).toBe("done");
      }
      const runs = async (id: string) =>
        new Set((await rowsOf(id)).map((r) => r.run)).size;
      await vi.waitFor(async () => {
        expect(await runs(alice.id)).toBe(2);
        expect(await runs(bob.id)).toBe(1);
      });
      const u = await usage();
      for (const [user, answers, input, output] of [
        [alice, 2, 300, 30],
        [bob, 1, 300, 30],
      ] as const) {
        const rows = await rowsOf(user.id);
        expect(personOf(u, user.id)).toEqual({
          userId: user.id,
          spent: rows.reduce((n, r) => n + r.cost, 0),
          answers,
          estimated: 0,
          tokens: tokens(input, output),
        });
      }
      expect(u.month).toBe(monthOf(kit.clock.now()).month);
    });

    it("a member and an editor get 404 and a signed-out request 401", async () => {
      const editor = await newMember(get(), "editor");
      expect((await putPrice("m")).status).toBe(204);
      onTestFinished(async () => {
        await deletePrice("m");
      });
      for (const [method, path, body] of routes(get().users.bob.id)) {
        for (const user of [get().users.alice, editor]) {
          expect([path, (await req(user, method, path, body)).status]).toEqual([
            path,
            404,
          ]);
        }
        expect([path, (await req(null, method, path, body)).status]).toEqual([
          path,
          401,
        ]);
      }
      const listed = (
        (await (await req(admin(), "GET", "/api/admin/prices")).json()) as {
          prices: { model: string; shipped: boolean }[];
        }
      ).prices.find((p) => p.model === "m");
      expect(listed?.shipped).toBe(false);
    });

    it("every answer carries no-store", async () => {
      for (const path of ["/api/admin/usage", "/api/admin/prices"]) {
        const res = await req(admin(), "GET", path);
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
      const res = await setDefault(null);
      expect(res.status).toBe(204);
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("setting, changing and removing a limit each write one audit row with before and after, and need a fresh session", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const rows = async () =>
        (await storedAuditRows(kit, "budget.limit")).filter(
          (r) => r.subjectId === m.id,
        );
      for (const limit of [5_000_000, 7_000_000, null]) {
        expect((await setLimit(admin(), m.id, limit)).status).toBe(204);
        expect(
          (await usage()).limits.find((l) => l.userId === m.id)?.limit ?? null,
        ).toBe(limit);
      }
      const row = (before: number | null, after: number | null) => ({
        actorId: kit.users.admin.id,
        subjectId: m.id,
        data: { before, after },
      });
      expect(await rows()).toEqual([
        row(null, 5_000_000),
        row(5_000_000, 7_000_000),
        row(7_000_000, null),
      ]);

      const stale = await newMember(kit, "admin");
      await kit.auth.api.revokeUserSessions({
        body: { userId: stale.id },
        headers: kit.users.admin.headers,
      });
      expect((await setLimit(stale, m.id, 1)).status).toBe(401);
      expect(await rows()).toHaveLength(3);
    });

    it("the default limit is set and removed the same way", async () => {
      const kit = get();
      const before = (await storedAuditRows(kit, "budget.default")).length;
      expect((await setDefault(3_000_000)).status).toBe(204);
      let u = await usage();
      expect(u.defaultLimit).toBe(3_000_000);
      expect(u.limits.map((l) => l.userId)).not.toContain("");
      expect((await setDefault(null)).status).toBe(204);
      u = await usage();
      expect(u.defaultLimit).toBeNull();
      expect(
        (await storedAuditRows(kit, "budget.default")).slice(before),
      ).toEqual([
        {
          actorId: kit.users.admin.id,
          subjectId: null,
          data: { before: null, after: 3_000_000 },
        },
        {
          actorId: kit.users.admin.id,
          subjectId: null,
          data: { before: 3_000_000, after: null },
        },
      ]);
    });

    it("a limit for someone who is not a user is 404, and an amount that is not a whole number of micro-dollars from 0 to the maximum is 400", async () => {
      const kit = get();
      const before = (await storedAuditRows(kit, "budget.limit")).length;
      expect((await setLimit(admin(), randomUUID(), 1)).status).toBe(404);
      const { carol } = kit.users;
      for (const bad of [-1, 1.5, MAX_MICROS + 1, "5", undefined]) {
        const person = await setLimit(admin(), carol.id, bad);
        const fallback = await setDefault(bad);
        for (const res of [person, fallback]) {
          expect([bad, res.status]).toEqual([bad, 400]);
          expect(
            ((await res.json()) as { error: { code: string } }).error.code,
          ).toBe("INVALID_INPUT");
        }
      }
      for (const edge of [0, MAX_MICROS]) {
        expect((await setLimit(admin(), carol.id, edge)).status).toBe(204);
      }
      expect((await setLimit(admin(), carol.id, null)).status).toBe(204);
      expect(await storedAuditRows(kit, "budget.limit")).toHaveLength(
        before + 3,
      );
    });

    it("a price is listed with where it came from, and a bad one is 400", async () => {
      const res = await req(admin(), "GET", "/api/admin/prices");
      const body = (await res.json()) as {
        checked: string;
        prices: { model: string; shipped: boolean }[];
      };
      expect(body.checked).toBe(PRICES_CHECKED);
      expect(body.prices.map((p) => p.model)).toEqual(
        expect.arrayContaining(SHIPPED_PRICES.map((p) => p.model)),
      );
      expect(body.prices.at(-1)?.model).toBe("");
      expect(body.prices.every((p) => p.shipped)).toBe(true);
      for (const bad of [{ input: -1 }, { output: 0.5 }]) {
        expect((await putPrice("bad", bad)).status).toBe(400);
      }
      expect(
        (
          await req(admin(), "PUT", "/api/admin/prices", {
            model: "bad",
            ...rates,
            long: { above: 1, rates },
          })
        ).status,
      ).toBe(400);
    });

    it("a price set here prices the next answer, and not a row already recorded", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      await spend(m);
      const [old] = await rowsOf(m.id);
      expect((await putPrice("fake")).status).toBe(204);
      onTestFinished(async () => {
        await deletePrice("fake");
      });
      await spend(m);
      const rows = await rowsOf(m.id);
      expect(rows.find((r) => r.run === old?.run)?.cost).toBe(old?.cost);
      const fresh = rows.find((r) => r.run !== old?.run);
      const served = {
        model: "fake",
        tokens: tokens(1_000, 10),
        fast: false,
        usInference: false,
        webSearches: 0,
      };
      expect(fresh?.cost).toBe(costOf(served, { model: "fake", ...rates }));
      expect(fresh?.cost).not.toBe(old?.cost);
      const listed = (
        (await (await req(admin(), "GET", "/api/admin/prices")).json()) as {
          prices: { model: string; shipped: boolean }[];
        }
      ).prices.find((p) => p.model === "fake");
      expect(listed).toEqual({ model: "fake", ...rates, shipped: false });
      expect(
        (await storedAuditRows(kit, "budget.price")).filter(
          (r) => r.data.model === "fake",
        )[0],
      ).toEqual({
        actorId: kit.users.admin.id,
        subjectId: null,
        data: { model: "fake", ...rates },
      });
    });

    it("removing a price brings the shipped one back, and removing one that was never set is 404", async () => {
      const kit = get();
      const shipped = SHIPPED_PRICES.find(
        (p) => p.model === "claude-haiku-4-5",
      );
      expect((await putPrice("claude-haiku-4-5")).status).toBe(204);
      expect((await deletePrice("claude-haiku-4-5")).status).toBe(204);
      const listed = (
        (await (await req(admin(), "GET", "/api/admin/prices")).json()) as {
          prices: { model: string }[];
        }
      ).prices.find((p) => p.model === "claude-haiku-4-5");
      expect(listed).toEqual({ ...shipped, shipped: true });
      expect(
        (await storedAuditRows(kit, "budget.price")).filter(
          (r) => r.data.model === "claude-haiku-4-5",
        ),
      ).toEqual([
        expect.objectContaining({
          data: { model: "claude-haiku-4-5", ...rates },
        }),
        {
          actorId: kit.users.admin.id,
          subjectId: null,
          data: { model: "claude-haiku-4-5", removed: true },
        },
      ]);
      expect((await deletePrice("never-set")).status).toBe(404);
      expect((await deletePrice("claude-haiku-4-5")).status).toBe(404);
    });

    it("a past month is read by name, and a bad month is 400", async () => {
      const m = await newMember(get(), "member");
      await spend(m, Date.UTC(2025, 2, 31, 23, 59, 59));
      const past = await usage("2025-03");
      expect(past.month).toBe("2025-03");
      expect(personOf(past, m.id)?.answers).toBe(1);
      expect(personOf(await usage("2025-04"), m.id)).toBeUndefined();
      expect(personOf(await usage(), m.id)).toBeUndefined();
      for (const bad of ["2025-13", "2025-3", "25-03", "x", ""]) {
        const res = await req(admin(), "GET", `/api/admin/usage?month=${bad}`);
        expect([bad, res.status]).toEqual([bad, 400]);
      }
    });

    it("a removed member's usage is still listed", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      await spend(m);
      expect(
        (await req(admin(), "DELETE", `/api/admin/members/${m.id}`)).status,
      ).toBe(204);
      expect(personOf(await usage(), m.id)?.answers).toBe(1);
    });

    it("a model with no price of its own is named", async () => {
      await spend(await newMember(get(), "member"));
      expect((await usage()).unpriced).toContain("fake");
      expect((await putPrice("fake")).status).toBe(204);
      onTestFinished(async () => {
        await deletePrice("fake");
      });
      expect((await usage()).unpriced).not.toContain("fake");
    });

    it("no amount and no model name is in the server log but the audit lines", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const amount = 4_321_987;
      const model = "logcanary-model";
      expect((await setLimit(admin(), m.id, amount)).status).toBe(204);
      expect((await setDefault(amount)).status).toBe(204);
      expect((await setDefault(null)).status).toBe(204);
      expect((await putPrice(model, { input: amount })).status).toBe(204);
      await usage();
      await req(admin(), "GET", "/api/admin/prices");
      expect((await deletePrice(model)).status).toBe(204);
      expect((await setLimit(admin(), m.id, 1.5)).status).toBe(400);
      const audit = kit.log.lines.filter((l) => l.startsWith("{"));
      const rest = kit.log.lines.filter((l) => !l.startsWith("{"));
      expect(audit.join("\n")).toContain(String(amount));
      expect(audit.join("\n")).toContain(model);
      for (const line of rest) {
        expect(line).not.toContain(String(amount));
        expect(line).not.toContain(model);
      }
    });
  },
  { config: { assistant: cfg }, assistantRuntime: noRuntime },
);

forEachServerEngine("usage routes with the assistant off", (get) => {
  it("with the assistant off an administrator gets 404", async () => {
    const kit = get();
    const actor = {
      userId: kit.users.admin.id,
      sessionId: "test",
      orgRole: "admin" as const,
      teamIds: [],
    };
    const own = () =>
      withUser(kit.deps.db, actor.userId, async (trx) =>
        (await listPrices(trx)).find((p) => p.model === "m"),
      );
    await withUser(kit.deps.db, actor.userId, (trx) =>
      setPrice(trx, actor, { model: "m", ...rates }),
    );
    for (const [method, path, body] of routes(kit.users.bob.id)) {
      for (const user of [kit.users.admin, kit.users.owner]) {
        expect([
          path,
          (await kit.request(user, method, path, body)).status,
        ]).toEqual([path, 404]);
      }
    }
    expect((await own())?.shipped).toBe(false);
  });
});
