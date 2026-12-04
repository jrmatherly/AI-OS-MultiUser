import {
  MAX_VAULT_BYTES,
  MAX_VAULT_CIPHERTEXT,
  MAX_VAULT_NOTES,
  VAULT_DELETED_SHOWN,
  VAULT_PAGE_BYTES,
} from "@aios/core/device";
import type { RequestUpstream } from "../transport/handler.js";

export type RemoteCode =
  | "SIGNED_OUT"
  | "NOT_A_MEMBER"
  | "UNREACHABLE"
  | "BAD_ANSWER"
  | "VAULT_OFF"
  | "VAULT_FULL"
  | "VAULT_EXISTS"
  | "VAULT_MISSING"
  | "NOTE_EXISTS"
  | "NOT_FOUND"
  | "BUSY";

const MESSAGES: Record<RemoteCode, string> = {
  SIGNED_OUT: "You are signed out. Sign in again, then open the vault.",
  NOT_A_MEMBER:
    "You are no longer a member of this organization. Ask an owner to add you again.",
  UNREACHABLE:
    "The server cannot be reached. Check the connection and try again.",
  BAD_ANSWER:
    "The server sent an answer the app cannot use. Try again, and tell an owner if it goes on.",
  VAULT_OFF:
    "The vault is turned off on this server. You can still read, export and delete your vault notes.",
  VAULT_FULL: "The vault is full. Delete notes to make room.",
  VAULT_EXISTS:
    "A vault already exists for this account. Type its vault recovery key to open it here.",
  VAULT_MISSING: "This account has no vault. Set one up first.",
  NOTE_EXISTS: "A note with this id already exists. Try again.",
  NOT_FOUND: "The note was not found. It may have been deleted.",
  BUSY: "Another change to your notes is still running. Try again in a moment.",
};

/** Its message is fixed per code, so it carries nothing from the request or the answer. */
export class RemoteError extends Error {
  constructor(readonly code: RemoteCode) {
    super(MESSAGES[code]);
  }
}

export class RemoteStaleError extends Error {
  constructor(readonly current: number) {
    super("The note has a newer revision");
  }
}

/** A deleted head is a mark: only `id` and `deleted` mean anything. */
export type Head = {
  id: string;
  revision: number;
  nonce: Buffer;
  ciphertext: Buffer;
  updatedAt: string;
  deleted: boolean;
};

export type Remote = {
  whoAmI(): Promise<{ userId: string; email: string } | null>;
  state(): Promise<{
    enabled: boolean;
    checkValue: Buffer | null;
    notes: number;
  }>;
  create(checkValue: Buffer): Promise<void>;
  deleteVault(): Promise<void>;
  /** `dropped`: live heads that failed their check, never passed on. */
  heads(
    since?: string,
  ): Promise<{ heads: Head[]; now: string; dropped: number }>;
  deleted(): Promise<Head[]>;
  insert(note: {
    id: string;
    nonce: Buffer;
    ciphertext: Buffer;
  }): Promise<{ updatedAt: string }>;
  append(
    id: string,
    rev: { baseRevision: number; nonce: Buffer; ciphertext: Buffer },
  ): Promise<{ revision: number; updatedAt: string }>;
  remove(id: string): Promise<void>;
  revisions(id: string): Promise<number[]>;
  revision(
    id: string,
    n: number,
  ): Promise<{ nonce: Buffer; ciphertext: Buffer }>;
};

const MiB = 1_048_576;
const base64Of = (bytes: number) => Math.ceil(bytes / 3) * 4;
// The server ends a page at the head that reaches VAULT_PAGE_BYTES, so one more of the largest size can follow.
const PAGE_ANSWER = base64Of(VAULT_PAGE_BYTES + MAX_VAULT_CIPHERTEXT) + MiB;
const REVISION_ANSWER = base64Of(MAX_VAULT_CIPHERTEXT) + MiB;
const MAX_PAGES = 200;
const MIN_CIPHERTEXT = 17;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const bad = () => new RemoteError("BAD_ANSWER");
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isRevision = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 1;
const isTime = (v: unknown): v is string =>
  typeof v === "string" && !Number.isNaN(Date.parse(v));
const bytesOf = (v: unknown): Buffer | undefined =>
  typeof v === "string" && BASE64.test(v)
    ? Buffer.from(v, "base64")
    : undefined;

