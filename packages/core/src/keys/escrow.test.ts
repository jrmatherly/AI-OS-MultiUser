import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { appendAudit } from "../audit/audit.js";
import type { Config } from "../config/config.js";
import { openDatabase } from "../db/connect.js";
import { migrate } from "../db/migrate.js";
import { type Tx, withSystem, withUser } from "../db/tx.js";
import {
  asAuthOwner,
  asOwner,
  asRawApp,
  createTestDatabase,
  forEachEngine,
  sql,
  stubAuthTables,
  testEnv,
  withOwnerTx,
} from "../testing/index.js";
import {
  clearShares,
  closeRequest,
  EscrowNotAllowedError,
  EscrowRequestClosedError,
  EscrowTooManyRequestsError,
  enrolCustodian,
  escrowCounts,
  escrowMember,
  fingerprintOf,
  hasEscrowNotice,
  listCustodians,
  markSeen,
  myRequests,
  openRequest,
  openRequestsFor,
  releaseShare,
  requestContext,
  setShares,
  storeResealed,
  sweepEscrow,
  usableShares,
} from "./escrow.js";
import {
  checkDek,
  loadKeyMaterial,
  purgePersonalSpace,
  saveUserKey,
  sealVerifier,
} from "./user-keys.js";

const pepper = randomBytes(32);
const DAY = 86_400_000;

afterEach(() => {
  vi.useRealTimers();
});

it("fingerprintOf matches the browser's", () => {
  const bytes = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  expect(fingerprintOf(bytes, 26)).toBe("CC6WTAB6RGSPD48JAH4BQCJV9Z");
  expect(fingerprintOf(bytes, 16)).toBe("CC6WTAB6RGSPD48J");
});

