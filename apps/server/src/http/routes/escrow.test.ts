import { randomBytes, randomUUID } from "node:crypto";
import {
  type Config,
  fingerprintOf,
  openRequest,
  releaseShare,
  requestContext,
  type SamlProvider,
  sweepEscrow,
  withSystem,
  withUser,
} from "@aios/core";
import { asOwner, sql } from "@aios/core/testing";
import { expect, it, vi } from "vitest";
import { syncEscrow } from "../../escrow/startup.js";
import { type EscrowView, FINGERPRINT_CHARS } from "../../escrow/state.js";
import {
  auditRows,
  findUser,
  forEachServerEngine,
  type Kit,
  newMember,
  personalSetupBody,
  setupPersonal,
  signIn,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../../testing/kit.js";
import { startMockSaml } from "../../testing/mock-saml.js";

// A test here makes up to five members, each a password hash: about 3.5 s on
// CI's two cores, and past the 5 s default when other suites share them.
vi.setConfig({ testTimeout: 60_000 });

const TOKENS = ["4".repeat(64)];
const saml = startMockSaml();

const samlProvider: SamlProvider = {
  id: "idp",
  label: "idp",
  domains: ["example.com"],
  join: "auto",
  defaultRole: "member",
  trusted: true,
  entityId: saml.entityId,
  ssoUrl: saml.ssoUrl,
  certificates: [saml.certificate],
  emailAttribute: "email",
  nameAttribute: "displayName",
};

const ESCROW: Config["recovery"] = {
  mode: "escrow",
  modeSet: true,
  threshold: 2,
  custodians: [],
};

type Signed = Pick<TestUser, "headers">;
/** A member with a custodian key the test holds. */
type Custodian = TestUser & { key: Buffer };
/** A member with a personal space. */
type Person = TestUser & { dek: Buffer };

const b64 = (b: Buffer) => b.toString("base64");
const fp = (key: Buffer) => fingerprintOf(key, FINGERPRINT_CHARS);

const codeOf = async (r: Response) =>
  ((await r.json()) as { error?: { code: string } }).error?.code;

forEachServerEngine(
  "escrow routes",
  (get) => {
    const postKey = (kit: Kit, user: Signed, key: Buffer) =>
      kit.request(user, "POST", "/api/custodian/key", { publicKey: b64(key) });

    const custodian = async (kit: Kit): Promise<Custodian> => {
      const user = await newMember(kit, "member");
      const key = randomBytes(32);
      expect((await postKey(kit, user, key)).status).toBe(204);
      return { ...user, key };
    };

    const person = async (kit: Kit): Promise<Person> => {
      const user = await newMember(kit, "member");
      // Under codes, so the set-up neither joins nor refuses.
      const settings = kit.deps.config.recovery;
      kit.deps.config.recovery = { ...settings, mode: "codes" };
      try {
        return { ...user, ...(await setupPersonal(kit, user)) };
      } finally {
        kit.deps.config.recovery = settings;
      }
    };

    /** Names each custodian's `key` in the settings and runs the start-up sync. */
    const named = async (kit: Kit, ...people: Custodian[]) => {
      kit.deps.config.recovery = {
        ...ESCROW,
        custodians: people.map((p) => ({
          userId: p.id,
          fingerprint: fp(p.key),
        })),
      };
      await syncEscrow(kit.deps);
    };

    const view = async (kit: Kit, user: Signed) => {
      const r = await kit.request(user, "GET", "/api/personal/escrow");
      expect(r.status).toBe(200);
      return (await r.json()) as EscrowView & { requests: unknown[] };
    };

    const sharesFor = (v: EscrowView) =>
      v.keys.map((k) => ({
        custodianId: k.userId,
        sealed: b64(randomBytes(93)),
      }));

    const join = (
      kit: Kit,
      p: Person,
      v: EscrowView,
      shares = sharesFor(v),
      dek = p.dek,
    ) =>
      kit.request(p, "POST", "/api/personal/escrow/join", {
        dek: b64(dek),
        listHash: v.listHash,
        shares,
      });

    const refuse = (kit: Kit, p: Person, dek = p.dek) =>
      kit.request(p, "POST", "/api/personal/escrow/refuse", { dek: b64(dek) });

    /** Joins `p` and returns the shares sent. */
    const joined = async (kit: Kit, p: Person) => {
      const v = await view(kit, p);
      const shares = sharesFor(v);
      const r = await join(kit, p, v, shares);
      expect(r.status).toBe(204);
      return shares;
    };

    /** An administrator resets `user`'s password, and the test takes the account over with a new one. */
    const takenOver = async (kit: Kit, user: TestUser): Promise<Signed> => {
      const reset = await kit.request(
        kit.users.admin,
        "POST",
        `/api/admin/users/${user.id}/reset-password`,
      );
      expect(reset.status).toBe(200);
      const { temporaryPassword } = (await reset.json()) as {
        temporaryPassword: string;
      };
      const signedIn = {
        headers: await signIn(kit, user.email, temporaryPassword),
      };
      const changed = await kit.request(
        signedIn,
        "POST",
        "/api/auth/change-password",
        {
          currentPassword: temporaryPassword,
          newPassword: "taken-over-password-1",
        },
      );
      expect(changed.status).toBe(200);
      return {
        headers: new Headers({
          cookie: changed.headers
            .getSetCookie()
            .map((c) => c.split(";")[0])
            .join("; "),
        }),
      };
    };

    const ask = (kit: Kit, user: Signed, recipientKey = randomBytes(32)) =>
      kit.request(user, "POST", "/api/personal/escrow/requests", {
        id: randomUUID(),
        recipientKey: b64(recipientKey),
      });

    /** Opens a request for `user` and returns its id. */
    const asked = async (
      kit: Kit,
      user: Signed,
      recipientKey = randomBytes(32),
    ) => {
      const r = await ask(kit, user, recipientKey);
      expect(r.status).toBe(201);
      return ((await r.json()) as { id: string }).id;
    };

    const release = (kit: Kit, user: Signed, id: string) =>
      kit.request(user, "POST", `/api/custodian/requests/${id}/release`);

    const answer = (kit: Kit, user: Signed, id: string, resealed: Buffer) =>
      kit.request(user, "PUT", `/api/custodian/requests/${id}/release`, {
        resealed: b64(resealed),
      });

    type OpenRequest = {
      id: string;
      releases: {
        custodianId: string;
        name: string | null;
        releasedAt: string;
        resealed: string | null;
      }[];
    };
    const openOf = (kit: Kit, user: Signed) =>
      kit.request(user, "GET", "/api/personal/escrow/requests/open");

    const releaseRows = async (kit: Kit, requestId: string) =>
      (
        await asOwner(
          kit.deps.db,
          sql<{ n: number }>`
            select count(*)::int as n from app.escrow_releases
            where request_id = ${requestId}`,
        )
      ).rows[0]?.n;

    const unlock = (kit: Kit, user: Signed, dek: Buffer) =>
      kit.request(user, "POST", "/api/personal/unlock", { dek: b64(dek) });

    const notice = async (kit: Kit, user: Signed) =>
      (
        (await (await kit.request(user, "GET", "/api/me")).json()) as {
          escrowNotice: boolean;
        }
      ).escrowNotice;

    /** ann joined with cal, dee and eli. */
    const recovery = async (kit: Kit) => {
      const [cal, dee, eli] = [
        await custodian(kit),
        await custodian(kit),
        await custodian(kit),
      ];
      await named(kit, cal, dee, eli);
      const ann = await person(kit);
      const shares = await joined(kit, ann);
      return { cal, dee, eli, ann, shares };
    };

    const me = async (kit: Kit, user: Signed) =>
      (await (await kit.request(user, "GET", "/api/me")).json()) as {
        isCustodian: boolean;
      };

    const rotate = async (
      kit: Kit,
      p: Person,
      escrow?: { listHash: string | null; shares: unknown[] },
    ) => {
      const newDek = randomBytes(32);
      const r = await kit.request(p, "POST", "/api/personal/rotate", {
        dek: b64(p.dek),
        newDek: b64(newDek),
        ...(await personalSetupBody(newDek)),
        ...(escrow !== undefined && { escrow }),
      });
      return { r, newDek };
    };

    const custodianKey = async (kit: Kit, user: Signed) =>
      (await (await kit.request(user, "GET", "/api/custodian/key")).json()) as {
        keyFingerprint: string | null;
        pendingFingerprint: string | null;
        current: boolean;
        eligible: boolean;
      };

    it("a key nobody named makes no custodian", async () => {
      const kit = get();
      await named(kit);
      const cal = await custodian(kit);
      const ann = await person(kit);
      expect(await custodianKey(kit, cal)).toEqual({
        userId: cal.id,
        keyFingerprint: null,
        pendingFingerprint: fp(cal.key),
        current: false,
        eligible: true,
      });
      expect((await view(kit, ann)).custodians).toEqual([]);
      expect((await me(kit, cal)).isCustodian).toBe(false);
    });

    it("escrow is active for a member once two named keys match", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      const v = await view(kit, ann);
      expect(v.active).toBe(true);
      expect(v.keys.map((k) => k.userId)).toEqual([cal.id, dee.id]);
      expect(v.keys[0]?.publicKey).toBe(b64(cal.key));
      expect(v.listHash).toMatch(/^[0-9a-f]{64}$/);
      expect(v.custodians.map((c) => c.keyFingerprint)).toEqual([
        fp(cal.key),
        fp(dee.key),
      ]);
      expect((await me(kit, cal)).isCustodian).toBe(true);
    });

    it("with exactly threshold custodians, a custodian sets up with codes only and is not prompted", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const v = await view(kit, cal);
      expect(v.active).toBe(false);
      expect(v.keys.map((k) => k.userId)).toEqual([dee.id]);
      expect(v.listHash).toBeNull();
      // setupPersonal sends no escrow and throws on anything but 204.
      await setupPersonal(kit, cal);
    });

    it("a custodian and a plain member see the same list hash, and a custodian's keys leave their own out", async () => {
      const kit = get();
      const [cal, dee, eli] = [
        await custodian(kit),
        await custodian(kit),
        await custodian(kit),
      ];
      await named(kit, cal, dee, eli);
      const ann = await person(kit);
      const forAnn = await view(kit, ann);
      const forCal = await view(kit, cal);
      expect(forCal.active).toBe(true);
      expect(forCal.listHash).toBe(forAnn.listHash);
      expect(forCal.keys.map((k) => k.userId)).toEqual([dee.id, eli.id]);
      expect(forAnn.keys.map((k) => k.userId)).toEqual([
        cal.id,
        dee.id,
        eli.id,
      ]);
    });

    it("a named key with the wrong fingerprint is not used, and deletes nothing", async () => {
      const kit = get();
      const [cal, dee, eli] = [
        await custodian(kit),
        await custodian(kit),
        await custodian(kit),
      ];
      await named(kit, cal, dee, eli);
      const ann = await person(kit);
      await joined(kit, ann);
      await named(kit, cal, dee, { ...eli, key: dee.key });
      const v = await view(kit, ann);
      expect(v.custodians.map((c) => c.userId)).toEqual([cal.id, dee.id]);
      expect(v.me).toMatchObject({ shares: 3, usable: 2 });
    });

    it("a key changed in the database while pinned is not offered and releases nothing", async () => {
      const kit = get();
      const [cal, dee, eli] = [
        await custodian(kit),
        await custodian(kit),
        await custodian(kit),
      ];
      await named(kit, cal, dee, eli);
      const ann = await person(kit);
      const bob = await person(kit);
      await joined(kit, bob);
      const id = await asked(kit, bob);
      await asOwner(
        kit.deps.db,
        sql`update app.escrow_custodians set public_key = ${randomBytes(32)} where user_id = ${cal.id}`,
      );
      const v = await view(kit, ann);
      expect(v.custodians.map((c) => c.userId)).toEqual([dee.id, eli.id]);
      expect(v.keys.map((k) => k.userId)).toEqual([dee.id, eli.id]);
      const shares = [cal, dee, eli].map((c) => ({
        custodianId: c.id,
        sealed: b64(randomBytes(93)),
      }));
      const r = await join(kit, ann, v, shares);
      expect([r.status, await codeOf(r)]).toEqual([422, "ESCROW_SHARES"]);
      expect((await view(kit, ann)).me.shares).toBe(0);
      expect((await me(kit, cal)).isCustodian).toBe(false);
      expect((await custodianKey(kit, cal)).current).toBe(false);
      // The database still holds the row pinned: only the server's check refuses.
      expect((await release(kit, cal, id)).status).toBe(404);
      expect(await releaseRows(kit, id)).toBe(0);
    });

    it("the application role cannot pin anyone by calling the sweep", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const fay = await custodian(kit);
      await withSystem(kit.deps.db, (trx) =>
        sweepEscrow(trx, {
          mode: "escrow",
          named: [cal.id, dee.id, fay.id],
          promote: [fay.id],
          pinned: [cal.id, dee.id, fay.id],
        }),
      );
      const ann = await person(kit);
      for (const user of [ann, cal, dee, fay]) {
        const v = await view(kit, user);
        expect(v.custodians.map((c) => c.userId)).not.toContain(fay.id);
        expect(v.keys.map((k) => k.userId)).not.toContain(fay.id);
      }
      expect((await me(kit, fay)).isCustodian).toBe(false);
    });

    it("an administrator who signs in as a custodian changes nothing", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      await joined(kit, ann);
      const before = await view(kit, ann);

      const taken = await takenOver(kit, cal);
      const other = randomBytes(32);
      expect((await postKey(kit, taken, other)).status).toBe(204);
      expect(await custodianKey(kit, taken)).toMatchObject({
        keyFingerprint: fp(cal.key),
        pendingFingerprint: fp(other),
        current: true,
      });
      expect((await view(kit, ann)).me).toEqual(before.me);

      await syncEscrow(kit.deps);
      expect(await view(kit, ann)).toEqual(before);
      expect((await custodianKey(kit, taken)).pendingFingerprint).toBe(
        fp(other),
      );
    });

    it("a pending key comes into use when the settings name it", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      await joined(kit, ann);
      expect((await view(kit, ann)).me.current).toBe(true);
      const newKey = randomBytes(32);
      expect((await postKey(kit, cal, newKey)).status).toBe(204);
      const before = (await storedAuditRows(kit, "escrow.custodian-enrolled"))
        .length;
      await named(kit, { ...cal, key: newKey }, dee);
      const rows = (
        await storedAuditRows(kit, "escrow.custodian-enrolled")
      ).slice(before);
      expect(rows).toEqual([
        { actorId: null, subjectId: cal.id, data: { promoted: true } },
      ]);
      expect(await custodianKey(kit, cal)).toMatchObject({
        keyFingerprint: fp(newKey),
        pendingFingerprint: null,
        current: true,
      });
      expect((await view(kit, ann)).me.current).toBe(false);
    });

    it("an administrator cannot make a key", async () => {
      const kit = get();
      for (const user of [
        kit.users.owner,
        kit.users.admin,
        await newMember(kit, "member", true),
      ]) {
        const r = await postKey(kit, user, randomBytes(32));
        expect([r.status, await codeOf(r)]).toEqual([403, "ADMIN_CUSTODIAN"]);
        expect((await custodianKey(kit, user)).eligible).toBe(false);
      }
    });

    it("a custodian raised to administrator leaves the list", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      await (await kit.auth.$context).adapter.update({
        model: "member",
        where: [{ field: "userId", value: cal.id }],
        update: { role: "admin" },
      });
      const v = await view(kit, ann);
      expect(v.custodians.map((c) => c.userId)).toEqual([dee.id]);
      expect(v.active).toBe(false);
      expect((await me(kit, cal)).isCustodian).toBe(false);
    });

    it("making a key mails the person", async () => {
      const kit = get();
      const before = kit.mail.sent.length;
      const cal = await custodian(kit);
      expect(kit.mail.sent.slice(before)).toEqual([
        {
          to: cal.email,
          subject: "A custodian key was made for your account",
          text: "If this was not you, tell whoever runs this server. The key is not used until they name it, and your present key keeps working.",
        },
      ]);
    });

    it("a fourth key in a day is refused", async () => {
      const kit = get();
      const cal = await custodian(kit);
      expect((await postKey(kit, cal, randomBytes(32))).status).toBe(204);
      expect((await postKey(kit, cal, randomBytes(32))).status).toBe(204);
      const r = await postKey(kit, cal, randomBytes(32));
      expect([r.status, await codeOf(r)]).toEqual([429, "TOO_MANY_REQUESTS"]);
    });

    it("joining needs the right key", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      const wrong = randomBytes(32);
      const r = await join(kit, ann, await view(kit, ann), undefined, wrong);
      const unlock = await kit.request(ann, "POST", "/api/personal/unlock", {
        dek: b64(wrong),
      });
      expect([r.status, await codeOf(r)]).toEqual([
        unlock.status,
        await codeOf(unlock),
      ]);
      expect(r.status).toBe(401);
      expect((await view(kit, ann)).me.shares).toBe(0);
    });

    it("joining under an old list is refused", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      const old = await view(kit, ann);
      // After the first sync, which removes a key nobody named.
      const eli = await custodian(kit);
      await named(kit, cal, dee, eli);
      const r = await join(kit, ann, old);
      expect([r.status, await codeOf(r)]).toEqual([409, "ESCROW_LIST_CHANGED"]);
      expect((await view(kit, ann)).me.shares).toBe(0);
    });

    it("joining needs a share for every custodian offered", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      const v = await view(kit, ann);
      expect(v.keys).toHaveLength(2);
      const r = await join(kit, ann, v, sharesFor(v).slice(0, 1));
      expect([r.status, await codeOf(r)]).toEqual([422, "ESCROW_SHARES"]);
      const twice = sharesFor(v).map((s) => ({
        ...s,
        custodianId: cal.id,
      }));
      expect((await join(kit, ann, v, twice)).status).toBe(422);
      expect((await view(kit, ann)).me.shares).toBe(0);
    });

    it("joining is refused while escrow is not active", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal);
      const ann = await person(kit);
      const v = await view(kit, ann);
      expect(v.listHash).toBeNull();
      const r = await join(kit, ann, { ...v, listHash: "0".repeat(64) }, [
        { custodianId: cal.id, sealed: b64(randomBytes(93)) },
        { custodianId: dee.id, sealed: b64(randomBytes(93)) },
      ]);
      expect([r.status, await codeOf(r)]).toEqual([409, "ESCROW_NOT_ACTIVE"]);
    });

    it("set-up while escrow is active needs shares", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await newMember(kit, "member");
      const v = await view(kit, ann);
      const dek = randomBytes(32);
      const body = await personalSetupBody(dek);
      const bare = await kit.request(ann, "POST", "/api/personal/setup", body);
      expect([bare.status, await codeOf(bare)]).toEqual([
        422,
        "ESCROW_REQUIRED",
      ]);
      const r = await kit.request(ann, "POST", "/api/personal/setup", {
        ...body,
        escrow: { listHash: v.listHash, shares: sharesFor(v) },
      });
      expect(r.status).toBe(204);
      expect((await view(kit, ann)).me).toMatchObject({
        decision: "accepted",
        current: true,
        shares: 2,
      });
      expect(
        (await storedAuditRows(kit, "escrow.joined")).filter(
          (a) => a.subjectId === ann.id,
        ),
      ).toEqual([
        { actorId: ann.id, subjectId: ann.id, data: { custodians: 2 } },
      ]);
      await unlockAs(kit, ann, dek);
    });

    it("set-up before escrow is active makes codes only", async () => {
      const kit = get();
      const cal = await custodian(kit);
      await named(kit, cal);
      const ann = await person(kit);
      expect((await view(kit, ann)).me.decision).toBeNull();
    });

    it("a person who holds no shares may refuse, and one who holds shares may not", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      expect((await refuse(kit, ann)).status).toBe(204);
      expect((await view(kit, ann)).me.decision).toBe("refused");
      const bob = await person(kit);
      await joined(kit, bob);
      const r = await refuse(kit, bob);
      expect([r.status, await codeOf(r)]).toEqual([
        409,
        "ESCROW_ALREADY_JOINED",
      ]);
      expect((await view(kit, bob)).me).toMatchObject({
        decision: "accepted",
        shares: 2,
      });
    });

    it("a rotation carries new shares", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      await joined(kit, ann);
      const v = await view(kit, ann);
      const shares = sharesFor(v);
      const { r } = await rotate(kit, ann, { listHash: v.listHash, shares });
      expect(r.status).toBe(204);
      const id = randomUUID();
      await withUser(kit.deps.db, ann.id, (trx) =>
        openRequest(trx, ann.id, id, randomBytes(32)),
      );
      const released = await withUser(kit.deps.db, cal.id, (trx) =>
        releaseShare(trx, kit.deps.config.personalKeyPepper, id, cal.id),
      );
      expect(b64(released.sealed)).toBe(
        shares.find((s) => s.custodianId === cal.id)?.sealed,
      );
    });

    it("a person who joined cannot rotate without shares while escrow is active", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      await joined(kit, ann);
      const { r } = await rotate(kit, ann);
      expect([r.status, await codeOf(r)]).toEqual([422, "ESCROW_REQUIRED"]);
      await unlockAs(kit, ann, ann.dek);
      expect((await view(kit, ann)).me).toMatchObject({
        current: true,
        shares: 2,
      });
    });

    it("a rotation by a person who refused takes no shares", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      expect((await refuse(kit, ann)).status).toBe(204);
      const v = await view(kit, ann);
      const taking = await rotate(kit, ann, {
        listHash: v.listHash,
        shares: sharesFor(v),
      });
      expect([taking.r.status, await codeOf(taking.r)]).toEqual([
        409,
        "ESCROW_NOT_JOINED",
      ]);
      const { r } = await rotate(kit, ann);
      expect(r.status).toBe(204);
      expect((await view(kit, ann)).me).toMatchObject({
        decision: "refused",
        shares: 0,
      });
    });

    it("a rotation by a person who has not decided takes no shares", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      const v = await view(kit, ann);
      expect(v.me.decision).toBeNull();
      const { r } = await rotate(kit, ann, {
        listHash: v.listHash,
        shares: sharesFor(v),
      });
      expect([r.status, await codeOf(r)]).toEqual([409, "ESCROW_NOT_JOINED"]);
      expect((await view(kit, ann)).me).toMatchObject({
        decision: null,
        shares: 0,
      });
    });

    it("a rotation while escrow is not active for the person deletes their shares", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      await joined(kit, ann);
      kit.deps.config.recovery = { ...kit.deps.config.recovery, mode: "codes" };
      try {
        const { r } = await rotate(kit, ann);
        expect(r.status).toBe(204);
      } finally {
        kit.deps.config.recovery = {
          ...kit.deps.config.recovery,
          mode: "escrow",
        };
      }
      expect((await view(kit, ann)).me).toMatchObject({
        decision: "accepted",
        shares: 0,
        current: false,
      });
    });

    const leftRows = async (kit: Kit, userId: string) =>
      (
        await asOwner(
          kit.deps.db,
          sql<{ shares: number; members: number; open: number }>`
            select
              (select count(*)::int from app.escrow_shares where user_id = ${userId}) as shares,
              (select count(*)::int from app.escrow_members where user_id = ${userId}) as members,
              (select count(*)::int from app.escrow_requests
                where user_id = ${userId} and status = 'open') as open`,
        )
      ).rows[0];

    const joinedWithRequest = async (kit: Kit) => {
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      await joined(kit, ann);
      await withUser(kit.deps.db, ann.id, (trx) =>
        openRequest(trx, ann.id, randomUUID(), randomBytes(32)),
      );
      expect(await leftRows(kit, ann.id)).toEqual({
        shares: 2,
        members: 1,
        open: 1,
      });
      return ann;
    };

    it("a removed member's shares are deleted and their request is cancelled", async () => {
      const kit = get();
      const ann = await joinedWithRequest(kit);
      const r = await kit.request(
        kit.users.admin,
        "DELETE",
        `/api/admin/members/${ann.id}`,
      );
      expect(r.status).toBe(204);
      expect(await leftRows(kit, ann.id)).toEqual({
        shares: 0,
        members: 0,
        open: 0,
      });
    });

    it("a person the directory deactivates loses their shares", async () => {
      const kit = get();
      const ann = await joinedWithRequest(kit);
      const directory = (method: string, path: string, body: unknown) =>
        kit.app.request(
          `${kit.deps.config.publicUrl}/api/auth/scim/v2${path}`,
          {
            method,
            headers: {
              authorization: `Bearer ${TOKENS[0]}`,
              "content-type": "application/scim+json",
            },
            body: JSON.stringify(body),
          },
        );
      const pushed = await directory("POST", "/Users", {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
        userName: ann.email,
        externalId: `x-${ann.id}`,
        emails: [{ value: ann.email, primary: true }],
        active: true,
      });
      expect(pushed.status).toBe(201);
      const { id } = (await pushed.json()) as { id: string };
      const off = await directory("PATCH", `/Users/${id}`, {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
        Operations: [{ op: "replace", value: { active: false } }],
      });
      expect(off.status).toBe(200);
      expect(await leftRows(kit, ann.id)).toEqual({
        shares: 0,
        members: 0,
        open: 0,
      });
    });

    it("a restart without a custodian removes them, deletes their shares, and asks everyone again", async () => {
      const kit = get();
      const [cal, dee, eli] = [
        await custodian(kit),
        await custodian(kit),
        await custodian(kit),
      ];
      await named(kit, cal, dee, eli);
      const ann = await person(kit);
      await joined(kit, ann);
      const before = (await storedAuditRows(kit, "escrow.custodian-removed"))
        .length;
      await named(kit, cal, dee);
      expect(
        (await storedAuditRows(kit, "escrow.custodian-removed")).slice(before),
      ).toEqual([{ actorId: null, subjectId: eli.id, data: {} }]);
      expect((await view(kit, ann)).me).toMatchObject({
        current: false,
        shares: 2,
      });
    });

    it("a start with a custodian's user id mistyped is refused, and deletes nothing", async () => {
      const kit = get();
      const { cal, dee, eli, ann } = await recovery(kit);
      const rows = async () =>
        (
          await asOwner(
            kit.deps.db,
            sql<{ key: Uint8Array | null; shares: number }>`
              select c.public_key as key,
                (select count(*)::int from app.escrow_shares s where s.custodian_id = ${cal.id}) as shares
              from app.escrow_custodians c where c.user_id = ${cal.id}`,
          )
        ).rows.map((r) => ({ ...r, key: r.key && b64(Buffer.from(r.key)) }));
      const before = await rows();
      expect(before).toEqual([{ key: b64(cal.key), shares: 1 }]);
      const typo = `${cal.id}x`;
      kit.deps.config.recovery = {
        ...ESCROW,
        custodians: [
          { userId: typo, fingerprint: fp(cal.key) },
          ...[dee, eli].map((p) => ({ userId: p.id, fingerprint: fp(p.key) })),
        ],
      };
      const refused = await syncEscrow(kit.deps).then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      expect(refused?.message).toBe(
        "RECOVERY_CUSTODIANS entry 1 names no user. Correct its user id, or take the entry out if that person's account was deleted.",
      );
      expect(refused?.message).not.toContain(typo);
      expect(await rows()).toEqual(before);
      await named(kit, cal, dee, eli);
      expect((await view(kit, ann)).me).toMatchObject({ shares: 3, usable: 3 });
    });

    it("a start under codes with an unknown user id runs, and logs the entry by its place", async () => {
      const kit = get();
      const settings = kit.deps.config.recovery;
      const typo = `no-such-user-${randomUUID()}`;
      kit.deps.config.recovery = {
        ...ESCROW,
        mode: "codes",
        custodians: [{ userId: typo, fingerprint: fp(randomBytes(32)) }],
      };
      try {
        await syncEscrow(kit.deps);
      } finally {
        kit.deps.config.recovery = settings;
      }
      expect(kit.log.lines).toContain(
        "escrow: RECOVERY_CUSTODIANS entry 1 names no user. Correct or remove it before you turn escrow on.",
      );
      expect(kit.log.text()).not.toContain(typo);
    });

    it("a start under escrow with a fingerprint that matches no key logs the entry and what to do", async () => {
      const kit = get();
      const [cal, dee, eli] = [
        await custodian(kit),
        await custodian(kit),
        await custodian(kit),
      ];
      await named(kit, cal, dee, { ...eli, key: randomBytes(32) });
      expect(kit.log.lines).toContain(
        "escrow: RECOVERY_CUSTODIANS entry 3 matches no key. Correct its fingerprint, or have that person make a key, then restart.",
      );
    });

    it("shares refused by the database for a custodian who stopped being current after the route read the list answer as a changed list", async () => {
      const kit = get();
      const [cal, dee, eli] = [
        await custodian(kit),
        await custodian(kit),
        await custodian(kit),
      ];
      await named(kit, cal, dee, eli);
      const ann = await person(kit);
      const before = await view(kit, ann);
      const { adapter } = await kit.auth.$context;
      const findMany = adapter.findMany.bind(adapter);
      let raised = false;
      const spy = vi
        .spyOn(adapter, "findMany")
        .mockImplementation(async (args) => {
          const rows = await findMany(args);
          // namedPeople's read of the members: the custodian is raised after it.
          if (
            !raised &&
            args.model === "member" &&
            args.where?.[0]?.operator === "in"
          ) {
            raised = true;
            await adapter.update({
              model: "member",
              where: [{ field: "userId", value: cal.id }],
              update: { role: "admin" },
            });
          }
          return rows;
        });
      try {
        const r = await join(kit, ann, before);
        expect([r.status, await codeOf(r)]).toEqual([
          409,
          "ESCROW_LIST_CHANGED",
        ]);
      } finally {
        spy.mockRestore();
      }
      expect(raised).toBe(true);
      expect((await view(kit, ann)).me.shares).toBe(0);
      expect((await view(kit, ann)).custodians.map((c) => c.userId)).toEqual([
        dee.id,
        eli.id,
      ]);
    });

    it("refusing needs the right key, and a wrong one records nothing", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      const before = (await storedAuditRows(kit, "escrow.refused")).length;
      const wrong = randomBytes(32);
      const r = await refuse(kit, ann, wrong);
      expect(r.status).toBe(401);
      const unlocked = await unlock(kit, ann, wrong);
      expect([r.status, await codeOf(r)]).toEqual([
        unlocked.status,
        await codeOf(unlocked),
      ]);
      expect((await view(kit, ann)).me.decision).toBeNull();
      expect(await storedAuditRows(kit, "escrow.refused")).toHaveLength(before);
    });

    it("a restart with the mode unset is refused while shares exist", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const ann = await person(kit);
      await joined(kit, ann);
      const settings = kit.deps.config.recovery;
      kit.deps.config.recovery = { ...settings, mode: "codes", modeSet: false };
      try {
        await expect(syncEscrow(kit.deps)).rejects.toThrow(
          "RECOVERY_MODE is not set",
        );
        kit.deps.config.recovery = settings;
        expect((await view(kit, ann)).me.shares).toBe(2);
        // With no shares anywhere it runs.
        kit.deps.config.recovery = { ...settings, mode: "codes" };
        await syncEscrow(kit.deps);
        kit.deps.config.recovery = {
          ...settings,
          mode: "codes",
          modeSet: false,
        };
        await syncEscrow(kit.deps);
      } finally {
        kit.deps.config.recovery = settings;
      }
    });

    it("a restart with codes ends escrow, says so to each person who had joined, and lets them refuse when it returns", async () => {
      const kit = get();
      const [cal, dee] = [await custodian(kit), await custodian(kit)];
      await named(kit, cal, dee);
      const [ann, bob] = [await person(kit), await person(kit)];
      await joined(kit, ann);
      await joined(kit, bob);
      const before = (await storedAuditRows(kit, "escrow.ended")).length;
      kit.deps.config.recovery = { ...kit.deps.config.recovery, mode: "codes" };
      await syncEscrow(kit.deps);
      expect(
        (await storedAuditRows(kit, "escrow.ended")).slice(before),
      ).toEqual([{ actorId: null, subjectId: null, data: { count: 4 } }]);
      const v = await view(kit, ann);
      expect(v.me.decision).toBe("ended");
      expect(Number.isNaN(Date.parse(v.me.ended ?? ""))).toBe(false);
      await named(kit, cal, dee);
      expect((await refuse(kit, ann)).status).toBe(204);
    });

    it("the administrators' counts name nobody", async () => {
      const kit = get();
      const [cal, dee, eli] = [
        await custodian(kit),
        await custodian(kit),
        await custodian(kit),
      ];
      await named(kit, cal, dee, eli);
      const counts = async () => {
        const r = await kit.request(
          kit.users.admin,
          "GET",
          "/api/admin/escrow",
        );
        expect(r.status).toBe(200);
        return (await r.json()) as {
          members: number;
          current: number;
          older: number;
          refused: number;
        };
      };
      const before = await counts();
      expect(Object.keys(before).sort()).toEqual([
        "current",
        "members",
        "older",
        "refused",
      ]);
      // A custodian joins over the other two at set-up.
      const v = await view(kit, cal);
      const r = await kit.request(cal, "POST", "/api/personal/setup", {
        ...(await personalSetupBody(randomBytes(32))),
        escrow: { listHash: v.listHash, shares: sharesFor(v) },
      });
      expect(r.status).toBe(204);
      expect(await counts()).toEqual({
        ...before,
        current: before.current + 1,
      });
      expect((await kit.request(cal, "GET", "/api/admin/escrow")).status).toBe(
        404,
      );
    });

    type Listed = {
      id: string;
      userId: string;
      name: string;
      email: string;
      openedAt: string;
      expiresAt: string;
      recipientKey: string;
      context: { type: string; at: string }[];
      released: boolean;
    };
    const listed = async (kit: Kit, user: Signed) => {
      const r = await kit.request(user, "GET", "/api/custodian/requests");
      expect(r.status).toBe(200);
      return (await r.json()) as Listed[];
    };

    it("a request is listed to the custodians who hold a share, with the recipient's key", async () => {
      const kit = get();
      const { cal, dee, eli, ann } = await recovery(kit);
      const fay = await newMember(kit, "member");
      const key = randomBytes(32);
      const r = await ask(kit, ann, key);
      expect(r.status).toBe(201);
      const { id, expiresAt } = (await r.json()) as {
        id: string;
        expiresAt: string;
      };
      expect(Number.isNaN(Date.parse(expiresAt))).toBe(false);
      for (const c of [cal, dee, eli]) {
        expect(await listed(kit, c)).toEqual([
          expect.objectContaining({
            id,
            userId: ann.id,
            name: (await findUser(kit, ann.email))?.name,
            email: ann.email,
            expiresAt,
            recipientKey: b64(key),
            released: false,
          }),
        ]);
      }
      expect(await listed(kit, fay)).toEqual([]);
      expect(
        (await storedAuditRows(kit, "escrow.requested")).filter(
          (a) => a.subjectId === ann.id,
        ),
      ).toEqual([
        { actorId: ann.id, subjectId: ann.id, data: { requestId: id } },
      ]);
    });

    it("a person with too few usable shares cannot ask", async () => {
      const kit = get();
      const { cal, ann } = await recovery(kit);
      await named(kit, cal);
      const r = await ask(kit, ann);
      expect([r.status, await codeOf(r)]).toEqual([409, "ESCROW_TOO_FEW"]);
      const never = await person(kit);
      const n = await ask(kit, never);
      expect([n.status, await codeOf(n)]).toEqual([409, "ESCROW_TOO_FEW"]);
    });

    it("a release returns the share sealed to that custodian and records it", async () => {
      const kit = get();
      const { cal, ann, shares } = await recovery(kit);
      const key = randomBytes(32);
      const id = await asked(kit, ann, key);
      const r = await release(kit, cal, id);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({
        sealed: shares.find((s) => s.custodianId === cal.id)?.sealed,
        recipientKey: b64(key),
        subjectId: ann.id,
      });
      expect(
        (await storedAuditRows(kit, "escrow.released")).filter(
          (a) => a.subjectId === ann.id,
        ),
      ).toEqual([
        { actorId: cal.id, subjectId: ann.id, data: { requestId: id } },
      ]);
      const open = await openOf(kit, ann);
      expect(open.status).toBe(200);
      const body = (await open.json()) as OpenRequest;
      expect(body.id).toBe(id);
      expect(body.releases).toEqual([
        expect.objectContaining({
          custodianId: cal.id,
          name: (await findUser(kit, cal.email))?.name,
          resealed: null,
        }),
      ]);
      expect((await listed(kit, cal))[0]?.released).toBe(true);
    });

    it("a release fetched twice is audited once", async () => {
      const kit = get();
      const { cal, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      const first = await release(kit, cal, id);
      const second = await release(kit, cal, id);
      expect([first.status, second.status]).toEqual([200, 200]);
      expect(await second.json()).toEqual(await first.json());
      expect(
        (await storedAuditRows(kit, "escrow.released")).filter(
          (a) => a.subjectId === ann.id,
        ),
      ).toHaveLength(1);
    });

    it("the answer is stored on the request and can be fetched again", async () => {
      const kit = get();
      const { cal, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      expect((await release(kit, cal, id)).status).toBe(200);
      const resealed = randomBytes(93);
      expect((await answer(kit, cal, id, resealed)).status).toBe(204);
      const fetch = async () =>
        ((await (await openOf(kit, ann)).json()) as OpenRequest).releases[0]
          ?.resealed;
      expect(await fetch()).toBe(b64(resealed));
      expect(await fetch()).toBe(b64(resealed));
      const short = await answer(kit, cal, id, randomBytes(92));
      expect(short.status).toBe(422);
    });

    it("a custodian cannot store an answer without releasing first", async () => {
      const kit = get();
      const { cal, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      expect((await answer(kit, cal, id, randomBytes(93))).status).toBe(404);
    });

    it("the custodian sees an administrator's reset from 40 days ago on the request", async () => {
      const kit = get();
      const { cal, ann } = await recovery(kit);
      const taken = await takenOver(kit, ann);
      await asOwner(
        kit.deps.db,
        sql`update app.audit_log set at = now() - interval '40 days'
          where type = 'admin.password-reset' and subject_id = ${ann.id}`,
      );
      const id = await asked(kit, taken);
      const [request] = await listed(kit, cal);
      expect(request?.id).toBe(id);
      const reset = request?.context.find(
        (x) => x.type === "admin.password-reset",
      );
      const days = (Date.now() - Date.parse(reset?.at ?? "")) / 86_400_000;
      expect(Math.round(days)).toBe(40);
    });

    it("opening with the passphrase cancels an open request", async () => {
      const kit = get();
      const { cal, dee, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      expect((await release(kit, cal, id)).status).toBe(200);
      expect((await answer(kit, cal, id, randomBytes(93))).status).toBe(204);
      await unlockAs(kit, ann, ann.dek);
      expect(
        (await storedAuditRows(kit, "escrow.cancelled")).filter(
          (a) => a.subjectId === ann.id,
        ),
      ).toEqual([
        { actorId: ann.id, subjectId: ann.id, data: { requestId: id } },
      ]);
      expect((await release(kit, dee, id)).status).toBe(404);
      expect((await release(kit, cal, id)).status).toBe(404);
      expect((await openOf(kit, ann)).status).toBe(404);
      const stored = await asOwner(
        kit.deps.db,
        sql<{ n: number }>`select count(*)::int as n from app.escrow_releases
          where request_id = ${id} and resealed is not null`,
      );
      expect(stored.rows[0]?.n).toBe(0);
    });

    it("an unlock after two stored answers completes the request", async () => {
      const kit = get();
      const { cal, dee, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      for (const c of [cal, dee]) {
        expect((await release(kit, c, id)).status).toBe(200);
        expect((await answer(kit, c, id, randomBytes(93))).status).toBe(204);
      }
      await unlockAs(kit, ann, ann.dek);
      expect(
        (await storedAuditRows(kit, "escrow.completed")).filter(
          (a) => a.subjectId === ann.id,
        ),
      ).toEqual([
        { actorId: ann.id, subjectId: ann.id, data: { requestId: id } },
      ]);
    });

    it("a completed recovery makes a rotation due until the key is replaced, and a cancelled one does not", async () => {
      const kit = get();
      const { cal, dee, ann } = await recovery(kit);
      const due = async () => (await view(kit, ann)).me.rotationDue;
      expect(await due()).toBe(false);
      const cancelled = await asked(kit, ann);
      expect((await release(kit, cal, cancelled)).status).toBe(200);
      await unlockAs(kit, ann, ann.dek);
      expect(await due()).toBe(false);
      const id = await asked(kit, ann);
      for (const c of [cal, dee]) {
        expect((await release(kit, c, id)).status).toBe(200);
        expect((await answer(kit, c, id, randomBytes(93))).status).toBe(204);
      }
      await unlockAs(kit, ann, ann.dek);
      expect(await due()).toBe(true);
      // A passphrase change keeps the data key, so the rotation stays due.
      const { clientWrappedDek, kdfSalt, kdfParams } = await personalSetupBody(
        ann.dek,
      );
      const passphrase = await kit.request(
        ann,
        "POST",
        "/api/personal/passphrase",
        { dek: b64(ann.dek), clientWrappedDek, kdfSalt, kdfParams },
      );
      expect(passphrase.status).toBe(204);
      expect(await due()).toBe(true);
      const v = await view(kit, ann);
      const { r } = await rotate(kit, ann, {
        listHash: v.listHash,
        shares: sharesFor(v),
      });
      expect(r.status).toBe(204);
      expect(await due()).toBe(false);
    });

    it("joining again while an answered request is open completes it on the record", async () => {
      const kit = get();
      const { cal, dee, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      for (const c of [cal, dee]) {
        expect((await release(kit, c, id)).status).toBe(200);
        expect((await answer(kit, c, id, randomBytes(93))).status).toBe(204);
      }
      await joined(kit, ann);
      expect(
        (await storedAuditRows(kit, "escrow.completed")).filter(
          (a) => a.subjectId === ann.id,
        ),
      ).toEqual([
        { actorId: ann.id, subjectId: ann.id, data: { requestId: id } },
      ]);
      const status = await asOwner(
        kit.deps.db,
        sql<{
          status: string;
        }>`select status from app.escrow_requests where id = ${id}`,
      );
      expect(status.rows).toEqual([{ status: "completed" }]);
      expect((await view(kit, ann)).me.rotationDue).toBe(true);
    });

    it("a rotation with shares while an answered request is open completes it on the record", async () => {
      const kit = get();
      const { cal, dee, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      for (const c of [cal, dee]) {
        expect((await release(kit, c, id)).status).toBe(200);
        expect((await answer(kit, c, id, randomBytes(93))).status).toBe(204);
      }
      const v = await view(kit, ann);
      const { r } = await rotate(kit, ann, {
        listHash: v.listHash,
        shares: sharesFor(v),
      });
      expect(r.status).toBe(204);
      const row = {
        actorId: ann.id,
        subjectId: ann.id,
        data: { requestId: id },
      };
      const mine = <T extends { subjectId: string | null }>(rows: T[]) =>
        rows.filter((a) => a.subjectId === ann.id);
      expect(mine(await storedAuditRows(kit, "escrow.completed"))).toEqual([
        row,
      ]);
      expect(
        mine(auditRows(kit, "escrow.completed")).map(
          ({ actorId, subjectId, data }) => ({ actorId, subjectId, data }),
        ),
      ).toEqual([row]);
      const status = await asOwner(
        kit.deps.db,
        sql<{
          status: string;
        }>`select status from app.escrow_requests where id = ${id}`,
      );
      expect(status.rows).toEqual([{ status: "completed" }]);
    });

    it("a removal whose share clean-up fails still removes the member, and logs it", async () => {
      const kit = get();
      const ann = await joinedWithRequest(kit);
      // Makes the clean-up's delete of ann's shares fail.
      await asOwner(
        kit.deps.db,
        sql`
          create function app.test_refuse_delete() returns trigger
          language plpgsql as $$ begin raise exception 'refused by test'; end $$`,
      );
      await asOwner(
        kit.deps.db,
        sql`
          create trigger test_refuse_delete before delete on app.escrow_shares
          for each row execute function app.test_refuse_delete()`,
      );
      try {
        const r = await kit.request(
          kit.users.admin,
          "DELETE",
          `/api/admin/members/${ann.id}`,
        );
        expect(r.status).toBe(204);
      } finally {
        await asOwner(
          kit.deps.db,
          sql`drop trigger test_refuse_delete on app.escrow_shares`,
        );
        await asOwner(kit.deps.db, sql`drop function app.test_refuse_delete()`);
      }
      expect(kit.log.lines).toContain(
        "escrow: the shares of a person who left were not deleted",
      );
      expect((await leftRows(kit, ann.id))?.shares).toBe(2);
      expect(
        (await storedAuditRows(kit, "member.removed")).filter(
          (a) => a.subjectId === ann.id,
        ),
      ).toHaveLength(1);
    });

    it("two releases with no answer stored do not complete it", async () => {
      const kit = get();
      const { cal, dee, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      for (const c of [cal, dee]) {
        expect((await release(kit, c, id)).status).toBe(200);
      }
      await unlockAs(kit, ann, ann.dek);
      const closed = async (type: string) =>
        (await storedAuditRows(kit, type)).filter((a) => a.subjectId === ann.id)
          .length;
      expect([
        await closed("escrow.completed"),
        await closed("escrow.cancelled"),
      ]).toEqual([0, 1]);
    });

    it("a second request cancels the first, and a release under the first is refused", async () => {
      const kit = get();
      const { cal, ann } = await recovery(kit);
      const first = await asked(kit, ann);
      const second = await asked(kit, ann);
      expect((await release(kit, cal, first)).status).toBe(404);
      expect(await releaseRows(kit, first)).toBe(0);
      expect((await release(kit, cal, second)).status).toBe(200);
    });

    it("a fourth request in a day is refused", async () => {
      const kit = get();
      const { ann } = await recovery(kit);
      for (let i = 0; i < 3; i++) await asked(kit, ann);
      const r = await ask(kit, ann);
      expect([r.status, await codeOf(r)]).toEqual([429, "TOO_MANY_REQUESTS"]);
    });

    it("no share is released once the person has left", async () => {
      const kit = get();
      const { cal, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      const removed = await kit.request(
        kit.users.admin,
        "DELETE",
        `/api/admin/members/${ann.id}`,
      );
      expect(removed.status).toBe(204);
      expect((await release(kit, cal, id)).status).toBe(404);
      expect(await releaseRows(kit, id)).toBe(0);
    });

    it("the person is mailed when asked about and when a share leaves", async () => {
      const kit = get();
      const { cal, ann, shares } = await recovery(kit);
      const before = kit.mail.sent.length;
      const key = randomBytes(32);
      const id = await asked(kit, ann, key);
      const r = await release(kit, cal, id);
      expect(r.status).toBe(200);
      const sent = kit.mail.sent.slice(before);
      const warning =
        "If this was not you, tell the custodians and an owner now. If you can still open your personal space with your passphrase, opening it cancels the request.";
      const calName = (await findUser(kit, cal.email))?.name ?? "";
      expect(sent.map((m) => [m.to, m.subject])).toEqual([
        [ann.email, "A recovery of your personal space was requested"],
        [ann.email, "A custodian released a share of your personal space"],
      ]);
      expect(sent.every((m) => m.text.includes(warning))).toBe(true);
      expect(sent[1]?.text).toContain(calName);
      const secrets = [
        b64(key),
        key.toString("hex"),
        ...shares.map((s) => s.sealed),
        ((await r.json()) as { sealed: string }).sealed,
      ];
      for (const m of sent) {
        for (const s of secrets) expect(m.text).not.toContain(s);
      }
    });

    it("a failed mail does not stop a release", async () => {
      const kit = get();
      const { cal, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      kit.mail.failNext();
      expect((await release(kit, cal, id)).status).toBe(200);
      expect(kit.log.text()).not.toContain(ann.email);
    });

    it("a locked session cannot dismiss the notice", async () => {
      const kit = get();
      const { ann } = await recovery(kit);
      await asked(kit, ann);
      expect(await notice(kit, ann)).toBe(true);
      const r = await kit.request(ann, "POST", "/api/personal/escrow/seen");
      expect([r.status, await codeOf(r)]).toEqual([409, "LOCKED"]);
      expect(await notice(kit, ann)).toBe(true);
    });

    it("after a release, an unlocked seen leaves the notice on", async () => {
      const kit = get();
      const { cal, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      expect((await release(kit, cal, id)).status).toBe(200);
      expect((await unlock(kit, ann, ann.dek)).status).toBe(204);
      const r = await kit.request(ann, "POST", "/api/personal/escrow/seen");
      expect(r.status).toBe(204);
      expect(await notice(kit, ann)).toBe(true);
    });

    it("an unlocked seen dismisses the notice of a request nobody answered", async () => {
      const kit = get();
      const { ann } = await recovery(kit);
      expect(await notice(kit, ann)).toBe(false);
      await asked(kit, ann);
      expect(await notice(kit, ann)).toBe(true);
      expect((await unlock(kit, ann, ann.dek)).status).toBe(204);
      const r = await kit.request(ann, "POST", "/api/personal/escrow/seen");
      expect(r.status).toBe(204);
      expect(await notice(kit, ann)).toBe(false);
    });

    it("an expired request is not served as open", async () => {
      const kit = get();
      const { ann } = await recovery(kit);
      const id = await asked(kit, ann);
      expect((await openOf(kit, ann)).status).toBe(200);
      await asOwner(
        kit.deps.db,
        sql`update app.escrow_requests set expires_at = now() - interval '1 second' where id = ${id}`,
      );
      expect((await openOf(kit, ann)).status).toBe(404);
    });

    it("a release whose person cannot be looked up afterwards still answers, and logs no address", async () => {
      const kit = get();
      const { cal, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      const adapter = (await kit.auth.$context).adapter;
      const findMany = adapter.findMany;
      // Fails only the lookup of ann's row, which the release makes after its commit.
      adapter.findMany = ((args: { where?: { value: unknown }[] }) => {
        const value = args.where?.[0]?.value;
        if (Array.isArray(value) && value.length === 1 && value[0] === ann.id) {
          return Promise.reject(new Error(`lookup failed for ${ann.email}`));
        }
        return findMany(args as Parameters<typeof findMany>[0]);
      }) as typeof findMany;
      const failed = () =>
        kit.log.lines.filter(
          (l) => l === "escrow: the mail telling a person of a recovery failed",
        ).length;
      const [mails, failures] = [kit.mail.sent.length, failed()];
      try {
        expect((await release(kit, cal, id)).status).toBe(200);
      } finally {
        adapter.findMany = findMany;
      }
      expect(await releaseRows(kit, id)).toBe(1);
      expect(kit.mail.sent.length).toBe(mails);
      expect(failed()).toBe(failures + 1);
      expect(kit.log.text()).not.toContain(ann.email);
    });

    it("a custodian whose stored key no longer matches the settings releases nothing", async () => {
      const kit = get();
      const { cal, dee, eli, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      // The settings name another key for cal, and no sync has run: the row stays pinned.
      kit.deps.config.recovery = {
        ...ESCROW,
        custodians: [cal, dee, eli].map((p) => ({
          userId: p.id,
          fingerprint: fp(p.id === cal.id ? randomBytes(32) : p.key),
        })),
      };
      expect((await release(kit, cal, id)).status).toBe(404);
      expect(await releaseRows(kit, id)).toBe(0);
      expect(await listed(kit, cal)).toEqual([]);
      expect((await listed(kit, dee)).map((q) => q.id)).toEqual([id]);
      expect((await release(kit, dee, id)).status).toBe(200);
    });

    it("a custodian no longer current cannot store an answer", async () => {
      const kit = get();
      const { cal, dee, eli, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      expect((await release(kit, cal, id)).status).toBe(200);
      const settings = kit.deps.config.recovery;
      // The settings name another key for cal, and no sync has run: the row stays pinned.
      kit.deps.config.recovery = {
        ...ESCROW,
        custodians: [cal, dee, eli].map((p) => ({
          userId: p.id,
          fingerprint: fp(p.id === cal.id ? randomBytes(32) : p.key),
        })),
      };
      expect((await answer(kit, cal, id, randomBytes(93))).status).toBe(404);
      const stored = async () =>
        ((await (await openOf(kit, ann)).json()) as OpenRequest).releases[0]
          ?.resealed;
      expect(await stored()).toBeNull();
      kit.deps.config.recovery = settings;
      expect((await answer(kit, cal, id, randomBytes(93))).status).toBe(204);
      expect(await stored()).not.toBeNull();
    });

    it("an expired request is not listed to custodians and shows no context", async () => {
      const kit = get();
      const { cal, ann } = await recovery(kit);
      const id = await asked(kit, ann);
      const context = () =>
        withUser(kit.deps.db, cal.id, (trx) => requestContext(trx, id));
      expect((await listed(kit, cal)).map((q) => q.id)).toEqual([id]);
      expect(await context()).not.toEqual([]);
      await asOwner(
        kit.deps.db,
        sql`update app.escrow_requests set expires_at = now() - interval '1 second' where id = ${id}`,
      );
      expect(await listed(kit, cal)).toEqual([]);
      expect(await context()).toEqual([]);
    });

    it("custodian routes refuse an insecure origin", async () => {
      const kit = get();
      const cal = await custodian(kit);
      const publicUrl = kit.deps.config.publicUrl;
      const as = (
        proto: string,
        method: string,
        path: string,
        body?: unknown,
      ) =>
        kit.app.request(`${publicUrl}${path}`, {
          method,
          headers: {
            cookie: cal.headers.get("cookie") ?? "",
            origin: publicUrl,
            "content-type": "application/json",
            "x-forwarded-proto": proto,
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        });
      const id = randomUUID();
      const routes = [
        ["GET", "/api/custodian/key", undefined],
        ["POST", "/api/custodian/key", { publicKey: b64(randomBytes(32)) }],
        ["GET", "/api/custodian/requests", undefined],
        ["POST", `/api/custodian/requests/${id}/release`, undefined],
        [
          "PUT",
          `/api/custodian/requests/${id}/release`,
          { resealed: b64(randomBytes(93)) },
        ],
      ] as const;
      // Not a local address, so only HTTPS is secure.
      kit.deps.config.publicUrl = "https://notes.example.com";
      try {
        for (const [method, path, body] of routes) {
          const r = await as("http", method, path, body);
          expect([path, r.status, await codeOf(r)]).toEqual([
            path,
            400,
            "INSECURE_ORIGIN",
          ]);
        }
        expect(
          (await as("https", "GET", "/api/custodian/requests")).status,
        ).toBe(200);
      } finally {
        kit.deps.config.publicUrl = publicUrl;
      }
    });

    it("an impersonated session reaches none of these routes", async () => {
      const kit = get();
      const cal = await custodian(kit);
      const impersonated = async (user: TestUser) => {
        const headers = await signIn(kit, user.email, user.password);
        const session = await kit.auth.api.getSession({ headers });
        if (session === null) throw new Error("test: no session");
        await (await kit.auth.$context).adapter.update({
          model: "session",
          where: [{ field: "id", value: session.session.id }],
          update: { impersonatedBy: kit.users.owner.id },
        });
        return { headers };
      };
      const asCal = await impersonated(cal);
      const asAdmin = await impersonated(kit.users.admin);
      for (const [user, method, path, body] of [
        [asCal, "GET", "/api/personal/escrow", undefined],
        [
          asCal,
          "POST",
          "/api/personal/escrow/join",
          { dek: "", listHash: "", shares: [] },
        ],
        [asCal, "POST", "/api/personal/escrow/refuse", undefined],
        [asCal, "GET", "/api/custodian/key", undefined],
        [
          asCal,
          "POST",
          "/api/custodian/key",
          { publicKey: b64(randomBytes(32)) },
        ],
        [asAdmin, "GET", "/api/admin/escrow", undefined],
        [
          asCal,
          "POST",
          "/api/personal/escrow/requests",
          { id: randomUUID(), recipientKey: b64(randomBytes(32)) },
        ],
        [asCal, "GET", "/api/personal/escrow/requests/open", undefined],
        [asCal, "POST", "/api/personal/escrow/seen", undefined],
        [asCal, "GET", "/api/custodian/requests", undefined],
        [
          asCal,
          "POST",
          `/api/custodian/requests/${randomUUID()}/release`,
          undefined,
        ],
        [
          asCal,
          "PUT",
          `/api/custodian/requests/${randomUUID()}/release`,
          { resealed: b64(randomBytes(93)) },
        ],
      ] as const) {
        const r = await kit.request(user, method, path, body);
        expect([path, r.status]).toEqual([path, 401]);
      }
    });
  },
  {
    withMail: true,
    config: {
      recovery: ESCROW,
      samlProviders: [samlProvider],
      scim: { tokens: TOKENS, providerId: "idp" },
    },
  },
);