/** The sealed bytes when both are the sizes a vault revision has. */
function sealedOf(v: Json): { nonce: Buffer; ciphertext: Buffer } | undefined {
  const nonce = bytesOf(v.nonce);
  const ciphertext = bytesOf(v.ciphertext);
  return nonce?.length === 12 &&
    ciphertext !== undefined &&
    ciphertext.length >= MIN_CIPHERTEXT &&
    ciphertext.length <= MAX_VAULT_CIPHERTEXT
    ? { nonce, ciphertext }
    : undefined;
}

function liveHead(v: unknown): Head | undefined {
  if (!isObject(v) || typeof v.id !== "string" || !UUID.test(v.id)) return;
  const sealed = sealedOf(v);
  if (!isRevision(v.revision) || !isTime(v.updatedAt) || sealed === undefined)
    return;
  return {
    id: v.id,
    revision: v.revision,
    ...sealed,
    updatedAt: v.updatedAt,
    deleted: false,
  };
}

const ANSWERS = new Map<string, [number, RemoteCode]>([
  ["NOT_A_MEMBER", [403, "NOT_A_MEMBER"]],
  ["VAULT_OFF", [403, "VAULT_OFF"]],
  ["VAULT_FULL", [409, "VAULT_FULL"]],
  ["VAULT_EXISTS", [409, "VAULT_EXISTS"]],
  ["VAULT_MISSING", [409, "VAULT_MISSING"]],
  ["NOTE_EXISTS", [409, "NOTE_EXISTS"]],
  ["PERSONAL_BUSY", [409, "BUSY"]],
  ["NOT_FOUND", [404, "NOT_FOUND"]],
]);

