import {
  clearShares,
  confirmKey,
  EscrowNotAllowedError,
  enrolCustodian,
  escrowCounts,
  fingerprintOf,
  hasUserKey,
  listCustodians,
  myRequests,
  NotConfiguredError,
  withUser,
} from "@aios/core";
import { Hono } from "hono";
import { z } from "zod";
import type { ServerDeps } from "../../deps.js";
import {
  currentCustodians,
  deploymentHash,
  escrowInput,
  mayBeCustodian,
  namedPeople,
  storeShares,
  viewIn,
} from "../../escrow/state.js";
import { HttpError, readBody } from "../errors.js";
import { type AppEnv, requireFreshSession } from "../session.js";
import { audited, requireSecure } from "./personal.js";

const b64 = z.base64();
const FINGERPRINT_CHARS = 26;
const joinBody = escrowInput.extend({ dek: b64 });

const invalid = (field: string) =>
  new HttpError(400, "INVALID_INPUT", `The input is not valid: ${field}`);

/**
 * Joining and refusing escrow, a custodian's key, and the administrators'
 * counts. `/api/personal/*` and `/api/admin/*` already pass the secure-origin
 * check and the fresh-session gate in personal.ts and admin.ts, which refuse
 * an impersonated session; `/api/admin/*` also needs an owner or admin.
 */
export function escrowRoutes(deps: ServerDeps) {
  const fingerprint = (key: Buffer | null) =>
    key === null ? null : fingerprintOf(key, FINGERPRINT_CHARS);

  /** Not an owner or administrator by either role field. */
  const eligible = async (userId: string, orgRole: string) => {
    const user = await (await deps.auth.$context).adapter.findOne<{
      role?: string | null;
    }>({ model: "user", where: [{ field: "id", value: userId }] });
    return mayBeCustodian(orgRole, user?.role);
  };

  return new Hono<AppEnv>()
    .use("/api/custodian/*", async (c, next) => {
      requireSecure(deps, c);
      await next();
    })
    .use("/api/custodian/*", requireFreshSession(deps))
    .use("/api/admin/escrow", async (c, next) => {
      requireSecure(deps, c);
      await next();
    })
    .get("/api/personal/escrow", async (c) => {
      const { userId } = c.get("actor");
      const people = await namedPeople(deps);
      const { view, requests } = await withUser(
        deps.db,
        userId,
        async (trx) => ({
          view: await viewIn(deps, trx, userId, people),
          requests: await myRequests(trx, userId),
        }),
      );
      // After the transaction: on PGlite the auth adapter waits for its connection.
      const ids = [
        ...new Set(
          requests.flatMap((q) => q.releases.map((r) => r.custodianId)),
        ),
      ];
      const names =
        ids.length === 0
          ? []
          : await (await deps.auth.$context).adapter.findMany<{
              id: string;
              name: string;
            }>({
              model: "user",
              where: [{ field: "id", value: ids, operator: "in" }],
            });
      return c.json({
        ...view,
        requests: requests.map((q) => ({
          id: q.id,
          recipientKey: q.recipientKey.toString("base64"),
          openedAt: q.openedAt,
          expiresAt: q.expiresAt,
          status: q.status,
          closedAt: q.closedAt,
          seenAt: q.seenAt,
          releases: q.releases.map((r) => ({
            custodianId: r.custodianId,
            name: names.find((u) => u.id === r.custodianId)?.name ?? null,
            releasedAt: r.releasedAt,
            resealed: r.resealed?.toString("base64") ?? null,
          })),
        })),
      });
    })
    .post("/api/personal/escrow/join", async (c) => {
      const input = await readBody(c, joinBody);
      const actor = c.get("actor");
      const dek = Buffer.from(input.dek, "base64");
      const people = await namedPeople(deps);
      try {
        if (dek.length !== 32) throw invalid("dek");
        await audited(
          deps,
          actor,
          "escrow.joined",
          async (trx) => {
            await confirmKey(trx, actor.userId, dek);
            return storeShares(deps, trx, actor.userId, input, people);
          },
          (custodians) => ({ custodians }),
        );
      } finally {
        dek.fill(0);
      }
      return c.body(null, 204);
    })
    .post("/api/personal/escrow/refuse", async (c) => {
      const actor = c.get("actor");
      await audited(deps, actor, "escrow.refused", async (trx) => {
        if (!(await hasUserKey(trx, actor.userId))) {
          throw new NotConfiguredError();
        }
        await clearShares(trx, actor.userId, "refused").catch((e: unknown) => {
          throw e instanceof EscrowNotAllowedError
            ? new HttpError(
                409,
                "ESCROW_ALREADY_JOINED",
                "You hold shares. Your key stays with the custodians.",
              )
            : e;
        });
      });
      return c.body(null, 204);
    })
    .get("/api/custodian/key", async (c) => {
      const { userId, orgRole } = c.get("actor");
      const people = await namedPeople(deps);
      const out = await withUser(deps.db, userId, async (trx) => {
        const own = (await listCustodians(trx)).find(
          (k) => k.userId === userId,
        );
        const current = await currentCustodians(deps, trx, people);
        return {
          userId,
          keyFingerprint: fingerprint(own?.publicKey ?? null),
          pendingFingerprint: fingerprint(own?.pendingKey ?? null),
          current: current.some((k) => k.userId === userId),
        };
      });
      return c.json({ ...out, eligible: await eligible(userId, orgRole) });
    })
    .post("/api/custodian/key", async (c) => {
      const input = await readBody(c, z.object({ publicKey: b64 }));
      const actor = c.get("actor");
      const publicKey = Buffer.from(input.publicKey, "base64");
      if (publicKey.length !== 32) throw invalid("publicKey");
      if (!(await eligible(actor.userId, actor.orgRole))) {
        throw new HttpError(
          403,
          "ADMIN_CUSTODIAN",
          "An owner or administrator cannot be a custodian",
        );
      }
      await audited(deps, actor, "escrow.custodian-enrolled", (trx) =>
        enrolCustodian(trx, actor.userId, publicKey),
      );
      const email = c.get("session")?.user.email;
      if (deps.mail !== undefined && email !== undefined) {
        try {
          await deps.mail.send({
            to: email,
            subject: "A custodian key was made for your account",
            text: "If this was not you, tell whoever runs this server. The key is not used until they name it, and your present key keeps working.",
          });
        } catch {
          // The error can carry the address; the key stands.
          deps.log("escrow: the mail telling a person of a new key failed");
        }
      }
      return c.body(null, 204);
    })
    .get("/api/admin/escrow", async (c) => {
      const { userId } = c.get("actor");
      const people = await namedPeople(deps);
      const counts = await withUser(deps.db, userId, async (trx) =>
        escrowCounts(
          trx,
          deploymentHash(deps, await currentCustodians(deps, trx, people)),
        ),
      );
      const { members, current, older, refused } = counts;
      return c.json({ members, current, older, refused });
    });
}