forEachEngine(
  "escrow",
  (ctx) => {
    type World = Awaited<ReturnType<typeof world>>;

    const as = <T>(userId: string, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, userId, fn);
    const sys = <T>(fn: (trx: Tx) => Promise<T>) => withSystem(ctx.db, fn);

    /** A key row a test can make without a passphrase. */
    const keyRow = (userId: string) =>
      asOwner(
        ctx.db,
        sql`
          insert into app.user_keys (user_id, wrapped_dek, kdf_salt, kdf_params, verifier, verifier_nonce)
          values (${userId}, ${randomBytes(60)}, ${randomBytes(16)}, '{}', ${randomBytes(32)}, ${randomBytes(12)})`,
      );

    const setRole = (userId: string, role: string) =>
      asAuthOwner(
        ctx.db,
        sql`update auth.member set role = ${role} where "userId" = ${userId}`,
      );

    const leaveOrg = (userId: string) =>
      asAuthOwner(
        ctx.db,
        sql`delete from auth.member where "userId" = ${userId}`,
      );

    /**
     * Ann (the subject), cal, dee and eli (custodians, enrolled once and pinned
     * by a sweep), fay (a member) and an administrator, each with a key row.
     */
    async function world() {
      const tag = randomUUID().slice(0, 8);
      const w = {
        ann: `ann-${tag}`,
        cal: `cal-${tag}`,
        dee: `dee-${tag}`,
        eli: `eli-${tag}`,
        fay: `fay-${tag}`,
        adm: `adm-${tag}`,
        hash: `hash-${tag}`,
      };
      const people = [w.ann, w.cal, w.dee, w.eli, w.fay, w.adm];
      for (const id of people) {
        await asAuthOwner(
          ctx.db,
          sql`insert into auth."user" (id, email) values (${id}, ${`${id}@example.com`})`,
        );
        await asAuthOwner(
          ctx.db,
          sql`insert into auth.member (id, "organizationId", "userId", role)
              values (${`m-${id}`}, 'o1', ${id}, ${id === w.adm ? "admin" : "member"})`,
        );
        await keyRow(id);
      }
      const custodians = [w.cal, w.dee, w.eli];
      for (const c of custodians) {
        await as(c, (trx) => enrolCustodian(trx, c, randomBytes(32)));
      }
      await sweep({ named: custodians, promote: custodians });
      return { ...w, custodians };
    }

    const sweep = (input: {
      mode?: "codes" | "escrow";
      named: string[];
      promote?: string[];
      pinned?: string[];
    }) =>
      sys((trx) =>
        sweepEscrow(trx, {
          mode: input.mode ?? "escrow",
          named: input.named,
          promote: input.promote ?? [],
          pinned: input.pinned ?? input.named,
        }),
      );

    /** Ann's shares, one per custodian, threshold 2. Returns what each custodian was given. */
    async function split(w: World, custodians = w.custodians, hash = w.hash) {
      const shares = custodians.map((custodianId) => ({
        custodianId,
        sealed: randomBytes(93),
      }));
      await as(w.ann, (trx) =>
        setShares(trx, pepper, w.ann, { listHash: hash, threshold: 2, shares }),
      );
      return new Map(shares.map((s) => [s.custodianId, s.sealed]));
    }

    const open = async (w: World, key = randomBytes(32)) => {
      const id = randomUUID();
      await as(w.ann, (trx) => openRequest(trx, w.ann, id, key));
      return id;
    };

    const release = (custodian: string, requestId: string) =>
      as(custodian, (trx) => releaseShare(trx, pepper, requestId, custodian));

    const member = (w: World, userId = w.ann) =>
      as(userId, (trx) => escrowMember(trx, userId));

    it("the application role cannot read a share", async () => {
      const w = await world();
      await split(w);
      await expect(
        asRawApp(ctx.db, sql`select * from app.escrow_shares`),
      ).rejects.toThrow(/permission denied/);
      await expect(
        as(w.ann, (trx) => sql`select * from app.escrow_shares`.execute(trx)),
      ).rejects.toThrow(/permission denied/);
    });

    it("the application role cannot write the record", async () => {
      const w = await world();
      await split(w);
      const req = await open(w);
      await release(w.cal, req);
      for (const [userId, query] of [
        [
          w.ann,
          sql`update app.escrow_requests set status = 'completed', expires_at = now() where id = ${req}`,
        ],
        [
          w.cal,
          sql`update app.escrow_releases set released_at = now() where request_id = ${req}`,
        ],
        [
          w.ann,
          sql`update app.escrow_members set decision = 'refused' where user_id = ${w.ann}`,
        ],
        [
          w.cal,
          sql`update app.escrow_custodians set pinned = false where user_id = ${w.cal}`,
        ],
        [
          w.cal,
          sql`update app.escrow_custodians set public_key = ${randomBytes(32)} where user_id = ${w.cal}`,
        ],
      ] as const) {
        await expect(as(userId, (trx) => query.execute(trx))).rejects.toThrow(
          /permission denied/,
        );
      }
    });

    it("an administrator reads nobody else's escrow row", async () => {
      const w = await world();
      await split(w);
      await as(w.adm, (trx) => clearShares(trx, w.adm, "refused"));
      const r = await as(w.adm, (trx) =>
        sql<{
          user_id: string;
        }>`select user_id from app.escrow_members`.execute(trx),
      );
      expect(r.rows).toEqual([{ user_id: w.adm }]);
    });

    it("an administrator cannot make a custodian key", async () => {
      const w = await world();
      await expect(
        as(w.adm, (trx) => enrolCustodian(trx, w.adm, randomBytes(32))),
      ).rejects.toBeInstanceOf(EscrowNotAllowedError);
    });

    it("a key nobody pinned takes no share", async () => {
      const w = await world();
      await as(w.fay, (trx) => enrolCustodian(trx, w.fay, randomBytes(32)));
      await expect(split(w, [w.cal, w.fay])).rejects.toBeInstanceOf(
        EscrowNotAllowedError,
      );
    });

    it("fay's unpinned row is read by fay and by nobody else", async () => {
      const w = await world();
      await as(w.fay, (trx) => enrolCustodian(trx, w.fay, randomBytes(32)));
      const ids = async (userId: string) =>
        (await as(userId, listCustodians)).map((c) => c.userId);
      expect(await ids(w.fay)).toContain(w.fay);
      for (const other of [w.ann, w.cal, w.adm]) {
        expect(await ids(other)).not.toContain(w.fay);
      }
    });

    it("a new key is pending and changes nothing in use", async () => {
      const w = await world();
      const given = await split(w);
      const req = await open(w);
      const cal = async () =>
        (await sys(listCustodians)).find((c) => c.userId === w.cal);
      const before = await cal();
      const next = randomBytes(32);
      await as(w.cal, (trx) => enrolCustodian(trx, w.cal, next));
      // A sweep that does not name the new key leaves it pending.
      await sweep({ named: w.custodians });
      const after = await cal();
      expect(after?.publicKey).toEqual(before?.publicKey);
      expect(after?.pinned).toBe(true);
      expect(after?.pendingKey).toEqual(next);
      expect((await member(w))?.shares).toBe(3);
      expect((await release(w.cal, req)).sealed).toEqual(given.get(w.cal));
    });

    it("a sweep that names the pending key puts it into use and deletes the old shares", async () => {
      const w = await world();
      await split(w);
      const next = randomBytes(32);
      await as(w.cal, (trx) => enrolCustodian(trx, w.cal, next));
      const r = await sweep({ named: w.custodians, promote: [w.cal] });
      expect(r.promoted).toEqual([w.cal]);
      expect((await member(w))?.shares).toBe(2);
      const cal = (await sys(listCustodians)).find((c) => c.userId === w.cal);
      expect(cal?.publicKey).toEqual(next);
      expect(cal?.pendingKey).toBeNull();
    });

    it("a fourth new key in a day is refused", async () => {
      const w = await world();
      for (let i = 0; i < 2; i++) {
        await as(w.cal, (trx) => enrolCustodian(trx, w.cal, randomBytes(32)));
      }
      await expect(
        as(w.cal, (trx) => enrolCustodian(trx, w.cal, randomBytes(32))),
      ).rejects.toBeInstanceOf(EscrowTooManyRequestsError);
    });

    it("a named custodian whose key is not pinned keeps their shares, and one no longer named loses them", async () => {
      const w = await world();
      await split(w);
      const usable = () => as(w.ann, (trx) => usableShares(trx, w.ann));
      await sweep({ named: w.custodians, pinned: [w.dee, w.eli] });
      expect((await member(w))?.shares).toBe(3);
      expect(await usable()).toBe(2);
      const r = await sweep({ named: [w.dee, w.eli] });
      expect(r.removed).toContain(w.cal);
      expect((await member(w))?.shares).toBe(2);
      expect(await usable()).toBe(2);
    });

    it("a sweep keeps a row that holds only a pending key, and names it nowhere as removed", async () => {
      const w = await world();
      const next = randomBytes(32);
      await as(w.fay, (trx) => enrolCustodian(trx, w.fay, next));
      const r = await sweep({ named: w.custodians });
      expect(r.removed).not.toContain(w.fay);
      const fay = (await sys(listCustodians)).find((c) => c.userId === w.fay);
      expect([fay?.publicKey, fay?.pendingKey, fay?.pinned]).toEqual([
        null,
        next,
        false,
      ]);
      // Named at a later start, the key the person kept a code for comes into use.
      const named = await sweep({
        named: [...w.custodians, w.fay],
        promote: [w.fay],
      });
      expect(named.promoted).toEqual([w.fay]);
    });

    it("the system context reads every custodian row", async () => {
      const w = await world();
      await as(w.fay, (trx) => enrolCustodian(trx, w.fay, randomBytes(32)));
      const rows = await sys(listCustodians);
      expect(rows.find((c) => c.userId === w.cal)?.pinned).toBe(true);
      expect(rows.find((c) => c.userId === w.fay)?.pinned).toBe(false);
    });

    it("shares are stored under the pepper", async () => {
      const w = await world();
      const given = await split(w);
      const r = await asOwner(
        ctx.db,
        sql<{ custodian_id: string; sealed: Uint8Array }>`
          select custodian_id, sealed from app.escrow_shares where user_id = ${w.ann}`,
      );
      expect(r.rows).toHaveLength(3);
      for (const row of r.rows) {
        const stored = Buffer.from(row.sealed);
        expect(stored.length).toBe(121);
        expect(stored.includes(given.get(row.custodian_id) as Buffer)).toBe(
          false,
        );
      }
    });

    it("setting shares twice leaves only the second set", async () => {
      const w = await world();
      await split(w);
      const second = await split(w, [w.cal, w.dee]);
      const r = await asOwner(
        ctx.db,
        sql<{ custodian_id: string }>`
          select custodian_id from app.escrow_shares where user_id = ${w.ann} order by 1`,
      );
      expect(r.rows.map((x) => x.custodian_id)).toEqual([w.cal, w.dee]);
      expect((await member(w))?.shares).toBe(2);
      const req = await open(w);
      expect((await release(w.cal, req)).sealed).toEqual(second.get(w.cal));
    });

    it("fewer shares than the threshold are refused", async () => {
      const w = await world();
      await expect(
        as(w.ann, (trx) =>
          setShares(trx, pepper, w.ann, {
            listHash: w.hash,
            threshold: 3,
            shares: [w.cal, w.dee].map((custodianId) => ({
              custodianId,
              sealed: randomBytes(93),
            })),
          }),
        ),
      ).rejects.toBeInstanceOf(EscrowNotAllowedError);
    });

    it("a custodian named twice and a threshold of 1 are refused", async () => {
      const w = await world();
      for (const [threshold, ids] of [
        [2, [w.cal, w.cal]],
        [1, [w.cal, w.dee]],
      ] as const) {
        await expect(
          as(w.ann, (trx) =>
            setShares(trx, pepper, w.ann, {
              listHash: w.hash,
              threshold,
              shares: ids.map((custodianId) => ({
                custodianId,
                sealed: randomBytes(93),
              })),
            }),
          ),
        ).rejects.toBeInstanceOf(EscrowNotAllowedError);
      }
    });

    it("a person cannot seal a share to themselves", async () => {
      const w = await world();
      await expect(
        as(w.cal, (trx) =>
          setShares(trx, pepper, w.cal, {
            listHash: w.hash,
            threshold: 2,
            shares: [w.cal, w.dee].map((custodianId) => ({
              custodianId,
              sealed: randomBytes(93),
            })),
          }),
        ),
      ).rejects.toBeInstanceOf(EscrowNotAllowedError);
    });

    it("a release returns the sealed share and leaves a record", async () => {
      const w = await world();
      const given = await split(w);
      const req = await open(w);
      const r = await release(w.cal, req);
      expect(r.sealed).toEqual(given.get(w.cal));
      expect(r.first).toBe(true);
      expect(r.subjectId).toBe(w.ann);
      const mine = await as(w.ann, (trx) => myRequests(trx, w.ann));
      expect(mine).toHaveLength(1);
      expect(mine[0]?.releases.map((x) => x.custodianId)).toEqual([w.cal]);
    });

    it("a second release by the same custodian returns the same share, adds no row and is not first", async () => {
      const w = await world();
      const given = await split(w);
      const req = await open(w);
      await release(w.cal, req);
      const again = await release(w.cal, req);
      expect(again.sealed).toEqual(given.get(w.cal));
      expect(again.first).toBe(false);
      const mine = await as(w.ann, (trx) => myRequests(trx, w.ann));
      expect(mine[0]?.releases).toHaveLength(1);
    });

    it("a release needs an open request", async () => {
      const w = await world();
      await split(w);
      await expect(release(w.cal, randomUUID())).rejects.toBeInstanceOf(
        EscrowRequestClosedError,
      );
      const cancelled = await open(w);
      expect(await as(w.ann, (trx) => closeRequest(trx, w.ann))).toEqual({
        requestId: cancelled,
        outcome: "cancelled",
      });
      await expect(release(w.cal, cancelled)).rejects.toBeInstanceOf(
        EscrowRequestClosedError,
      );
      const expired = await open(w);
      await asOwner(
        ctx.db,
        sql`update app.escrow_requests set expires_at = now() - interval '1 second' where id = ${expired}`,
      );
      await expect(release(w.cal, expired)).rejects.toBeInstanceOf(
        EscrowRequestClosedError,
      );
    });

    it("a custodian cannot release under their own request", async () => {
      const w = await world();
      await as(w.cal, (trx) =>
        setShares(trx, pepper, w.cal, {
          listHash: w.hash,
          threshold: 2,
          shares: [w.dee, w.eli].map((custodianId) => ({
            custodianId,
            sealed: randomBytes(93),
          })),
        }),
      );
      const req = randomUUID();
      await as(w.cal, (trx) => openRequest(trx, w.cal, req, randomBytes(32)));
      await expect(release(w.cal, req)).rejects.toBeInstanceOf(
        EscrowRequestClosedError,
      );
    });

    it("a custodian who became an administrator cannot release, and can again when lowered", async () => {
      const w = await world();
      await split(w);
      const req = await open(w);
      await setRole(w.cal, "member,admin");
      await expect(release(w.cal, req)).rejects.toBeInstanceOf(
        EscrowNotAllowedError,
      );
      await setRole(w.cal, "member");
      expect((await release(w.cal, req)).first).toBe(true);
    });

    it("no share is released for a person who has left", async () => {
      const w = await world();
      await split(w);
      const req = await open(w);
      await leaveOrg(w.ann);
      await expect(release(w.cal, req)).rejects.toBeInstanceOf(
        EscrowRequestClosedError,
      );
    });

    it("opening a second request cancels the first and clears its answers", async () => {
      const w = await world();
      await split(w);
      const first = await open(w);
      await release(w.cal, first);
      expect(
        await as(w.cal, (trx) =>
          storeResealed(trx, first, w.cal, randomBytes(93)),
        ),
      ).toBe(true);
      const second = await open(w);
      const mine = await as(w.ann, (trx) => myRequests(trx, w.ann));
      expect(mine.map((q) => [q.id, q.status])).toEqual([
        [second, "open"],
        [first, "cancelled"],
      ]);
      expect(mine[1]?.releases[0]?.resealed).toBeNull();
    });

    it("a fourth request in a day is refused", async () => {
      const w = await world();
      await split(w);
      for (let i = 0; i < 3; i++) await open(w);
      await expect(open(w)).rejects.toBeInstanceOf(EscrowTooManyRequestsError);
    });

    it("a person with too few usable shares cannot open a request", async () => {
      const w = await world();
      await expect(open(w)).rejects.toBeInstanceOf(EscrowNotAllowedError);
      await split(w, [w.cal, w.dee]);
      await sweep({ named: w.custodians, pinned: [w.dee, w.eli] });
      await expect(open(w)).rejects.toBeInstanceOf(EscrowNotAllowedError);
    });

    it("an answer is stored only after a release", async () => {
      const w = await world();
      await split(w);
      const req = await open(w);
      const store = () =>
        as(w.cal, (trx) => storeResealed(trx, req, w.cal, randomBytes(93)));
      expect(await store()).toBe(false);
      await release(w.cal, req);
      expect(await store()).toBe(true);
    });

    it("an answer is not stored once the request has expired", async () => {
      const w = await world();
      await split(w);
      const req = await open(w);
      await release(w.cal, req);
      await asOwner(
        ctx.db,
        sql`update app.escrow_requests set expires_at = now() - interval '1 second' where id = ${req}`,
      );
      expect(
        await as(w.cal, (trx) =>
          storeResealed(trx, req, w.cal, randomBytes(93)),
        ),
      ).toBe(false);
    });

    it("a custodian no longer current cannot store an answer", async () => {
      const w = await world();
      await split(w);
      const req = await open(w);
      await release(w.cal, req);
      const store = () =>
        as(w.cal, (trx) => storeResealed(trx, req, w.cal, randomBytes(93)));
      await setRole(w.cal, "member,admin");
      expect(await store()).toBe(false);
      await setRole(w.cal, "member");
      expect(await store()).toBe(true);
    });

    it("new shares close the open request: cancelled with too few answers, completed with enough", async () => {
      const w = await world();
      await split(w);
      const answer = async (req: string, custodian: string) => {
        await release(custodian, req);
        await as(custodian, (trx) =>
          storeResealed(trx, req, custodian, randomBytes(93)),
        );
      };
      const first = await open(w);
      await answer(first, w.cal);
      await split(w);
      // An answer of the old split is not stored under the new one.
      await expect(release(w.dee, first)).rejects.toBeInstanceOf(
        EscrowRequestClosedError,
      );
      const second = await open(w);
      await answer(second, w.cal);
      await answer(second, w.dee);
      await split(w);
      const mine = await as(w.ann, (trx) => myRequests(trx, w.ann));
      expect(
        mine.map((q) => [q.id, q.status, q.releases.map((r) => r.resealed)]),
      ).toEqual([
        [second, "completed", [null, null]],
        [first, "cancelled", [null]],
      ]);
    });

    it("closing completes with two stored answers and cancels with one, or with two releases and no answer", async () => {
      const w = await world();
      await split(w);
      const close = () => as(w.ann, (trx) => closeRequest(trx, w.ann));
      const answer = async (req: string, custodian: string, store: boolean) => {
        await release(custodian, req);
        if (store) {
          await as(custodian, (trx) =>
            storeResealed(trx, req, custodian, randomBytes(93)),
          );
        }
      };
      let req = await open(w);
      await answer(req, w.cal, true);
      await answer(req, w.dee, true);
      expect(await close()).toEqual({ requestId: req, outcome: "completed" });
      req = await open(w);
      await answer(req, w.cal, true);
      expect(await close()).toEqual({ requestId: req, outcome: "cancelled" });
      req = await open(w);
      await answer(req, w.cal, false);
      await answer(req, w.dee, false);
      expect(await close()).toEqual({ requestId: req, outcome: "cancelled" });
      expect(await close()).toBeNull();
    });

    it("a removed custodian's answer still counts, so an open request can finish with too few usable shares", async () => {
      const w = await world();
      await split(w);
      const req = await open(w);
      const answer = async (custodian: string) => {
        await release(custodian, req);
        return as(custodian, (trx) =>
          storeResealed(trx, req, custodian, randomBytes(93)),
        );
      };
      await answer(w.cal);
      await sweep({ named: [w.dee] });
      expect(await as(w.ann, (trx) => usableShares(trx, w.ann))).toBe(1);
      await answer(w.dee);
      const closed = await as(w.ann, (trx) => closeRequest(trx, w.ann));
      expect(closed?.outcome).toBe("completed");
    });

    it("a first release marks the person for a fresh split, whatever happens to the request", async () => {
      const w = await world();
      await split(w);
      expect((await member(w))?.listHash).toBe(w.hash);
      await release(w.cal, await open(w));
      await open(w);
      await as(w.ann, (trx) => closeRequest(trx, w.ann));
      const m = await member(w);
      expect(m?.listHash).toBeNull();
      expect(m?.shares).toBe(3);
    });

    it("a release returns the recipient's key of that request", async () => {
      const w = await world();
      await split(w);
      await open(w, randomBytes(32));
      const key = randomBytes(32);
      const req = await open(w, key);
      expect((await release(w.cal, req)).recipientKey).toEqual(key);
    });

    it("a person reads the releases about them and nobody else's", async () => {
      const w = await world();
      await split(w);
      await release(w.cal, await open(w));
      const releases = (userId: string) =>
        as(userId, (trx) =>
          sql`select request_id from app.escrow_releases rl
              join app.escrow_requests q on q.id = rl.request_id
              where q.user_id = ${w.ann}
              union all
              select request_id from app.escrow_releases
              where custodian_id = ${w.cal}`.execute(trx),
        );
      expect((await releases(w.ann)).rows).toHaveLength(2);
      expect((await releases(w.fay)).rows).toEqual([]);
      expect((await releases(w.adm)).rows).toEqual([]);
    });

    it("a custodian sees only the requests of people they hold a share of", async () => {
      const w = await world();
      await split(w, [w.cal, w.dee]);
      const req = await open(w);
      expect(await as(w.eli, (trx) => openRequestsFor(trx, w.eli))).toEqual([]);
      const dee = await as(w.dee, (trx) => openRequestsFor(trx, w.dee));
      expect(dee.map((q) => [q.id, q.userId, q.released])).toEqual([
        [req, w.ann, false],
      ]);
    });

    it("refusing is refused while the person holds shares, and allowed after escrow ended", async () => {
      const w = await world();
      await split(w);
      const refuse = () =>
        as(w.ann, (trx) => clearShares(trx, w.ann, "refused"));
      await expect(refuse()).rejects.toBeInstanceOf(EscrowNotAllowedError);
      await sweep({ mode: "codes", named: w.custodians });
      await refuse();
      expect((await member(w))?.decision).toBe("refused");
    });

    it("clearing as stale deletes the shares and keeps the decision accepted", async () => {
      const w = await world();
      await split(w);
      await as(w.ann, (trx) => clearShares(trx, w.ann, "stale"));
      const m = await member(w);
      expect([m?.decision, m?.listHash, m?.shares]).toEqual([
        "accepted",
        null,
        0,
      ]);
      const r = await asOwner(
        ctx.db,
        sql`select 1 from app.escrow_shares where user_id = ${w.ann}`,
      );
      expect(r.rows).toEqual([]);
    });

    it("clearing as left is refused while the person is a member, and cancels their open request once they are not", async () => {
      const w = await world();
      await split(w);
      const req = await open(w);
      const left = () => sys((trx) => clearShares(trx, w.ann, "left"));
      await expect(left()).rejects.toBeInstanceOf(EscrowNotAllowedError);
      await leaveOrg(w.ann);
      await left();
      const r = await asOwner(
        ctx.db,
        sql<{ status: string; members: number; shares: number }>`
          select status,
            (select count(*)::int from app.escrow_members where user_id = ${w.ann}) as members,
            (select count(*)::int from app.escrow_shares where user_id = ${w.ann}) as shares
          from app.escrow_requests where id = ${req}`,
      );
      expect(r.rows).toEqual([{ status: "cancelled", members: 0, shares: 0 }]);
    });

    it("the sweep with codes ends every share and marks who had joined as ended", async () => {
      const w = await world();
      await split(w);
      await as(w.fay, (trx) => clearShares(trx, w.fay, "refused"));
      const r = await sweep({ mode: "codes", named: w.custodians });
      expect(r.sharesEnded).toBeGreaterThanOrEqual(3);
      const ann = await member(w);
      expect([ann?.decision, ann?.listHash, ann?.shares]).toEqual([
        "ended",
        null,
        0,
      ]);
      expect(ann?.endedAt).toBeInstanceOf(Date);
      expect((await member(w, w.fay))?.decision).toBe("refused");
      const shares = await asOwner(
        ctx.db,
        sql`select 1 from app.escrow_shares`,
      );
      expect(shares.rows).toEqual([]);
    });

    it("the sweep run twice changes nothing the second time", async () => {
      const w = await world();
      await split(w);
      await as(w.cal, (trx) => enrolCustodian(trx, w.cal, randomBytes(32)));
      const state = () =>
        asOwner(
          ctx.db,
          sql`
            select (select json_agg(c order by c.user_id)::text from app.escrow_custodians c) as c,
              (select json_agg(m order by m.user_id)::text from app.escrow_members m) as m,
              (select count(*)::int from app.escrow_shares) as s`,
        );
      for (const mode of ["escrow", "codes"] as const) {
        const input = { mode, named: [w.dee, w.eli], promote: [w.cal] };
        await sweep(input);
        const before = await state();
        expect(await sweep(input)).toEqual({
          removed: [],
          promoted: [],
          sharesEnded: 0,
        });
        expect(await state()).toEqual(before);
      }
    });

    it("an escrow that ends a second time raises its notice again", async () => {
      const w = await world();
      const notice = () => as(w.ann, (trx) => hasEscrowNotice(trx, w.ann));
      await split(w);
      await sweep({ mode: "codes", named: w.custodians });
      expect(await notice()).toBe(true);
      await as(w.ann, (trx) => markSeen(trx, w.ann));
      expect(await notice()).toBe(false);
      await split(w);
      await sweep({ mode: "codes", named: w.custodians });
      expect(await notice()).toBe(true);
    });

    it("the notice is on for a new request and off after seen", async () => {
      const w = await world();
      const notice = () => as(w.ann, (trx) => hasEscrowNotice(trx, w.ann));
      await split(w);
      expect(await notice()).toBe(false);
      await open(w);
      expect(await notice()).toBe(true);
      await as(w.ann, (trx) => markSeen(trx, w.ann));
      expect(await notice()).toBe(false);
    });

    it("after a release, seen does not turn the notice off", async () => {
      const w = await world();
      await split(w);
      await release(w.cal, await open(w));
      await as(w.ann, (trx) => markSeen(trx, w.ann));
      expect(await as(w.ann, (trx) => hasEscrowNotice(trx, w.ann))).toBe(true);
    });

    it("31 days after the last release the notice is off", async () => {
      const w = await world();
      await split(w);
      await release(w.cal, await open(w));
      await as(w.ann, (trx) => markSeen(trx, w.ann));
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 31 * DAY);
      expect(await as(w.ann, (trx) => hasEscrowNotice(trx, w.ann))).toBe(false);
    });

    it("twenty-one later requests do not drop a request that had a release from the list", async () => {
      const w = await world();
      await split(w);
      const released = await open(w);
      await release(w.cal, released);
      await as(w.ann, (trx) => closeRequest(trx, w.ann));
      for (let i = 1; i <= 21; i++) {
        await asOwner(
          ctx.db,
          sql`
            insert into app.escrow_requests (id, user_id, recipient_key, opened_at, expires_at, status)
            values (${randomUUID()}, ${w.ann}, ${randomBytes(32)},
              now() + ${`${i} minutes`}::interval, now() + interval '7 days', 'cancelled')`,
        );
      }
      const mine = await as(w.ann, (trx) => myRequests(trx, w.ann));
      expect(mine).toHaveLength(21);
      expect(mine.at(-1)?.id).toBe(released);
    });

    it("the counts are four numbers, and a plain member is refused them", async () => {
      const w = await world();
      await split(w);
      const counts = () => as(w.adm, (trx) => escrowCounts(trx, w.hash));
      const before = await counts();
      const members = await asAuthOwner(
        ctx.db,
        sql<{ n: number }>`select count(*)::int as n from auth.member`,
      );
      expect(before.members).toBe(members.rows[0]?.n);
      expect(before.current).toBe(1);
      expect(Number.isInteger(before.older)).toBe(true);
      await as(w.fay, (trx) => clearShares(trx, w.fay, "refused"));
      expect((await counts()).refused).toBe(before.refused + 1);
      await expect(
        as(w.fay, (trx) => escrowCounts(trx, w.hash)),
      ).rejects.toBeInstanceOf(EscrowNotAllowedError);
    });

    it("a purge takes the escrow rows with it", async () => {
      const w = await world();
      await split(w);
      const req = await open(w);
      await release(w.cal, req);
      await leaveOrg(w.ann);
      await as(w.adm, (trx) => purgePersonalSpace(trx, w.ann));
      const r = await asOwner(
        ctx.db,
        sql<{ n: number }>`
          select (select count(*) from app.escrow_custodians where user_id = ${w.ann})
            + (select count(*) from app.escrow_members where user_id = ${w.ann})
            + (select count(*) from app.escrow_shares where user_id = ${w.ann} or custodian_id = ${w.ann})
            + (select count(*) from app.escrow_requests where user_id = ${w.ann})
            + (select count(*) from app.escrow_releases where request_id = ${req} or custodian_id = ${w.ann})
            as n`,
      );
      expect(Number(r.rows[0]?.n)).toBe(0);
    });

    it("the context shows a reset 40 days old and the last unlock to a current custodian who holds a share, and nothing to anyone else or once the request is closed", async () => {
      const w = await world();
      await split(w, [w.cal, w.dee]);
      const resetAt = new Date(Date.now() - 40 * DAY);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(resetAt);
      await sys((trx) =>
        appendAudit(trx, {
          type: "admin.password-reset",
          actorId: w.adm,
          subjectId: w.ann,
        }),
      );
      vi.useRealTimers();
      await sys((trx) =>
        appendAudit(trx, {
          type: "personal.unlocked",
          actorId: w.ann,
          subjectId: w.ann,
        }),
      );
      const req = await open(w);
      const context = (userId: string) =>
        as(userId, (trx) => requestContext(trx, req));
      const seen = await context(w.cal);
      expect(seen.map((c) => c.type).sort()).toEqual([
        "account.created",
        "admin.password-reset",
        "personal.unlocked",
      ]);
      expect(
        seen.find((c) => c.type === "admin.password-reset")?.at.getTime(),
      ).toBe(resetAt.getTime());
      for (const other of [w.eli, w.fay, w.adm, w.ann]) {
        expect(await context(other)).toEqual([]);
      }
      await as(w.ann, (trx) => closeRequest(trx, w.ann));
      expect(await context(w.cal)).toEqual([]);
    });

    const setUser = (userId: string, set: ReturnType<typeof sql>) =>
      asAuthOwner(
        ctx.db,
        sql`update auth."user" set ${set} where id = ${userId}`,
      );

    for (const [name, apply, lift] of [
      [
        "an administrator by user role",
        (w: World) => setUser(w.cal, sql`role = 'user,admin'`),
        (w: World) => setUser(w.cal, sql`role = 'user'`),
      ],
      [
        "a banned user",
        (w: World) => setUser(w.cal, sql`banned = true`),
        (w: World) => setUser(w.cal, sql`banned = false`),
      ],
      [
        "an organization owner",
        (w: World) => setRole(w.cal, "owner"),
        (w: World) => setRole(w.cal, "member"),
      ],
    ] as const) {
      it(`a custodian who is ${name} cannot release and takes no share`, async () => {
        const w = await world();
        await split(w);
        const req = await open(w);
        await apply(w);
        await expect(release(w.cal, req)).rejects.toBeInstanceOf(
          EscrowNotAllowedError,
        );
        await expect(split(w)).rejects.toBeInstanceOf(EscrowNotAllowedError);
        await lift(w);
        expect((await release(w.cal, req)).first).toBe(true);
      });
    }

    it("a current custodian who holds no share of the person is refused a release", async () => {
      const w = await world();
      await split(w, [w.cal, w.dee]);
      const req = await open(w);
      await expect(release(w.eli, req)).rejects.toBeInstanceOf(
        EscrowNotAllowedError,
      );
    });

    it("the sweep and clearing as left are refused when a user id is set", async () => {
      const w = await world();
      await leaveOrg(w.fay);
      await expect(
        as(w.adm, (trx) =>
          sweepEscrow(trx, {
            mode: "codes",
            named: [],
            promote: [],
            pinned: [],
          }),
        ),
      ).rejects.toBeInstanceOf(EscrowNotAllowedError);
      await expect(
        as(w.adm, (trx) => clearShares(trx, w.fay, "left")),
      ).rejects.toBeInstanceOf(EscrowNotAllowedError);
    });

    it("a sweep deletes the shares and cancels the request of a person who left", async () => {
      const w = await world();
      await split(w);
      const req = await open(w);
      await leaveOrg(w.ann);
      await sweep({ named: w.custodians });
      const r = await asOwner(
        ctx.db,
        sql<{ status: string; members: number; shares: number }>`
          select status,
            (select count(*)::int from app.escrow_members where user_id = ${w.ann}) as members,
            (select count(*)::int from app.escrow_shares where user_id = ${w.ann}) as shares
          from app.escrow_requests where id = ${req}`,
      );
      expect(r.rows).toEqual([{ status: "cancelled", members: 0, shares: 0 }]);
    });

    it("the sweep with codes cancels every open request and clears its answers", async () => {
      const w = await world();
      await split(w);
      const req = await open(w);
      await release(w.cal, req);
      await as(w.cal, (trx) => storeResealed(trx, req, w.cal, randomBytes(93)));
      await sweep({ mode: "codes", named: w.custodians });
      const r = await asOwner(
        ctx.db,
        sql<{ status: string; closed: boolean; resealed: boolean }>`
          select q.status, q.closed_at is not null as closed,
            rl.resealed is not null as resealed
          from app.escrow_requests q join app.escrow_releases rl on rl.request_id = q.id
          where q.id = ${req}`,
      );
      expect(r.rows).toEqual([
        { status: "cancelled", closed: true, resealed: false },
      ]);
    });

    /** Cal's release of a request of ann's, made while `change` holds ann's lock and committed after it waited. */
    async function releaseAfterWait(
      change: (trx: Tx, w: World, req: string) => Promise<unknown>,
    ) {
      const w = await world();
      await split(w);
      const req = await open(w);
      let letGo = () => {};
      const held = new Promise<void>((r) => {
        letGo = r;
      });
      let locked = () => {};
      const hasLock = new Promise<void>((r) => {
        locked = r;
      });
      const holder = withOwnerTx(ctx.db, async (trx) => {
        await sql`select pg_advisory_xact_lock(7301016, hashtext(${w.ann}))`.execute(
          trx,
        );
        await change(trx, w, req);
        locked();
        await held;
      });
      await hasLock;
      const releasing = release(w.cal, req).then(
        () => "released",
        (e) => e,
      );
      // Until the release is waiting on a personal lock in this database: pg_locks lists every database's.
      for (let i = 0; ; i++) {
        const waiting = await asOwner(
          ctx.db,
          sql`select 1 from pg_locks where locktype = 'advisory' and not granted and classid = 7301016
              and database = (select oid from pg_database where datname = current_database())`,
        );
        if (waiting.rows.length > 0) break;
        if (i > 200) throw new Error("the release never waited");
        await new Promise((r) => setTimeout(r, 10));
      }
      letGo();
      await holder;
      return { result: await releasing, req };
    }

    it("a release that waited for the person's lock tests the custodian again", async (t) => {
      // PGlite has one connection, so a second transaction cannot wait behind the first.
      if (ctx.config.engine !== "postgres") t.skip();
      const { result } = await releaseAfterWait((trx, w) =>
        sql`update app.escrow_custodians set pinned = false where user_id = ${w.cal}`.execute(
          trx,
        ),
      );
      expect(result).toBeInstanceOf(EscrowNotAllowedError);
    });

    it("a release that waited while the person unlocked is refused", async (t) => {
      if (ctx.config.engine !== "postgres") t.skip();
      const { result, req } = await releaseAfterWait((trx, _, id) =>
        sql`update app.escrow_requests set status = 'cancelled', closed_at = now() where id = ${id}`.execute(
          trx,
        ),
      );
      expect(result).toBeInstanceOf(EscrowRequestClosedError);
      const rows = await asOwner(
        ctx.db,
        sql<{
          n: number;
        }>`select count(*)::int as n from app.escrow_releases where request_id = ${req}`,
      );
      expect(rows.rows[0]?.n).toBe(0);
    });

    it("the owner role reads a user's role and not their email", async () => {
      await expect(
        asOwner(ctx.db, sql`select email from auth."user"`),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asOwner(ctx.db, sql`select role from auth."user"`),
      ).resolves.toBeDefined();
    });

    it("the migration runs on a database that already holds notes and keys", async () => {
      const superUrl = testEnv("TEST_PG_URL");
      const pg =
        ctx.config.engine === "postgres" && superUrl
          ? await createTestDatabase(superUrl)
          : undefined;
      const config: Config = pg
        ? { ...ctx.config, ...pg.config }
        : { ...ctx.config, pgliteDir: `memory://${randomUUID()}` };
      // On PGlite, opened first so migrate shares the in-memory instance.
      const db = pg === undefined ? await openDatabase(config) : undefined;
      try {
        const opts = { authMigrations: stubAuthTables };
        await migrate(config, { ...opts, until: "0008_revision_client" });
        const older = db ?? (await openDatabase(config));
        const before = await asOwner(
          older,
          sql`select 1 from pg_tables where schemaname = 'app' and tablename = 'escrow_members'`,
        );
        expect(before.rows).toEqual([]);
        const deks = new Map<string, Buffer>();
        for (const userId of ["uma", "ola"]) {
          const dek = randomBytes(32);
          deks.set(userId, dek);
          await withUser(older, userId, async (trx) =>
            saveUserKey(trx, pepper, userId, {
              clientWrappedDek: randomBytes(60),
              kdfSalt: randomBytes(16),
              kdfParams: { memoryKiB: 65_536, iterations: 3, parallelism: 1 },
              ...(await sealVerifier(dek)),
              recovery: Array.from({ length: 8 }, () => ({
                wrappedDek: randomBytes(60),
                proofHash: randomBytes(32),
              })),
            }),
          );
          const note = randomUUID();
          await asOwner(
            older,
            sql`insert into app.notes (id, scope, owner_id, tier, head_revision)
                values (${note}, 'personal', ${userId}, 'standard', 1)`,
          );
          await asOwner(
            older,
            sql`insert into app.note_revisions (note_id, revision, author_id, ciphertext, nonce, size)
                values (${note}, 1, ${userId}, ${randomBytes(40)}, ${randomBytes(12)}, 40)`,
          );
        }
        if (db === undefined) await older.close();
        await migrate(config, opts);
        const after = db ?? (await openDatabase(config));
        try {
          for (const [userId, dek] of deks) {
            expect(
              await withUser(after, userId, async (trx) => [
                await checkDek(trx, userId, dek),
                (await loadKeyMaterial(trx, pepper, userId)) !== null,
                (
                  await sql`select 1 from app.notes where owner_id = ${userId}`.execute(
                    trx,
                  )
                ).rows.length,
              ]),
            ).toEqual([true, true, 1]);
          }
          const tables = await asOwner(
            after,
            sql`select 1 from pg_tables where schemaname = 'app' and tablename like 'escrow_%'`,
          );
          expect(tables.rows).toHaveLength(5);
        } finally {
          if (db === undefined) await after.close();
        }
      } finally {
        await db?.close();
        await pg?.drop();
      }
    }, 60_000);
  },
  { authMigrations: stubAuthTables },
);