/** The server's vault routes. Every answer is bounded and checked before it is used. */
export function remoteOf(request: RequestUpstream): Remote {
  /** The answer's JSON when its status is `ok`, else the error it means. */
  async function call(
    ok: number,
    method: string,
    path: string,
    body?: unknown,
    maxBytes?: number,
  ): Promise<unknown> {
    let answer: { status: number; json: unknown };
    try {
      answer = await request(method, path, body, maxBytes);
    } catch (e) {
      throw new RemoteError(
        e instanceof RangeError ? "BAD_ANSWER" : "UNREACHABLE",
      );
    }
    const { status, json } = answer;
    if (status === ok) return json;
    if (status === 401) throw new RemoteError("SIGNED_OUT");
    // A proxy in front of the server answers these when it cannot reach it.
    if (status === 502 || status === 503 || status === 504)
      throw new RemoteError("UNREACHABLE");
    const error = isObject(json) && isObject(json.error) ? json.error : {};
    const current =
      isObject(json) && isObject(json.current) ? json.current : {};
    if (
      status === 409 &&
      error.code === "STALE_REVISION" &&
      isRevision(current.revision)
    ) {
      throw new RemoteStaleError(current.revision);
    }
    const known =
      typeof error.code === "string" ? ANSWERS.get(error.code) : undefined;
    throw known?.[0] === status ? new RemoteError(known[1]) : bad();
  }

  /** Every page of a listing: a cursor seen before, or more than MAX_PAGES, is a bad answer. */
  async function pages(
    path: string,
    query: Record<string, string>,
    take: (json: Json) => boolean,
  ): Promise<void> {
    const seen = new Set<string>();
    let after: string | undefined;
    for (let n = 0; n < MAX_PAGES; n++) {
      const q = new URLSearchParams({
        ...query,
        ...(after !== undefined && { after }),
      });
      const json = await call(
        200,
        "GET",
        `${path}?${q}`,
        undefined,
        PAGE_ANSWER,
      );
      if (!isObject(json) || !Array.isArray(json.notes)) throw bad();
      const { next } = json;
      if (next !== null && (typeof next !== "string" || seen.has(next)))
        throw bad();
      if (!take(json) || next === null) return;
      seen.add(next);
      after = next;
    }
    throw bad();
  }

  const id = (s: string) => encodeURIComponent(s);
  const done = async (p: Promise<unknown>) => {
    await p;
  };

  return {
    async whoAmI() {
      let json: unknown;
      try {
        json = await call(200, "GET", "/api/me");
      } catch (e) {
        if (e instanceof RemoteError && e.code === "SIGNED_OUT") return null;
        throw e;
      }
      const user = isObject(json) && isObject(json.user) ? json.user : {};
      if (typeof user.id !== "string" || typeof user.email !== "string")
        throw bad();
      return { userId: user.id, email: user.email };
    },

    async state() {
      const json = await call(200, "GET", "/api/vault");
      if (!isObject(json)) throw bad();
      const checkValue =
        json.checkValue === null ? null : bytesOf(json.checkValue);
      if (
        typeof json.enabled !== "boolean" ||
        (checkValue !== null && checkValue?.length !== 32) ||
        !Number.isSafeInteger(json.notes) ||
        (json.notes as number) < 0
      ) {
        throw bad();
      }
      return {
        enabled: json.enabled,
        checkValue,
        notes: json.notes as number,
      };
    },

    create: (checkValue) =>
      done(
        call(201, "POST", "/api/vault", {
          checkValue: checkValue.toString("base64"),
        }),
      ),

    deleteVault: () =>
      done(call(204, "DELETE", "/api/vault", { confirm: "delete my vault" })),

    async heads(since) {
      const heads: Head[] = [];
      let now: string | undefined;
      let live = 0;
      let bytes = 0;
      let dropped = 0;
      await pages(
        "/api/vault/notes",
        since === undefined ? {} : { since },
        (json) => {
          if (!isTime(json.now)) throw bad();
          // The first page's time: a change after it comes again in the next refresh.
          now ??= json.now;
          for (const v of json.notes as unknown[]) {
            if (isObject(v) && v.deleted === true) {
              if (
                since !== undefined &&
                typeof v.id === "string" &&
                UUID.test(v.id)
              )
                heads.push({
                  id: v.id,
                  revision: 0,
                  nonce: Buffer.alloc(0),
                  ciphertext: Buffer.alloc(0),
                  updatedAt: "",
                  deleted: true,
                });
              continue;
            }
            if (++live > MAX_VAULT_NOTES) throw bad();
            const h = liveHead(v);
            if (h === undefined) {
              dropped++;
              continue;
            }
            bytes += h.ciphertext.length;
            // The server refuses a vault past MAX_VAULT_BYTES, so twice that is a hostile answer.
            if (bytes > 2 * MAX_VAULT_BYTES) throw bad();
            heads.push(h);
          }
          return true;
        },
      );
      return { heads, now: now as string, dropped };
    },

    async deleted() {
      const heads: Head[] = [];
      let seen = 0;
      await pages("/api/vault/deleted", {}, (json) => {
        for (const v of json.notes as unknown[]) {
          if (++seen > VAULT_DELETED_SHOWN) return false;
          const h = liveHead(v);
          if (h !== undefined) heads.push({ ...h, deleted: true });
        }
        return seen < VAULT_DELETED_SHOWN;
      });
      return heads;
    },

    async insert(note) {
      const json = await call(201, "POST", "/api/vault/notes", {
        id: note.id,
        nonce: note.nonce.toString("base64"),
        ciphertext: note.ciphertext.toString("base64"),
      });
      if (!isObject(json) || !isTime(json.updatedAt)) throw bad();
      return { updatedAt: json.updatedAt };
    },

    async append(noteId, rev) {
      const json = await call(200, "PUT", `/api/vault/notes/${id(noteId)}`, {
        baseRevision: rev.baseRevision,
        nonce: rev.nonce.toString("base64"),
        ciphertext: rev.ciphertext.toString("base64"),
      });
      if (
        !isObject(json) ||
        !isRevision(json.revision) ||
        !isTime(json.updatedAt)
      )
        throw bad();
      return { revision: json.revision, updatedAt: json.updatedAt };
    },

    remove: (noteId) =>
      done(call(204, "DELETE", `/api/vault/notes/${id(noteId)}`)),

    async revisions(noteId) {
      const json = await call(
        200,
        "GET",
        `/api/vault/notes/${id(noteId)}/revisions`,
      );
      const list = isObject(json) ? json.revisions : undefined;
      if (!Array.isArray(list)) throw bad();
      return list.map((r: unknown) => {
        if (!isObject(r) || !isRevision(r.revision)) throw bad();
        return r.revision;
      });
    },

    async revision(noteId, n) {
      const json = await call(
        200,
        "GET",
        `/api/vault/notes/${id(noteId)}/revisions/${n}`,
        undefined,
        REVISION_ANSWER,
      );
      const sealed = isObject(json) ? sealedOf(json) : undefined;
      if (sealed === undefined) throw bad();
      return sealed;
    },
  };
}
