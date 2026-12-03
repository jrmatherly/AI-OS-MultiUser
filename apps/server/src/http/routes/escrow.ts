import {
  appendAudit,
  clearShares,
  confirmKey,
  EscrowNotAllowedError,
  type EscrowRelease,
  type EscrowRequest,
  enrolCustodian,
  escrowCounts,
  escrowMember,
  listCustodians,
  markSeen,
  myRequests,
  openRequest,
  openRequestsFor,
  releaseShare,
  requestContext,
  storeResealed,
  type Tx,
  usableShares,
  withUser,
} from "@aios/core";
import { Hono } from "hono";
import { z } from "zod";
import type { ServerDeps } from "../../deps.js";
import {
  currentCustodians,
  deploymentHash,
  escrowInput,
  keyFingerprint,
  mayBeCustodian,
  type NamedPeople,
  namedPeople,
  SEALED_SHARE,
  storeShares,
  viewIn,
} from "../../escrow/state.js";
import { HttpError, readBody } from "../errors.js";
import { type AppEnv, requireFreshSession } from "../session.js";
import { audited, callerOf, requireSecure } from "./personal.js";

const b64 = z.base64();
const joinBody = escrowInput.extend({ dek: b64 });
const requestBody = z.object({ id: z.uuid(), recipientKey: b64 });

const invalid = (field: string) =>
  new HttpError(400, "INVALID_INPUT", `The input is not valid: ${field}`);

// The body of an unknown route's, as every refusal of a release is.
const notFound = () => new HttpError(404, "NOT_FOUND", "Not found");

/** A request id from the path, or 404 before any SQL sees a malformed one. */
const requestId = (raw: string) => {
  if (!z.uuid().safeParse(raw).success) throw notFound();
  return raw;
};

const WARNING =
  "If this was not you, tell the custodians and an owner now. If you can still open your personal space with your passphrase, opening it cancels the request.";

type Named = { id: string; name: string; email: string };

/**
 * Joining and refusing escrow, a custodian's key, a recovery, and the
 * administrators' counts. `/api/personal/*` already passes the
 * secure-origin check and the fresh-session gate in personal.ts, and
 * `/api/admin/*` the fresh-session gate and the owner-or-admin check in
 * admin.ts. Both gates refuse an impersonated session. `/api/admin/escrow`
 * adds the secure-origin check here.
 */
