import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { asOwner, sql, testEnv } from "@aios/core/testing";
import { describe, expect, it } from "vitest";
import {
  forEachServerEngine,
  personalSetupBody,
  signIn,
  unlockAs,
} from "../testing/kit.js";

const C = {
  path: "CANARYPATH7f3a.md",
  title: "CANARYTITLE7f3a",
  tag: "CANARYTAG7f3a",
  body: "CANARYBODY7f3a links to [[CANARYLINK7f3a]]",
};
const SHARED = "CONTROLSHARED9b2c";
// The server never takes a passphrase. A careless client sends one anyway, below.
const PASSPHRASE = "CANARYPASSPHRASE7f3a";

const b64 = (b: Buffer) => b.toString("base64");
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest();
const codeOf = async (r: Response) =>
  ((await r.json()) as { error?: { code: string } }).error?.code;

// pg_dump needs a real server, so this runs on PostgreSQL only.
describe.skipIf(!testEnv("TEST_PG_URL"))("leak canary (PostgreSQL only)", () =>
  forEachServerEngine("leak canary", (get) => {
    it("no personal plaintext, key, proof or client wrap reaches the dump or the log", async (t) => {
      const kit = get();
      if (kit.deps.config.engine !== "postgres") t.skip();
      const { alice } = kit.users;
      const answer = async (
        user: { headers: Headers },
        method: string,
        path: string,
        body: object,
      ) => {
        const r = await kit.request(user, method, path, body);
        return [r.status, await codeOf(r)];
      };

      const dek = randomBytes(32);
      const proofs = Array.from({ length: 8 }, () => randomBytes(32));
      const recoveryFor = (ps: Buffer[]) =>
        ps.map((p) => ({
          wrappedDek: b64(randomBytes(60)),
          proofHash: b64(sha256(p)),
        }));
      const setup = {
        ...(await personalSetupBody(dek)),
        recovery: recoveryFor(proofs),
      };
      const setupDone = await kit.request(
        alice,
        "POST",
        "/api/personal/setup",
        setup,
      );
      expect(setupDone.status).toBe(204);
      await unlockAs(kit, alice, dek);

      const created = await kit.request(alice, "POST", "/api/notes", {
        scope: "personal",
        path: C.path,
        title: C.title,
        tags: [C.tag],
        body: C.body,
      });
      expect(created.status).toBe(201);
      const id = ((await created.json()) as { id: string }).id;
      for (const base of [1, 2]) {
        const saved = await kit.request(alice, "PUT", `/api/notes/${id}`, {
          baseRevision: base,
          body: `${C.body} ${base}`,
        });
        expect(saved.status).toBe(200);
      }
      const found = await kit.request(alice, "POST", "/api/search", {
        q: C.title,
      });
      expect(found.status).toBe(200);
      expect(await found.text()).toContain(id);
      const shared = await kit.request(alice, "POST", "/api/notes", {
        scope: "org",
        path: "canary-control.md",
        title: "Control",
        body: SHARED,
      });
      expect(shared.status).toBe(201);

      // Each error path while unlocked, with canary text or key material in the request.
      const wrongKey = randomBytes(32);
      const wrongProof = randomBytes(32);
      const newDek = randomBytes(32);
      const passphraseWrap = randomBytes(60);
      const rotate = {
        ...(await personalSetupBody(newDek)),
        dek: b64(dek),
        newDek: b64(newDek),
        body: C.body,
      };
      const replacement = recoveryFor(
        Array.from({ length: 8 }, () => randomBytes(32)),
      );
      expect(
        await answer(alice, "PUT", `/api/notes/${id}`, {
          baseRevision: 1,
          body: C.body,
        }),
      ).toEqual([409, "STALE_REVISION"]);
      expect(
        await answer(alice, "POST", "/api/notes", {
          scope: "personal",
          path: "big.md",
          title: C.title,
          body: `${C.body}${"a".repeat(1_048_577)}`,
        }),
      ).toEqual([413, "NOTE_TOO_LARGE"]);
      expect(
        await answer(alice, "POST", "/api/notes", {
          scope: "personal",
          path: `../${C.path}`,
          title: C.title,
          body: C.body,
        }),
      ).toEqual([400, "INVALID_PATH"]);
      const second = {
        headers: await signIn(kit, alice.email, alice.password),
      };
      expect(
        await answer(second, "POST", "/api/notes", {
          scope: "personal",
          path: "second.md",
          title: C.title,
          body: C.body,
        }),
      ).toEqual([423, "PERSONAL_LOCKED"]);
      expect(
        await answer(second, "POST", "/api/personal/unlock", {
          dek: b64(wrongKey),
          body: C.body,
        }),
      ).toEqual([401, "WRONG_KEY"]);
      expect(
        await answer(alice, "POST", "/api/personal/passphrase", {
          dek: b64(wrongKey),
          clientWrappedDek: b64(passphraseWrap),
          kdfSalt: b64(randomBytes(16)),
          kdfParams: { memoryKiB: 19_456, iterations: 2, parallelism: 1 },
          passphrase: PASSPHRASE,
          body: C.body,
        }),
      ).toEqual([401, "WRONG_KEY"]);
      // A revision that does not open, as the rotate tests build one, so the rotation fails.
      await asOwner(
        kit.deps.db,
        sql`
          with n as (
            insert into app.notes (id, scope, owner_id, tier, head_revision)
            values ('ffffffff-ffff-4fff-bfff-ffffffffffff', 'personal', ${alice.id}, 'standard', 1)
            returning id)
          insert into app.note_revisions (note_id, revision, author_id, ciphertext, nonce, size)
          select id, 1, ${alice.id}, ${randomBytes(40)}, ${randomBytes(12)}, 40 from n`,
      );
      expect(
        await answer(alice, "POST", "/api/personal/rotate", rotate),
      ).toEqual([500, "DECRYPT_FAILED"]);
      expect(
        await answer(alice, "POST", "/api/personal/recovery/0", {
          proof: b64(wrongProof),
          body: C.body,
        }),
      ).toEqual([401, "RECOVERY_INVALID"]);
      expect(
        await answer(alice, "POST", "/api/personal/recovery", {
          dek: b64(wrongKey),
          recovery: replacement,
          body: C.body,
        }),
      ).toEqual([401, "WRONG_KEY"]);

      // As the superuser, on this test's database: aios_owner cannot read
      // Better Auth's tables, and a backup holds them too.
      const dumpUrl = new URL(testEnv("TEST_PG_URL") as string);
      dumpUrl.pathname = new URL(
        kit.deps.config.migrateDatabaseUrl as string,
      ).pathname;
      expect(execFileSync("pg_dump", ["--version"]).toString()).toMatch(
        / 18\.\d+/,
      );
      const dump = execFileSync("pg_dump", [
        "--data-only",
        "--inserts",
        dumpUrl.toString(),
      ]).toString("latin1");
      const log = kit.log.text();
      // Positive control: the dump is real and readable.
      expect(dump).toContain(SHARED);
      for (const s of [
        ...Object.values(C).flatMap((v) => v.match(/CANARY\w+/g) ?? []),
        PASSPHRASE,
      ]) {
        expect(dump).not.toContain(s);
        expect(log).not.toContain(s);
      }
      const fromB64 = (s: string) => Buffer.from(s, "base64");
      const secrets = [
        dek,
        wrongKey,
        newDek,
        ...proofs,
        wrongProof,
        fromB64(setup.clientWrappedDek),
        ...setup.recovery.map((r) => fromB64(r.wrappedDek)),
        passphraseWrap,
        fromB64(rotate.clientWrappedDek),
        ...rotate.recovery.map((r) => fromB64(r.wrappedDek)),
        ...replacement.map((r) => fromB64(r.wrappedDek)),
      ];
      for (const k of secrets) {
        for (const enc of ["hex", "base64", "base64url"] as const) {
          expect(dump).not.toContain(k.toString(enc));
          expect(log).not.toContain(k.toString(enc));
        }
      }
    }, 30_000);
  }),
);
