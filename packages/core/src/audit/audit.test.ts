import { randomBytes } from "node:crypto";
import { expect, it, vi } from "vitest";
import { withSystem, withUser } from "../db/tx.js";
import {
  asOwner,
  asRawApp,
  forEachEngine,
  sql,
  stubAuthTables,
} from "../testing/index.js";
import {
  AuditDataError,
  AuditNotAllowedError,
  appendAudit,
  createAuditSink,
  listAudit,
  verifyAuditChain,
} from "./audit.js";

// Carol is a member in team t1. Ann is an organization admin in no team.
const seedAuth = async () => [
  ...(await stubAuthTables()),
  `insert into auth."user" (id, email) values
     ('carol', 'carol@example.com'), ('ann', 'ann@example.com')`,
  `insert into auth.member (id, "organizationId", "userId", role) values
     ('m-carol', 'o1', 'carol', 'member'), ('m-ann', 'o1', 'ann', 'admin')`,
  `insert into auth.team (id, "organizationId", name) values
     ('t1', 'o1', 'Team 1'), ('t2', 'o1', 'Team 2')`,
  `insert into auth."teamMember" (id, "teamId", "userId") values
     ('tm-carol', 't1', 'carol')`,
];

forEachEngine(
  "audit log",
  (ctx) => {
    const verify = () => withUser(ctx.db, "ann", verifyAuditChain);
    const whole = async () => {
      const r = await verify();
      if (!r.ok) throw new Error("chain broken before the test");
      return r;
    };
    // Read as the owner, so it does not depend on app.audit_head().
    const head = async () => {
      const r = await asOwner(
        ctx.db,
        sql<{ seq: string; hash: Uint8Array }>`
          select seq::text as seq, hash from app.audit_log
          order by audit_log.seq desc limit 1`,
      );
      const h = r.rows[0];
      if (h === undefined) throw new Error("empty log");
      return h;
    };
    const rawInsert = (seq: bigint, prev: Uint8Array) =>
      asRawApp(
        ctx.db,
        sql`
          insert into app.audit_log (seq, at, type, prev_hash, hash)
          values (${seq.toString()}::bigint, now(), 'import', ${prev}, ${randomBytes(32)})`,
      );
    // After a refused insert, the next append still lands and chains.
    const appendStillWorks = async (before: { count: number }) => {
      await withSystem(ctx.db, (trx) => appendAudit(trx, { type: "import" }));
      expect(await verify()).toEqual({ ok: true, count: before.count + 1 });
    };

    it("on an empty log a row at seq 5 is refused and the first append gets seq 1", async () => {
      await expect(rawInsert(5n, Buffer.alloc(32))).rejects.toThrow(
        /chain onto the head/,
      );
      await withSystem(ctx.db, (trx) =>
        appendAudit(trx, { type: "bootstrap.completed", actorId: "ann" }),
      );
      expect((await head()).seq).toBe("1");
      expect(await verify()).toEqual({ ok: true, count: 1 });
    });

    it("two appends in one transaction keep the chain whole", async () => {
      const before = await whole();
      await withSystem(ctx.db, async (trx) => {
        await appendAudit(trx, {
          type: "invite.created",
          actorId: "ann",
          data: { role: "member", nested: { b: 1, a: [2, { d: 3, c: 4 }] } },
        });
        await appendAudit(trx, { type: "sign-in", actorId: "carol" });
      });
      expect(await verify()).toEqual({ ok: true, count: before.count + 2 });
    });

    it("an invitation row's log line leaves out the invitation id, and the stored row keeps it", async () => {
      const lines: string[] = [];
      const sink = createAuditSink(ctx.db, (l) => {
        lines.push(l);
      });
      await sink({
        type: "invite.created",
        actorId: "ann",
        subjectId: "inv-bearer-1",
      });
      await sink({
        type: "invite.accepted",
        actorId: "carol",
        subjectId: "inv-bearer-1",
      });
      await sink({
        type: "member.removed",
        actorId: "ann",
        subjectId: "carol",
      });
      expect(lines.join("\n")).not.toContain("inv-bearer-1");
      expect(lines.map((l) => JSON.parse(l).subjectId)).toEqual([
        undefined,
        undefined,
        "carol",
      ]);
      const stored = await asOwner(
        ctx.db,
        sql<{ subject_id: string }>`
          select subject_id from app.audit_log where subject_id = 'inv-bearer-1'`,
      );
      expect(stored.rows).toHaveLength(2);
    });

    it("a network row's log line leaves out its data, and the stored row keeps it", async () => {
      const lines: string[] = [];
      const sink = createAuditSink(ctx.db, (l) => {
        lines.push(l);
      });
      const data = {
        requests: [
          { host: "net-canary.example", port: 443, allowed: 1, denied: 0 },
        ],
        more: false,
        lost: false,
        unparsed: 0,
      };
      await sink({ type: "assistant.network", actorId: "carol", data });
      await sink({ type: "assistant.turn", actorId: "carol", data: { n: 1 } });
      expect(lines.join("\n")).not.toContain("net-canary");
      expect(lines.map((l) => JSON.parse(l).data)).toEqual([
        undefined,
        { n: 1 },
      ]);
      const stored = await asOwner(
        ctx.db,
        sql<{ data: unknown }>`
          select data from app.audit_log where type = 'assistant.network'`,
      );
      expect(stored.rows.map((r) => r.data)).toEqual([data]);
    });

    it("an edited row breaks the chain at that row", async () => {
      await asOwner(
        ctx.db,
        sql`update app.audit_log set data = data || '{"role": "owner"}' where seq = 2`,
      );
      try {
        expect(await verify()).toEqual({
          ok: false,
          brokenAt: 2,
        });
      } finally {
        await asOwner(
          ctx.db,
          sql`update app.audit_log set data = data || '{"role": "member"}' where seq = 2`,
        );
      }
    });

    it("a prev_hash-only edit breaks the chain at that row", async () => {
      const old = await asOwner(
        ctx.db,
        sql<{
          h: string;
        }>`select encode(prev_hash, 'hex') as h from app.audit_log where seq = 2`,
      );
      await asOwner(
        ctx.db,
        sql`update app.audit_log set prev_hash = ${Buffer.alloc(32, 1)} where seq = 2`,
      );
      try {
        expect(await verify()).toEqual({ ok: false, brokenAt: 2 });
      } finally {
        await asOwner(
          ctx.db,
          sql`update app.audit_log set prev_hash = decode(${old.rows[0]?.h}, 'hex') where seq = 2`,
        );
      }
    });

    it("a non-administrator is refused before any chain is computed", async () => {
      await expect(
        withUser(ctx.db, "carol", verifyAuditChain),
      ).rejects.toBeInstanceOf(AuditNotAllowedError);
    });

    it("the system context is refused", async () => {
      await expect(withSystem(ctx.db, verifyAuditChain)).rejects.toBeInstanceOf(
        AuditNotAllowedError,
      );
    });

    it("a team-visible row with an email is rejected and nothing is appended", async () => {
      const before = await verify();
      const append = withSystem(ctx.db, (trx) =>
        appendAudit(trx, {
          type: "invite.created",
          data: { teamId: "t1", email: "x@example.com" },
        }),
      );
      await expect(append).rejects.toBeInstanceOf(AuditDataError);
      await expect(append).rejects.toThrow(/"email"/);
      await expect(append).rejects.not.toThrow(/x@example\.com/);
      expect(await verify()).toEqual(before);
    });

    it("a team-visible row whose scope is not one of the three is rejected", async () => {
      const before = await verify();
      if (!before.ok) throw new Error("chain broken before the test");
      const append = (scope: string) =>
        withSystem(ctx.db, (trx) =>
          appendAudit(trx, {
            type: "import",
            // A team no test user is in, so no member's listing changes.
            data: { teamId: "t-none", scope, created: 1 },
          }),
        );
      await expect(append("x@example.com")).rejects.toBeInstanceOf(
        AuditDataError,
      );
      expect(await verify()).toEqual(before);
      await append("team");
      expect(await verify()).toEqual({ ok: true, count: before.count + 1 });
    });

    it("a team-visible row with allowed keys is appended", async () => {
      const before = await verify();
      if (!before.ok) throw new Error("chain broken before the test");
      await withSystem(ctx.db, (trx) =>
        appendAudit(trx, {
          type: "member.role-changed",
          data: { teamId: "t2", oldRole: "member", newRole: "admin", count: 1 },
        }),
      );
      expect(await verify()).toEqual({ ok: true, count: before.count + 1 });
    });

    it("a row that does not chain onto the head is refused", async () => {
      const before = await whole();
      const h = await head();
      await expect(
        rawInsert(BigInt(h.seq) + 1n, randomBytes(32)),
      ).rejects.toThrow(/chain onto the head/);
      expect(await verify()).toEqual(before);
      await appendStillWorks(before);
    });

    it("a row below the head is refused, even with the head's hash", async () => {
      const before = await whole();
      await expect(rawInsert(0n, (await head()).hash)).rejects.toThrow(
        /chain onto the head/,
      );
      await appendStillWorks(before);
    });

    it("a row far above the head is refused, even with the head's hash", async () => {
      const before = await whole();
      const h = await head();
      await expect(
        rawInsert(BigInt(h.seq) + 1_000_000_000_000n, h.hash),
      ).rejects.toThrow(/chain onto the head/);
      await appendStillWorks(before);
    });

    it("two rows cannot share a previous hash", async () => {
      // Both rows chain onto the head, the first by repeating its hash, so only
      // the unique index can refuse the second.
      await expect(
        asOwner(
          ctx.db,
          sql`
            insert into app.audit_log (seq, at, type, prev_hash, hash)
            select h.seq + g, now(), 'import', h.hash, h.hash
            from (select seq, hash from app.audit_log order by seq desc limit 1) h,
              generate_series(1, 2) g`,
        ),
      ).rejects.toThrow(/audit_log_prev_hash_key/);
    });

    it("the application role cannot update or delete", async () => {
      await expect(
        withSystem(ctx.db, (trx) =>
          sql`update app.audit_log set type = 'export'`.execute(trx),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        withSystem(ctx.db, (trx) =>
          sql`delete from app.audit_log`.execute(trx),
        ),
      ).rejects.toThrow(/permission denied/);
    });

    it("a member sees their own team's events and no others", async () => {
      await withSystem(ctx.db, async (trx) => {
        for (const teamId of ["t1", "t2"]) {
          await appendAudit(trx, {
            type: "team.member-added",
            actorId: "ann",
            subjectId: "carol",
            data: { teamId },
          });
        }
      });
      const rows = await withUser(ctx.db, "carol", (trx) =>
        listAudit(trx, { limit: 200 }),
      );
      expect(rows.map((r) => [r.type, r.data.teamId])).toEqual([
        ["team.member-added", "t1"],
      ]);
    });

    it("an organization admin sees every row", async () => {
      const all = await asOwner(
        ctx.db,
        sql<{
          seq: string;
        }>`select seq::text from app.audit_log order by audit_log.seq`,
      );
      const rows = await withUser(ctx.db, "ann", (trx) =>
        listAudit(trx, { limit: 200 }),
      );
      expect(rows.map((r) => r.seq)).toEqual(
        all.rows.map((r) => Number(r.seq)),
      );
      expect(rows.length).toBeGreaterThan(0);
    });

    it("twenty concurrent appends keep one unbroken chain", async () => {
      const before = await verify();
      if (!before.ok) throw new Error("chain broken before the test");
      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          withSystem(ctx.db, (trx) =>
            appendAudit(trx, { type: "import", data: { i } }),
          ),
        ),
      );
      expect(await verify()).toEqual({
        ok: true,
        count: before.count + 20,
      });
    });

    it("each append writes one JSON line", async () => {
      const log = vi.fn();
      await createAuditSink(ctx.db, log)({ type: "sign-in", actorId: "carol" });
      expect(log).toHaveBeenCalledTimes(1);
      expect(JSON.parse(log.mock.calls[0]?.[0])).toMatchObject({
        type: "sign-in",
      });
    });

    it("a failed sink append writes no log line", async () => {
      const log = vi.fn();
      await expect(
        createAuditSink(
          ctx.db,
          log,
        )({
          type: "invite.created",
          data: { teamId: "t1", email: "x@example.com" },
        }),
      ).rejects.toBeInstanceOf(AuditDataError);
      expect(log).not.toHaveBeenCalled();
    });

    it("listAudit clamps limit to 1..200 and a negative after to 0", async () => {
      await withSystem(ctx.db, async (trx) => {
        for (let i = 0; i < 200; i++) {
          await appendAudit(trx, { type: "export", data: { i } });
        }
      });
      const list = (opts: { after?: number; limit?: number }) =>
        withUser(ctx.db, "ann", (trx) => listAudit(trx, opts));
      expect((await list({ limit: 0 })).map((r) => r.seq)).toEqual([1]);
      expect((await list({ limit: 201 })).length).toBe(200);
      expect((await list({ after: -5, limit: 1 })).map((r) => r.seq)).toEqual([
        1,
      ]);
      expect((await list({})).length).toBe(50);
    });
  },
  { authMigrations: seedAuth },
);
