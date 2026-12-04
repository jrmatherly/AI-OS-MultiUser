import { createHash } from "node:crypto";
import {
  appendAudit,
  closeRequest,
  EscrowNotAllowedError,
  escrowMember,
  fingerprintOf,
  listCustodians,
  rotationDue,
  setShares,
  type Tx,
  usableShares,
} from "@aios/core";
import { z } from "zod";
import type { ServerDeps } from "../deps.js";
import { HttpError } from "../http/errors.js";

export type CustodianView = {
  userId: string;
  name: string;
  email: string;
  keyFingerprint: string;
};
export type EscrowView = {
  mode: "codes" | "escrow";
  threshold: number;
  /** For this caller: mode is escrow and `keys` holds at least `threshold` entries. */
  active: boolean;
  /** The current custodians, in the settings' order. */
  custodians: CustodianView[];
  /** Base64, the current custodians other than the caller. */
  keys: { userId: string; publicKey: string }[];
  /** Null unless active. */
  listHash: string | null;
  me: {
    decision: "accepted" | "refused" | "ended" | null;
    current: boolean;
    shares: number;
    usable: number;
    threshold: number | null;
    ended: string | null;
    /** A recovery completed since the person's data key last changed: the next unlock replaces it. */
    rotationDue: boolean;
  };
};

type Current = CustodianView & { publicKey: Buffer };

/** The length of a key's fingerprint, here and in the settings. */
export const FINGERPRINT_CHARS = 26;
/** A share sealed in the browser to one custodian's key. */
export const SEALED_SHARE = 93;

export const keyFingerprint = (key: Buffer) =>
  fingerprintOf(key, FINGERPRINT_CHARS);

/** The one comparison of a stored key with the fingerprint the settings name. */
export const keyMatches = (
  key: Buffer | null | undefined,
  fingerprint: string,
) => key != null && keyFingerprint(key) === fingerprint;

const rolesOf = (role: string | null | undefined) => role?.split(",") ?? [];

/** Neither owner nor administrator by the member row or the user row. */
export const mayBeCustodian = (
  memberRole: string | null | undefined,
  userRole: string | null | undefined,
) =>
  !rolesOf(memberRole).some((r) => r === "owner" || r === "admin") &&
  !rolesOf(userRole).includes("admin");

/** The auth rows of the people the settings name. */
export type NamedPeople = {
  users: {
    id: string;
    name: string;
    email: string;
    role?: string | null;
    banned?: boolean | null;
  }[];
  members: { userId: string; role: string }[];
};

/**
 * Reads the auth rows `currentCustodians` needs. Call it before opening the
 * transaction: on PGlite the auth adapter waits for the one connection a
 * `withUser` transaction holds.
 */
export async function namedPeople(deps: ServerDeps): Promise<NamedPeople> {
  const ids = deps.config.recovery.custodians.map((n) => n.userId);
  if (ids.length === 0) return { users: [], members: [] };
  const { adapter } = await deps.auth.$context;
  const where = (field: string) => [
    { field, value: ids, operator: "in" as const },
  ];
  return {
    users: await adapter.findMany({ model: "user", where: where("id") }),
    members: await adapter.findMany({
      model: "member",
      where: where("userId"),
    }),
  };
}

/**
 * The current custodians, in the settings' order: what the database's test
 * asks (pinned, a key in use, a member who is neither owner nor administrator,
 * not banned), and that the key's fingerprint is the one the settings name.
 * `pinned` alone is not trusted: the application role can set it through the
 * sweep.
 */
export async function currentCustodians(
  deps: ServerDeps,
  trx: Tx,
  { users, members }: NamedPeople,
): Promise<Current[]> {
  const named = deps.config.recovery.custodians;
  if (named.length === 0) return [];
  const rows = new Map((await listCustodians(trx)).map((c) => [c.userId, c]));
  return named.flatMap(({ userId, fingerprint }) => {
    const key = rows.get(userId);
    const user = users.find((u) => u.id === userId);
    const member = members.find((m) => m.userId === userId);
    if (
      key?.pinned !== true ||
      key.publicKey === null ||
      !keyMatches(key.publicKey, fingerprint) ||
      user === undefined ||
      user.banned === true ||
      member === undefined ||
      !mayBeCustodian(member.role, user.role)
    ) {
      return [];
    }
    return [
      {
        userId,
        name: user.name,
        email: user.email,
        keyFingerprint: fingerprint,
        publicKey: key.publicKey,
      },
    ];
  });
}

/** SHA-256, hex, over the threshold and the sorted "<userId>:<base64 key>" lines of every current custodian, the caller included, so one deployment state has one hash. */
export function listHashOf(
  threshold: number,
  custodians: { userId: string; publicKey: string }[],
): string {
  const lines = custodians.map((c) => `${c.userId}:${c.publicKey}`).sort();
  return createHash("sha256")
    .update([String(threshold), ...lines].join("\n"))
    .digest("hex");
}

