import {
  type Actor,
  type AuditType,
  appendAudit,
  type Caller,
  clearShares,
  closeRequest,
  confirmKey,
  escrowMember,
  hasUserKey,
  isLocalhost,
  LockedError,
  loadKeyMaterial,
  NotConfiguredError,
  opensVerifier,
  RecoveryProofError,
  remainingRecoveryCodes,
  replaceRecoveryCodes,
  replaceUserKeyWrap,
  rotateUserKey,
  saveUserKey,
  type Tx,
  takeRecoveryWrap,
  withUser,
} from "@aios/core";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { ServerDeps } from "../../deps.js";
import {
  currentCustodians,
  type EscrowInput,
  escrowInput,
  listFor,
  type NamedPeople,
  namedPeople,
  storeShares,
} from "../../escrow/state.js";
import { HttpError, readBody } from "../errors.js";
import { type AppEnv, requireFreshSession } from "../session.js";

export const callerOf = (
  actor: Pick<Actor, "sessionId" | "userId">,
): Caller => ({
  kind: "session",
  sessionId: actor.sessionId,
  userId: actor.userId,
});

/** HTTPS as the proxy's X-Forwarded-Proto, or else the request URL, reports it; any request to a localhost deployment. */
export function isSecure(deps: ServerDeps, c: Context): boolean {
  if (isLocalhost(deps.config.publicUrl)) return true;
  const forwarded = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim();
  return (forwarded ?? new URL(c.req.url).protocol.slice(0, -1)) === "https";
}

export function requireSecure(deps: ServerDeps, c: Context): void {
  if (!isSecure(deps, c)) {
    throw new HttpError(
      400,
      "INSECURE_ORIGIN",
      "The personal space is served over HTTPS only",
    );
  }
}

/**
 * Runs `fn` with a getter for a copy of the session's key, which gives none
 * when it is locked or the request is not over HTTPS, and zero-fills the copy
 * afterwards. The store is read on the first call only, since a read refreshes
 * the key's idle time and only personal use should.
 */
export async function withKey<T>(
  deps: ServerDeps,
  c: Context<AppEnv>,
  fn: (dek: () => Buffer | undefined) => Promise<T>,
): Promise<T> {
  let read = false;
  let dek: Buffer | undefined;
  const get = () => {
    if (!read) {
      read = true;
      if (isSecure(deps, c)) dek = deps.unlock.get(callerOf(c.get("actor")));
    }
    return dek;
  };
  try {
    return await fn(get);
  } finally {
    dek?.fill(0);
  }
}

/** What refuses a personal request of a session with no key. */
export const noKey = async (trx: Tx, userId: string) =>
  (await hasUserKey(trx, userId))
    ? new LockedError()
    : new NotConfiguredError();

// The client's own floor, so a tampered client cannot store weaker settings either.
const KDF_FLOOR = { memoryKiB: 19_456, iterations: 2, parallelism: 1 };
// The client's ceiling: its Argon2id reads each field as 32 bits, so larger values would wrap to a weaker cost.
const KDF_CEILING = { memoryKiB: 1_048_576, iterations: 64, parallelism: 16 };
const RECOVERY_CODES = 8;

// Byte lengths, [least, most]. A client wraps the 32-byte key with AES-KW (40)
// or AES-GCM with its nonce (60). The verifier is the 17-byte check sealed with its tag.
const LENGTHS = {
  dek: [32, 32],
  newDek: [32, 32],
  wrap: [40, 128],
  kdfSalt: [16, 64],
  verifier: [33, 33],
  verifierNonce: [12, 12],
  proofHash: [32, 32],
  proof: [16, 64],
} satisfies Record<string, [number, number]>;

const b64 = z.base64();
const wrapFields = {
  clientWrappedDek: b64,
  kdfSalt: b64,
  kdfParams: z.object({
    memoryKiB: z
      .number()
      .int()
      .min(KDF_FLOOR.memoryKiB)
      .max(KDF_CEILING.memoryKiB),
    iterations: z
      .number()
      .int()
      .min(KDF_FLOOR.iterations)
      .max(KDF_CEILING.iterations),
    parallelism: z
      .number()
      .int()
      .min(KDF_FLOOR.parallelism)
      .max(KDF_CEILING.parallelism),
  }),
};
const keyCheckFields = {
  ...wrapFields,
  verifier: b64,
  verifierNonce: b64,
  recovery: z
    .array(z.object({ wrappedDek: b64, proofHash: b64 }))
    .length(RECOVERY_CODES),
};
const setupBody = z.object({
  ...keyCheckFields,
  escrow: escrowInput.optional(),
});
const passphraseBody = z.object({ dek: b64, ...wrapFields });
const rotateBody = z.object({
  dek: b64,
  newDek: b64,
  ...keyCheckFields,
  escrow: escrowInput.optional(),
});
const recoveryBody = z.object({ dek: b64, recovery: keyCheckFields.recovery });

