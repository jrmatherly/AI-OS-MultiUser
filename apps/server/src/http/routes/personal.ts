import {
  type Actor,
  type AuditType,
  appendAudit,
  type Caller,
  checkDek,
  hasUserKey,
  isLocalhost,
  loadKeyMaterial,
  NotConfiguredError,
  remainingRecoveryCodes,
  saveUserKey,
  type Tx,
  withUser,
} from "@aios/core";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { ServerDeps } from "../../deps.js";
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

// The client's own floor, so a tampered client cannot store weaker settings either.
const KDF_FLOOR = { memoryKiB: 19_456, iterations: 2, parallelism: 1 };
const RECOVERY_CODES = 8;

// Byte lengths, [least, most]. A client wraps the 32-byte key with AES-KW (40)
// or AES-GCM with its nonce (60). The verifier is the 17-byte check sealed with its tag.
const LENGTHS = {
  wrap: [40, 128],
  kdfSalt: [16, 64],
  verifier: [33, 33],
  verifierNonce: [12, 12],
  proofHash: [32, 32],
} satisfies Record<string, [number, number]>;

const b64 = z.base64();
const setupBody = z.object({
  clientWrappedDek: b64,
  kdfSalt: b64,
  kdfParams: z.object({
    memoryKiB: z.number().int().min(KDF_FLOOR.memoryKiB),
    iterations: z.number().int().min(KDF_FLOOR.iterations),
    parallelism: z.number().int().min(KDF_FLOOR.parallelism),
  }),
  verifier: b64,
  verifierNonce: b64,
  recovery: z
    .array(z.object({ wrappedDek: b64, proofHash: b64 }))
    .length(RECOVERY_CODES),
});

const invalid = (field: string) =>
  new HttpError(400, "INVALID_INPUT", `The input is not valid: ${field}`);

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
 * Runs `fn` and appends its audit row in one transaction, so neither commits
 * without the other. The log line follows the commit, as the audit sink's does.
 */
async function audited<T>(
  deps: ServerDeps,
  actor: Actor,
  type: AuditType,
  fn: (trx: Tx) => Promise<T>,
): Promise<T> {
  let line: string | undefined;
  const out = await withUser(deps.db, actor.userId, async (trx) => {
    const result = await fn(trx);
    await appendAudit(
      trx,
      { type, actorId: actor.userId, subjectId: actor.userId },
      (l) => {
        line = l;
      },
    );
    return result;
  });
  if (line !== undefined) deps.log(line);
  return out;
}

const alreadyConfigured = (e: unknown): never => {
  const { code, constraint } = (e ?? {}) as {
    code?: unknown;
    constraint?: unknown;
  };
  throw code === "23505" && constraint === "user_keys_pkey"
    ? new HttpError(409, "ALREADY_CONFIGURED", "The personal space is set up")
    : e;
};

/** Setup, key material, unlock, lock and status. Every route needs a session read from the database, and all but lock need HTTPS. */
export function personalRoutes(deps: ServerDeps) {
  const allowKeyMaterial = keyMaterialLimiter(deps.now);
  const pepper = deps.config.personalKeyPepper;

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
      const decoded: Buffer[] = [];
      const bytes = (field: keyof typeof LENGTHS, value: string) => {
        const b = Buffer.from(value, "base64");
        decoded.push(b);
        const [least, most] = LENGTHS[field];
        if (b.length < least || b.length > most) throw invalid(field);
        return b;
      };
      try {
        // Every length is checked before any SQL.
        const key = {
          clientWrappedDek: bytes("wrap", input.clientWrappedDek),
          kdfSalt: bytes("kdfSalt", input.kdfSalt),
          kdfParams: input.kdfParams,
          verifier: bytes("verifier", input.verifier),
          verifierNonce: bytes("verifierNonce", input.verifierNonce),
          recovery: input.recovery.map((r) => ({
            wrappedDek: bytes("wrap", r.wrappedDek),
            proofHash: bytes("proofHash", r.proofHash),
          })),
        };
        const actor = c.get("actor");
        await audited(deps, actor, "personal.setup", (trx) =>
          saveUserKey(trx, pepper, actor.userId, key).catch(alreadyConfigured),
        );
      } finally {
        for (const b of decoded) b.fill(0);
      }
      return c.body(null, 204);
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
      try {
        if (dek.length !== 32) throw invalid("dek");
        const actor = c.get("actor");
        await audited(deps, actor, "personal.unlocked", async (trx) => {
          if (await checkDek(trx, actor.userId, dek)) return;
          if (!(await hasUserKey(trx, actor.userId))) {
            throw new NotConfiguredError();
          }
          throw new HttpError(
            401,
            "WRONG_KEY",
            "This key does not open your personal space",
          );
        });
        deps.unlock.set(callerOf(actor), dek);
      } finally {
        dek.fill(0);
      }
      return c.body(null, 204);
    })
    .post("/api/personal/lock", (c) => {
      deps.unlock.drop(callerOf(c.get("actor")));
      return c.body(null, 204);
    });
}