/** The list a member splits their key over, and its hash, from `current`. */
export function listFor(
  deps: ServerDeps,
  current: Current[],
  userId: string,
): Pick<EscrowView, "active" | "keys" | "listHash"> {
  const { mode, threshold } = deps.config.recovery;
  const all = current.map((c) => ({
    userId: c.userId,
    publicKey: c.publicKey.toString("base64"),
  }));
  const keys = all.filter((k) => k.userId !== userId);
  const active = mode === "escrow" && keys.length >= threshold;
  return { active, keys, listHash: active ? listHashOf(threshold, all) : null };
}

/** The hash a member who joined under the present custodians holds, or null under codes. */
export const deploymentHash = (deps: ServerDeps, current: Current[]) =>
  deps.config.recovery.mode === "escrow"
    ? listHashOf(
        deps.config.recovery.threshold,
        current.map((c) => ({
          userId: c.userId,
          publicKey: c.publicKey.toString("base64"),
        })),
      )
    : null;

export async function viewIn(
  deps: ServerDeps,
  trx: Tx,
  userId: string,
  people: NamedPeople,
): Promise<EscrowView> {
  const current = await currentCustodians(deps, trx, people);
  const list = listFor(deps, current, userId);
  const member = await escrowMember(trx, userId);
  const usable = await usableShares(trx, userId);
  return {
    mode: deps.config.recovery.mode,
    threshold: deps.config.recovery.threshold,
    ...list,
    custodians: current.map(({ userId, name, email, keyFingerprint }) => ({
      userId,
      name,
      email,
      keyFingerprint,
    })),
    me: {
      decision: member?.decision ?? null,
      current:
        member?.decision === "accepted" &&
        member.threshold !== null &&
        usable >= member.threshold &&
        list.listHash !== null &&
        member.listHash === list.listHash,
      shares: member?.shares ?? 0,
      usable,
      threshold: member?.threshold ?? null,
      ended: member?.endedAt?.toISOString() ?? null,
      rotationDue: await rotationDue(trx, userId),
    },
  };
}

export const escrowInput = z.object({
  listHash: z.string().max(128),
  shares: z
    .array(
      z.object({ custodianId: z.string().min(1).max(256), sealed: z.base64() }),
    )
    .max(16),
});
export type EscrowInput = z.infer<typeof escrowInput>;

/**
 * Stores the caller's shares once `input` matches what the caller is offered
 * now: escrow active, the same list hash, and one share for each key. Returns
 * how many shares. An open request closes first, as an unlock closes it, and
 * `log` gets its audit line to write after the commit.
 */
export async function storeShares(
  deps: ServerDeps,
  trx: Tx,
  userId: string,
  input: EscrowInput,
  people: NamedPeople,
  log: (line: string) => void,
): Promise<number> {
  const shares = input.shares.map((s) => {
    const sealed = Buffer.from(s.sealed, "base64");
    if (sealed.length !== SEALED_SHARE) {
      throw new HttpError(
        400,
        "INVALID_INPUT",
        "The input is not valid: escrow",
      );
    }
    return { custodianId: s.custodianId, sealed };
  });
  const list = listFor(
    deps,
    await currentCustodians(deps, trx, people),
    userId,
  );
  if (!list.active) {
    throw new HttpError(409, "ESCROW_NOT_ACTIVE", "Escrow is not in use");
  }
  if (input.listHash !== list.listHash) throw listChanged();
  const offered = new Set(list.keys.map((k) => k.userId));
  const sent = new Set(shares.map((s) => s.custodianId));
  if (
    shares.length !== offered.size ||
    sent.size !== offered.size ||
    ![...sent].every((id) => offered.has(id))
  ) {
    throw new HttpError(
      422,
      "ESCROW_SHARES",
      "Send one share for each custodian offered",
    );
  }
  // Answers after a new split would mix two splits.
  const closed = await closeRequest(trx, userId);
  if (closed !== null) {
    await appendAudit(
      trx,
      {
        type: `escrow.${closed.outcome}`,
        actorId: userId,
        subjectId: userId,
        data: { requestId: closed.requestId },
      },
      log,
    );
  }
  await setShares(trx, deps.config.personalKeyPepper, userId, {
    listHash: input.listHash,
    threshold: deps.config.recovery.threshold,
    shares,
  }).catch((e: unknown) => {
    // Key and count were checked above: the database refused a custodian who stopped being current after `people` was read.
    throw e instanceof EscrowNotAllowedError ? listChanged() : e;
  });
  return shares.length;
}

const listChanged = () =>
  new HttpError(
    409,
    "ESCROW_LIST_CHANGED",
    "The custodians changed. Load the list again.",
  );