const invalid = (field: string) =>
  new HttpError(400, "INVALID_INPUT", `The input is not valid: ${field}`);

type SetupInput = z.infer<typeof setupBody>;
type WrapInput = Pick<SetupInput, "clientWrappedDek" | "kdfSalt" | "kdfParams">;
type RecoveryInput = SetupInput["recovery"];

/** Base64 fields as buffers, each refused outside its LENGTHS before any SQL. */
function decoder() {
  const decoded: Buffer[] = [];
  const bytes = (field: keyof typeof LENGTHS, value: string) => {
    const b = Buffer.from(value, "base64");
    decoded.push(b);
    const [least, most] = LENGTHS[field];
    if (b.length < least || b.length > most) throw invalid(field);
    return b;
  };
  return {
    bytes,
    wrap: (input: WrapInput) => ({
      clientWrappedDek: bytes("wrap", input.clientWrappedDek),
      kdfSalt: bytes("kdfSalt", input.kdfSalt),
      kdfParams: input.kdfParams,
    }),
    recovery: (entries: RecoveryInput) =>
      entries.map((r) => ({
        wrappedDek: bytes("wrap", r.wrappedDek),
        proofHash: bytes("proofHash", r.proofHash),
      })),
    clear: () => {
      for (const b of decoded) b.fill(0);
    },
  };
}

/** Runs `fn` with a decoder, then zero-fills every buffer it decoded. */
async function decoding<T>(
  fn: (d: ReturnType<typeof decoder>) => Promise<T>,
): Promise<T> {
  const d = decoder();
  try {
    return await fn(d);
  } finally {
    d.clear();
  }
}

// Only 0 to 7 hold a code. Any other index answers as a wrong proof does.
const RECOVERY_INDEX = /^[0-7]$/;

// Keyed by user id, judged by deps.now, held in this process: phase 1 runs one replica.
const KEY_MATERIAL_LIMIT = 10;
const KEY_MATERIAL_WINDOW_MS = 600_000;
const KEY_MATERIAL_USERS = 10_000;

/** True for at most `KEY_MATERIAL_LIMIT` calls per user in any window. */
function keyMaterialLimiter(now: () => number): (userId: string) => boolean {
  const recent = new Map<string, number[]>();
  return (userId) => {
    const t = now();
    const times = (recent.get(userId) ?? []).filter(
      (at) => t - at < KEY_MATERIAL_WINDOW_MS,
    );
    const allowed = times.length < KEY_MATERIAL_LIMIT;
    if (allowed) times.push(t);
    // Re-inserted, so the first entry is the user seen longest ago, dropped when full.
    recent.delete(userId);
    if (recent.size >= KEY_MATERIAL_USERS) {
      recent.delete(recent.keys().next().value as string);
    }
    recent.set(userId, times);
    return allowed;
  };
}

/**
 * Runs `fn` and appends its audit row, with `data` from its result, in one
 * transaction, so neither commits without the other. The log line follows the
 * commit, as the audit sink's does. The subject is the actor unless
 * `subjectId` names another, or null for none.
 */
export async function audited<T>(
  deps: ServerDeps,
  actor: Actor,
  type: AuditType,
  fn: (trx: Tx) => Promise<T>,
  data?: (result: T) => Record<string, unknown>,
  subjectId?: (result: T) => string | null,
): Promise<T> {
  let line: string | undefined;
  const out = await withUser(deps.db, actor.userId, async (trx) => {
    const result = await fn(trx);
    await appendAudit(
      trx,
      {
        type,
        actorId: actor.userId,
        subjectId: subjectId ? (subjectId(result) ?? undefined) : actor.userId,
        ...(data && { data: data(result) }),
      },
      (l) => {
        line = l;
      },
    );
    return result;
  });
  if (line !== undefined) deps.log(line);
  return out;
}

const escrowRequired = () =>
  new HttpError(
    422,
    "ESCROW_REQUIRED",
    "Escrow is in use here: send a share for each custodian",
  );

const alreadyConfigured = (e: unknown): never => {
  const { code, constraint } = (e ?? {}) as {
    code?: unknown;
    constraint?: unknown;
  };
  throw code === "23505" && constraint === "user_keys_pkey"
    ? new HttpError(409, "ALREADY_CONFIGURED", "The personal space is set up")
    : e;
};

