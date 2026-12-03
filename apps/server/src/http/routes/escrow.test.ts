import { randomBytes, randomUUID } from "node:crypto";
import {
  type Config,
  fingerprintOf,
  openRequest,
  releaseShare,
  type SamlProvider,
  sweepEscrow,
  withSystem,
  withUser,
} from "@aios/core";
import { asOwner, sql } from "@aios/core/testing";
import { expect, it } from "vitest";
import { syncEscrow } from "../../escrow/startup.js";
import type { EscrowView } from "../../escrow/state.js";
import {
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
const fp = (key: Buffer) => fingerprintOf(key, 26);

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

    const joined = async (kit: Kit, p: Person) => {
      const r = await join(kit, p, await view(kit, p));
      expect(r.status).toBe(204);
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

    it("a key changed in the database while pinned is not offered", async () => {
      const kit = get();
      const [cal, dee, eli] = [
        await custodian(kit),
        await custodian(kit),
        await custodian(kit),
      ];
      await named(kit, cal, dee, eli);
      const ann = await person(kit);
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

      const reset = await kit.request(
        kit.users.admin,
        "POST",
        `/api/admin/users/${cal.id}/reset-password`,
      );
      expect(reset.status).toBe(200);
      const { temporaryPassword } = (await reset.json()) as {
        temporaryPassword: string;
      };
      const signedIn = {
        headers: await signIn(kit, cal.email, temporaryPassword),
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
      const taken = {
        headers: new Headers({
          cookie: changed.headers
            .getSetCookie()
            .map((c) => c.split(";")[0])
            .join("; "),
        }),
      };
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
      const refuse = (user: Signed) =>
        kit.request(user, "POST", "/api/personal/escrow/refuse");
      expect((await refuse(ann)).status).toBe(204);
      expect((await view(kit, ann)).me.decision).toBe("refused");
      const bob = await person(kit);
      await joined(kit, bob);
      const r = await refuse(bob);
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
      expect(
        (await kit.request(ann, "POST", "/api/personal/escrow/refuse")).status,
      ).toBe(204);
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
      expect(
        (await kit.request(ann, "POST", "/api/personal/escrow/refuse")).status,
      ).toBe(204);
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
