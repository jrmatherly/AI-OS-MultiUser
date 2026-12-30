import { createHash, randomUUID } from "node:crypto";
import { expect, it, test } from "vitest";
import type { AssistantConfig } from "../config/assistant.js";
import { type Tx, withUser } from "../db/tx.js";
import { purgePersonalSpace } from "../keys/user-keys.js";
import {
  asOwner,
  forEachEngine,
  sql,
  stubAuthTables,
} from "../testing/index.js";
import { NOTICE_TEMPLATE, noticeFacts, recordTold, wasTold } from "./notice.js";

// adm is an admin, so may purge; the people told are not members.
const seedAuth = async () => [
  ...(await stubAuthTables()),
  `insert into auth."user" (id, email) values ('adm', 'adm@example.com')`,
  `insert into auth.member (id, "organizationId", "userId", role) values
     ('m-adm', 'o1', 'adm', 'admin')`,
];

const facts = (version: string) => ({
  version,
  host: "api.anthropic.com",
  operator: "Anthropic, under our agreement",
});

forEachEngine(
  "assistant notice",
  (ctx) => {
    const as = <T>(userId: string, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, userId, fn);
    const rowsOf = (userId: string) =>
      asOwner(
        ctx.db,
        sql<{ version: string; host: string; operator: string }>`
          select version, host, operator from app.assistant_notices
          where user_id = ${userId}`,
      ).then((r) => r.rows);

    it("a person is told for one version only", async () => {
      const u = `u-${randomUUID()}`;
      expect(await as(u, (trx) => wasTold(trx, u, "v1"))).toBe(false);
      await as(u, (trx) =>
        recordTold(trx, u, {
          version: "v1",
          host: "llm.example.com",
          operator: "Example Operator",
        }),
      );
      expect(await as(u, (trx) => wasTold(trx, u, "v1"))).toBe(true);
      expect(await as(u, (trx) => wasTold(trx, u, "v2"))).toBe(false);
      expect(await rowsOf(u)).toEqual([
        {
          version: "v1",
          host: "llm.example.com",
          operator: "Example Operator",
        },
      ]);
    });

    it("telling again replaces the version", async () => {
      const u = `u-${randomUUID()}`;
      await as(u, (trx) => recordTold(trx, u, facts("v1")));
      await as(u, (trx) => recordTold(trx, u, facts("v2")));
      expect(await as(u, (trx) => wasTold(trx, u, "v1"))).toBe(false);
      expect(await as(u, (trx) => wasTold(trx, u, "v2"))).toBe(true);
      expect(await rowsOf(u)).toHaveLength(1);
    });

    it("one person cannot read or write another's row", async () => {
      const alice = `u-${randomUUID()}`;
      const bob = `u-${randomUUID()}`;
      await as(alice, (trx) => recordTold(trx, alice, facts("v1")));
      expect(await as(bob, (trx) => wasTold(trx, alice, "v1"))).toBe(false);
      await expect(
        as(bob, (trx) => recordTold(trx, alice, facts("v1"))),
      ).rejects.toThrow();
      // No WHERE or RETURNING: reading a column would bring in the select
      // policy, and this checks the update policy alone.
      const changed = await as(bob, (trx) =>
        sql`update app.assistant_notices set version = 'v2'`.execute(trx),
      );
      expect(changed.numAffectedRows).toBe(0n);
      expect(await rowsOf(alice)).toEqual([facts("v1")]);
    });

    it("a purge removes the row", async () => {
      const u = `u-${randomUUID()}`;
      await as(u, (trx) => recordTold(trx, u, facts("v1")));
      await as("adm", (trx) => purgePersonalSpace(trx, u));
      expect(await rowsOf(u)).toEqual([]);
    });
  },
  { authMigrations: seedAuth },
);

test("the version changes with the host, with the path and with the operator's line, and with nothing else", () => {
  const cfg: AssistantConfig = {
    sandbox: {
      kind: "openshell",
      gatewayUrl: "https://openshell.example.com",
      image: "sandbox:1",
    },
    model: "claude-sonnet-4-5",
    idleSeconds: 600,
    maxSandboxes: 4,
    turnSeconds: 300,
    personalNotes: true,
    modelOperator: "Anthropic, under our agreement",
    approvalSeconds: 300,
    meterUrl: "http://127.0.0.1:1",
    meterHost: "127.0.0.1",
    meterPort: 0,
  };
  const base = noticeFacts(cfg);
  expect(base?.host).toBe("api.anthropic.com");
  expect(base?.operator).toBe("Anthropic, under our agreement");
  const version = (c: Partial<AssistantConfig>) =>
    noticeFacts({ ...cfg, ...c })?.version;
  expect(version({ modelBaseUrl: "https://llm.example.com/" })).not.toBe(
    base?.version,
  );
  expect(
    noticeFacts({ ...cfg, modelBaseUrl: "https://llm.example.com/" })?.host,
  ).toBe("llm.example.com");
  expect(
    noticeFacts({ ...cfg, modelBaseUrl: "https://llm.example.com:8443" })?.host,
  ).toBe("llm.example.com:8443");
  // One gateway host can route two paths to two companies.
  const path = (p: string) =>
    noticeFacts({ ...cfg, modelBaseUrl: `https://llm.example.com${p}` });
  expect(path("/one")?.version).not.toBe(path("")?.version);
  expect(path("/one")?.version).not.toBe(path("/two")?.version);
  expect(path("/one/")?.version).toBe(path("/one")?.version);
  expect(path("/one")?.host).toBe("llm.example.com");
  // What a person agreed to before a path could be set still holds.
  const before = createHash("sha256")
    .update(
      JSON.stringify([NOTICE_TEMPLATE, "llm.example.com", base?.operator]),
    )
    .digest("hex");
  expect(path("")?.version).toBe(before);
  expect(path("/")?.version).toBe(before);
  expect(() => noticeFacts({ ...cfg, modelOperator: undefined })).toThrow();
  expect(version({ modelOperator: "Someone else" })).not.toBe(base?.version);
  expect(version({ model: "claude-opus-4-1" })).toBe(base?.version);
  expect(
    version({
      sandbox: { kind: "mac", program: "/opt/claude", dir: "/opt/memory" },
    }),
  ).toBe(base?.version);
  expect(noticeFacts({ ...cfg, personalNotes: false })).toBeNull();
});