/** Setup, key material, unlock, lock, status, key changes and recovery. Every route needs a session read from the database, and all but lock need HTTPS. */
export function personalRoutes(deps: ServerDeps) {
  const allowKeyMaterial = keyMaterialLimiter(deps.now);
  const pepper = deps.config.personalKeyPepper;

  const escrowActive = async (trx: Tx, userId: string, people: NamedPeople) =>
    listFor(deps, await currentCustodians(deps, trx, people), userId).active;

  /** A rotation's new key replaces the shares of the old one, or deletes them. It never joins anyone. */
  const rotateShares = async (
    trx: Tx,
    userId: string,
    escrow: EscrowInput | undefined,
    people: NamedPeople,
    log: (line: string) => void,
  ) => {
    const accepted = (await escrowMember(trx, userId))?.decision === "accepted";
    if (escrow !== undefined) {
      if (!accepted) {
        throw new HttpError(
          409,
          "ESCROW_NOT_JOINED",
          "You have not joined escrow",
        );
      }
      await storeShares(deps, trx, userId, escrow, people, log);
      return;
    }
    if (accepted && (await escrowActive(trx, userId, people))) {
      throw escrowRequired();
    }
    await clearShares(trx, userId, "stale");
  };

  return new Hono<AppEnv>()
    .use(
      "/api/personal/*",
      async (c, next) => {
        // Locking only drops a key, so it must work whatever the proxy sends.
        if (c.req.path !== "/api/personal/lock") requireSecure(deps, c);
        await next();
      },
      requireFreshSession(deps),
    )
    .get("/api/personal/status", async (c) => {
      const actor = c.get("actor");
      const stored = await withUser(deps.db, actor.userId, async (trx) => ({
        configured: await hasUserKey(trx, actor.userId),
        recoveryCodesLeft: await remainingRecoveryCodes(trx, actor.userId),
      }));
      return c.json({
        configured: stored.configured,
        unlocked: deps.unlock.has(callerOf(actor)),
        recoveryCodesLeft: stored.recoveryCodesLeft,
        idleSeconds: deps.config.personalIdleSeconds,
      });
    })
    .post("/api/personal/setup", async (c) => {
      const input = await readBody(c, setupBody);
      const actor = c.get("actor");
      const people = await namedPeople(deps);
      let joined: string | undefined;
      await decoding(async (d) => {
        const key = {
          ...d.wrap(input),
          verifier: d.bytes("verifier", input.verifier),
          verifierNonce: d.bytes("verifierNonce", input.verifierNonce),
          recovery: d.recovery(input.recovery),
        };
        await audited(deps, actor, "personal.setup", async (trx) => {
          await saveUserKey(trx, pepper, actor.userId, key).catch(
            alreadyConfigured,
          );
          // Set-up has no key on the server to confirm: the shares are of the key it just stored.
          if (input.escrow === undefined) {
            if (await escrowActive(trx, actor.userId, people)) {
              throw escrowRequired();
            }
            return;
          }
          const custodians = await storeShares(
            deps,
            trx,
            actor.userId,
            input.escrow,
            people,
            // A key set up a moment ago has no request to close.
            () => {},
          );
          await appendAudit(
            trx,
            {
              type: "escrow.joined",
              actorId: actor.userId,
              subjectId: actor.userId,
              data: { custodians },
            },
            (l) => {
              joined = l;
            },
          );
        });
      });
      if (joined !== undefined) deps.log(joined);
      return c.body(null, 204);
    })
    .post("/api/personal/passphrase", async (c) => {
      const input = await readBody(c, passphraseBody);
      const actor = c.get("actor");
      await decoding(async (d) => {
        const wrap = { dek: d.bytes("dek", input.dek), ...d.wrap(input) };
        await audited(deps, actor, "personal.passphrase-changed", (trx) =>
          replaceUserKeyWrap(trx, pepper, actor.userId, wrap),
        );
      });
      return c.body(null, 204);
    })
    .post("/api/personal/rotate", async (c) => {
      const input = await readBody(c, rotateBody);
      const actor = c.get("actor");
      const people = await namedPeople(deps);
      let closed: string | undefined;
      let emptied = 0;
      await decoding(async (d) => {
        const key = {
          dek: d.bytes("dek", input.dek),
          newDek: d.bytes("newDek", input.newDek),
          ...d.wrap(input),
          verifier: d.bytes("verifier", input.verifier),
          verifierNonce: d.bytes("verifierNonce", input.verifierNonce),
          recovery: d.recovery(input.recovery),
        };
        if (key.newDek.equals(key.dek)) throw invalid("newDek");
        // A verifier the new key cannot open would lock the user out for good.
        if (!(await opensVerifier(key.newDek, key))) throw invalid("verifier");
        await audited(deps, actor, "personal.rotated", async (trx) => {
          emptied = await rotateUserKey(trx, pepper, actor.userId, key);
          await rotateShares(trx, actor.userId, input.escrow, people, (l) => {
            closed = l;
          });
        });
      });
      if (closed !== undefined) deps.log(closed);
      if (emptied > 0)
        deps.log(
          `personal: a new key emptied ${emptied} finished answers that did not open`,
        );
      // After the commit: every session holds the old key, which now opens nothing.
      deps.keyBus.dropUser(actor.userId);
      return c.body(null, 204);
    })
    .post("/api/personal/recovery", async (c) => {
      const input = await readBody(c, recoveryBody);
      const actor = c.get("actor");
      await decoding(async (d) => {
        const codes = {
          dek: d.bytes("dek", input.dek),
          recovery: d.recovery(input.recovery),
        };
        await audited(deps, actor, "personal.recovery-replaced", (trx) =>
          replaceRecoveryCodes(trx, pepper, actor.userId, codes),
        );
      });
      return c.body(null, 204);
    })
    .post("/api/personal/recovery/:index", async (c) => {
      const input = await readBody(c, z.object({ proof: b64 }));
      const index = c.req.param("index");
      const actor = c.get("actor");
      // The wrap leaves only after its use and audit row commit. If either
      // fails, it is zero-filled here.
      let taken: Buffer | undefined;
      const wrap = await decoding(async (d) => {
        const proof = d.bytes("proof", input.proof);
        if (!RECOVERY_INDEX.test(index)) throw new RecoveryProofError();
        return audited(deps, actor, "personal.recovery-used", async (trx) => {
          taken = await takeRecoveryWrap(
            trx,
            pepper,
            actor.userId,
            Number(index),
            proof,
          );
          return taken;
        });
      }).catch((e: unknown) => {
        taken?.fill(0);
        throw e;
      });
      const wrappedDek = wrap.toString("base64");
      wrap.fill(0);
      return c.json({ wrappedDek });
    })
    .get("/api/personal/key-material", async (c) => {
      const actor = c.get("actor");
      if (!allowKeyMaterial(actor.userId)) {
        throw new HttpError(
          429,
          "RATE_LIMITED",
          "Too many requests for the key material. Try again later.",
        );
      }
      const m = await withUser(deps.db, actor.userId, (trx) =>
        loadKeyMaterial(trx, pepper, actor.userId),
      );
      if (m === null) throw new NotConfiguredError();
      return c.json({
        clientWrappedDek: m.clientWrappedDek.toString("base64"),
        kdfSalt: m.kdfSalt.toString("base64"),
        kdfParams: m.kdfParams,
      });
    })
    .post("/api/personal/unlock", async (c) => {
      const { dek: raw } = await readBody(c, z.object({ dek: b64 }));
      const dek = Buffer.from(raw, "base64");
      const actor = c.get("actor");
      let set = false;
      let closed: string | undefined;
      try {
        if (dek.length !== 32) throw invalid("dek");
        // Set under the personal lock, before commit, so a rotation waiting on
        // the lock commits after it and then drops this key with the rest.
        await audited(deps, actor, "personal.unlocked", async (trx) => {
          await confirmKey(trx, actor.userId, dek);
          const closedRequest = await closeRequest(trx, actor.userId);
          if (closedRequest !== null) {
            await appendAudit(
              trx,
              {
                type: `escrow.${closedRequest.outcome}`,
                actorId: actor.userId,
                subjectId: actor.userId,
                data: { requestId: closedRequest.requestId },
              },
              (l) => {
                closed = l;
              },
            );
          }
          deps.unlock.set(callerOf(actor), dek);
          set = true;
        });
      } catch (e) {
        if (set) {
          deps.unlock.drop(callerOf(actor));
          deps.background?.checkKeys();
        }
        throw e;
      } finally {
        dek.fill(0);
      }
      if (closed !== undefined) deps.log(closed);
      return c.body(null, 204);
    })
    .post("/api/personal/lock", (c) => {
      const actor = c.get("actor");
      deps.unlock.drop(callerOf(actor));
      deps.assistant?.checkKey(actor.userId);
      deps.background?.checkKeys();
      return c.body(null, 204);
    });
}