export function escrowRoutes(deps: ServerDeps) {
  const fingerprint = (key: Buffer | null) =>
    key === null ? null : keyFingerprint(key);

  /** Call it outside a transaction: on PGlite the auth adapter waits for the connection one holds. */
  const usersById = async (ids: string[]): Promise<Named[]> => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    return (await deps.auth.$context).adapter.findMany<Named>({
      model: "user",
      where: [{ field: "id", value: unique, operator: "in" }],
    });
  };

  /** By the settings' fingerprint as well: the database trusts its own `pinned`. */
  const isCurrent = async (trx: Tx, userId: string, people: NamedPeople) =>
    (await currentCustodians(deps, trx, people)).some(
      (k) => k.userId === userId,
    );

  const requestView = (
    q: EscrowRequest & { releases: EscrowRelease[] },
    users: Named[],
  ) => ({
    id: q.id,
    recipientKey: q.recipientKey.toString("base64"),
    openedAt: q.openedAt,
    expiresAt: q.expiresAt,
    status: q.status,
    closedAt: q.closedAt,
    seenAt: q.seenAt,
    releases: q.releases.map((r) => ({
      custodianId: r.custodianId,
      name: users.find((u) => u.id === r.custodianId)?.name ?? null,
      releasedAt: r.releasedAt,
      resealed: r.resealed?.toString("base64") ?? null,
    })),
  });

  /** Tells the person a recovery is about. A failed send changes nothing else. */
  const tell = async (
    to: string | undefined,
    subject: string,
    what: string,
  ) => {
    if (deps.mail === undefined || to === undefined) return;
    try {
      await deps.mail.send({ to, subject, text: `${what}\n\n${WARNING}` });
    } catch {
      // The error can carry the address.
      deps.log("escrow: the mail telling a person of a recovery failed");
    }
  };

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
      const users = await usersById(
        requests.flatMap((q) => q.releases.map((r) => r.custodianId)),
      );
      return c.json({
        ...view,
        requests: requests.map((q) => requestView(q, users)),
      });
    })
    .post("/api/personal/escrow/requests", async (c) => {
      const input = await readBody(c, requestBody);
      const recipientKey = Buffer.from(input.recipientKey, "base64");
      if (recipientKey.length !== 32) throw invalid("recipientKey");
      const actor = c.get("actor");
      const opened = await audited(
        deps,
        actor,
        "escrow.requested",
        async (trx) => {
          const member = await escrowMember(trx, actor.userId);
          const usable = await usableShares(trx, actor.userId);
          if (
            member?.decision !== "accepted" ||
            member.threshold === null ||
            usable < member.threshold
          ) {
            throw new HttpError(
              409,
              "ESCROW_TOO_FEW",
              "Too few custodians hold a share of your key to recover it",
            );
          }
          return openRequest(trx, actor.userId, input.id, recipientKey);
        },
        (q) => ({ requestId: q.id }),
      );
      await tell(
        c.get("session")?.user.email,
        "A recovery of your personal space was requested",
        `A recovery of your personal space was requested at ${opened.openedAt.toUTCString()}.`,
      );
      return c.json({ id: opened.id, expiresAt: opened.expiresAt }, 201);
    })
    .get("/api/personal/escrow/requests/open", async (c) => {
      const { userId } = c.get("actor");
      const open = (
        await withUser(deps.db, userId, (trx) => myRequests(trx, userId))
      ).find(
        // The wall clock, not deps.now: the database sets expiresAt and refuses a release after it.
        (q) => q.status === "open" && q.expiresAt.getTime() > Date.now(),
      );
      if (open === undefined) throw notFound();
      const users = await usersById(open.releases.map((r) => r.custodianId));
      return c.json(requestView(open, users));
    })
    .post("/api/personal/escrow/seen", async (c) => {
      const actor = c.get("actor");
      if (!deps.unlock.has(callerOf(actor))) {
        throw new HttpError(409, "LOCKED", "Open your personal space first");
      }
      await withUser(deps.db, actor.userId, (trx) =>
        markSeen(trx, actor.userId),
      );
      return c.body(null, 204);
    })
    .post("/api/personal/escrow/join", async (c) => {
      const input = await readBody(c, joinBody);
      const actor = c.get("actor");
      const dek = Buffer.from(input.dek, "base64");
      const people = await namedPeople(deps);
      let closed: string | undefined;
      try {
        if (dek.length !== 32) throw invalid("dek");
        await audited(
          deps,
          actor,
          "escrow.joined",
          async (trx) => {
            await confirmKey(trx, actor.userId, dek);
            return storeShares(deps, trx, actor.userId, input, people, (l) => {
              closed = l;
            });
          },
          (custodians) => ({ custodians }),
        );
      } finally {
        dek.fill(0);
      }
      if (closed !== undefined) deps.log(closed);
      return c.body(null, 204);
    })
    .post("/api/personal/escrow/refuse", async (c) => {
      const input = await readBody(c, z.object({ dek: b64 }));
      const actor = c.get("actor");
      const dek = Buffer.from(input.dek, "base64");
      try {
        if (dek.length !== 32) throw invalid("dek");
        // As joining does: a session alone must not silence the person's prompt.
        await audited(deps, actor, "escrow.refused", async (trx) => {
          await confirmKey(trx, actor.userId, dek);
          await clearShares(trx, actor.userId, "refused").catch(
            (e: unknown) => {
              throw e instanceof EscrowNotAllowedError
                ? new HttpError(
                    409,
                    "ESCROW_ALREADY_JOINED",
                    "You hold shares. Your key stays with the custodians.",
                  )
                : e;
            },
          );
        });
      } finally {
        dek.fill(0);
      }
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
    .get("/api/custodian/requests", async (c) => {
      const { userId } = c.get("actor");
      const people = await namedPeople(deps);
      const requests = await withUser(deps.db, userId, async (trx) => {
        if (!(await isCurrent(trx, userId, people))) return [];
        const out = [];
        for (const q of await openRequestsFor(trx, userId)) {
          out.push({ ...q, context: await requestContext(trx, q.id) });
        }
        return out;
      });
      const users = await usersById(requests.map((q) => q.userId));
      return c.json(
        requests.map((q) => {
          const user = users.find((u) => u.id === q.userId);
          return {
            id: q.id,
            userId: q.userId,
            name: user?.name ?? null,
            email: user?.email ?? null,
            openedAt: q.openedAt,
            expiresAt: q.expiresAt,
            recipientKey: q.recipientKey.toString("base64"),
            context: q.context,
            released: q.released,
          };
        }),
      );
    })
    .post("/api/custodian/requests/:id/release", async (c) => {
      const id = requestId(c.req.param("id"));
      const actor = c.get("actor");
      const people = await namedPeople(deps);
      let line: string | undefined;
      const released = await withUser(deps.db, actor.userId, async (trx) => {
        if (!(await isCurrent(trx, actor.userId, people))) {
          throw new EscrowNotAllowedError();
        }
        const r = await releaseShare(
          trx,
          deps.config.personalKeyPepper,
          id,
          actor.userId,
        );
        if (r.first) {
          await appendAudit(
            trx,
            {
              type: "escrow.released",
              actorId: actor.userId,
              subjectId: r.subjectId,
              data: { requestId: id },
            },
            (l) => {
              line = l;
            },
          );
        }
        return r;
      });
      if (line !== undefined) deps.log(line);
      const body = {
        sealed: released.sealed.toString("base64"),
        recipientKey: released.recipientKey.toString("base64"),
        subjectId: released.subjectId,
      };
      released.sealed.fill(0);
      if (released.first) {
        // The release is committed: a failed lookup only loses the mail.
        const subject = await usersById([released.subjectId]).then(
          ([u]) => u,
          () => {
            deps.log("escrow: the mail telling a person of a recovery failed");
            return undefined;
          },
        );
        await tell(
          subject?.email,
          "A custodian released a share of your personal space",
          `${c.get("session")?.user.name} released a share of your personal space at ${new Date().toUTCString()}.`,
        );
      }
      return c.json(body);
    })
    .put("/api/custodian/requests/:id/release", async (c) => {
      const id = requestId(c.req.param("id"));
      const input = await readBody(c, z.object({ resealed: b64 }));
      const resealed = Buffer.from(input.resealed, "base64");
      if (resealed.length !== SEALED_SHARE) {
        throw new HttpError(
          422,
          "INVALID_INPUT",
          "The input is not valid: resealed",
        );
      }
      const { userId } = c.get("actor");
      const people = await namedPeople(deps);
      const stored = await withUser(
        deps.db,
        userId,
        async (trx) =>
          (await isCurrent(trx, userId, people)) &&
          storeResealed(trx, id, userId, resealed),
      );
      if (!stored) throw notFound();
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
