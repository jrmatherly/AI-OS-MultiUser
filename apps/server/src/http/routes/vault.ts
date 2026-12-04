import {
  appendVaultRevision,
  createVault,
  deletedVaultNotes,
  deleteVault,
  deleteVaultNote,
  insertVaultNote,
  MAX_VAULT_CIPHERTEXT,
  NotFoundError,
  sql,
  type Tx,
  type VaultHead,
  vaultHeads,
  vaultRevision,
  vaultRevisions,
  vaultState,
  withUser,
} from "@aios/core";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { ServerDeps } from "../../deps.js";
import { HttpError, readBody } from "../errors.js";
import { type AppEnv, requireFreshSession } from "../session.js";
import { audited, requireSecure } from "./personal.js";

const b64 = z.base64();
const sealedFields = { nonce: b64, ciphertext: b64 };
// A tag of 16 bytes and at least one byte of text.
const MIN_CIPHERTEXT = 17;

const invalid = (field: string) =>
  new HttpError(400, "INVALID_INPUT", `The input is not valid: ${field}`);

/** The nonce and ciphertext as bytes, or 400 before any SQL sees them. */
function sealedOf(input: { nonce: string; ciphertext: string }) {
  const nonce = Buffer.from(input.nonce, "base64");
  if (nonce.length !== 12) throw invalid("nonce");
  const ciphertext = Buffer.from(input.ciphertext, "base64");
  if (
    ciphertext.length < MIN_CIPHERTEXT ||
    ciphertext.length > MAX_VAULT_CIPHERTEXT
  ) {
    throw invalid("ciphertext");
  }
  return { nonce, ciphertext };
}

const isUuid = (v: string) => z.uuid().safeParse(v).success;

/** A note id from the path, or 404 before any SQL sees a malformed one. */
const noteId = (raw: string) => {
  if (!isUuid(raw)) throw new NotFoundError();
  return raw;
};

const REVISION = /^[1-9][0-9]{0,8}$/;

const headView = (h: VaultHead) => ({
  id: h.id,
  revision: h.revision,
  nonce: h.nonce.toString("base64"),
  ciphertext: h.ciphertext.toString("base64"),
  updatedAt: h.updatedAt.toISOString(),
  deleted: h.deleted,
});

const notesText = (n: number) =>
  n === 0
    ? "It held no notes."
    : n === 1
      ? "It held 1 note."
      : `It held ${n} notes.`;

/** Every route needs HTTPS and a session read from the database. Writes need the vault on; reads and deletes do not. */
export function vaultRoutes(deps: ServerDeps) {
  const server = new URL(deps.config.publicUrl).host;

  const requireOn = () => {
    if (!deps.config.vault) {
      throw new HttpError(
        403,
        "VAULT_OFF",
        "The vault is turned off on this server.",
      );
    }
  };

  const asActor = <T>(
    c: Context<AppEnv>,
    fn: (trx: Tx, userId: string) => Promise<T>,
  ) => {
    const { userId } = c.get("actor");
    return withUser(deps.db, userId, (trx) => fn(trx, userId));
  };

  /** Tells the person their vault went. A failed send changes nothing else. */
  const tellDeleted = async (to: string | undefined, notes: number) => {
    if (deps.mail === undefined || to === undefined) return;
    const time = new Date(deps.now()).toUTCString();
    try {
      await deps.mail.send({
        to,
        subject: "Your vault was deleted",
        text: `Your vault was deleted from ${server} at ${time}. ${notesText(notes)} Deleted vault notes, recently deleted ones included, cannot be brought back. If you did not do this, someone is using your account. Tell an owner now.`,
      });
    } catch {
      // The error can carry the address.
      deps.log(
        "vault: the mail telling a person their vault was deleted failed",
      );
    }
  };

  return new Hono<AppEnv>()
    .use(
      "/api/vault/*",
      async (c, next) => {
        requireSecure(deps, c);
        await next();
      },
      requireFreshSession(deps),
    )
    .get("/api/vault", async (c) => {
      const state = await asActor(c, vaultState);
      return c.json({
        enabled: deps.config.vault,
        checkValue: state.checkValue?.toString("base64") ?? null,
        notes: state.notes,
      });
    })
    .post("/api/vault", async (c) => {
      requireOn();
      const input = await readBody(c, z.object({ checkValue: b64 }));
      const checkValue = Buffer.from(input.checkValue, "base64");
      if (checkValue.length !== 32) throw invalid("checkValue");
      const actor = c.get("actor");
      await audited(deps, actor, "vault.created", (trx) =>
        createVault(trx, actor.userId, checkValue),
      );
      return c.body(null, 201);
    })
    .delete("/api/vault", async (c) => {
      await readBody(c, z.object({ confirm: z.literal("delete my vault") }));
      const actor = c.get("actor");
      const count = await audited(
        deps,
        actor,
        "vault.deleted",
        (trx) => deleteVault(trx, actor.userId),
        (n) => ({ count: n }),
      );
      await tellDeleted(c.get("session")?.user.email, count);
      return c.body(null, 204);
    })
    .get("/api/vault/notes", async (c) => {
      const since = c.req.query("since");
      const after = c.req.query("after");
      const sinceDate = since === undefined ? undefined : new Date(since);
      if (sinceDate !== undefined && Number.isNaN(sinceDate.getTime())) {
        throw invalid("since");
      }
      if (after !== undefined && !isUuid(after)) throw invalid("after");
      const { page, now } = await asActor(c, async (trx, userId) => ({
        // A save begun before this read and committed after it carries an earlier updated_at, so a device asks again from before this time.
        now: (await sql<{ now: Date }>`select now() as now`.execute(trx))
          .rows[0]?.now as Date,
        page: await vaultHeads(trx, userId, { since: sinceDate, after }),
      }));
      return c.json({
        notes: page.notes.map(headView),
        next: page.next,
        now: now.toISOString(),
      });
    })
    .get("/api/vault/deleted", async (c) => {
      const after = c.req.query("after");
      if (after !== undefined && !isUuid(after)) throw invalid("after");
      const page = await asActor(c, (trx, userId) =>
        deletedVaultNotes(trx, userId, { after }),
      );
      return c.json({ notes: page.notes.map(headView), next: page.next });
    })
    .post("/api/vault/notes", async (c) => {
      requireOn();
      const input = await readBody(
        c,
        z.object({ id: z.uuid(), ...sealedFields }),
      );
      const sealed = sealedOf(input);
      const saved = await asActor(c, (trx, userId) =>
        insertVaultNote(trx, userId, { id: input.id, ...sealed }),
      );
      return c.json(
        { revision: saved.revision, updatedAt: saved.updatedAt.toISOString() },
        201,
      );
    })
    .put("/api/vault/notes/:id", async (c) => {
      requireOn();
      const id = noteId(c.req.param("id"));
      const input = await readBody(
        c,
        z.object({ baseRevision: z.number().int().min(1), ...sealedFields }),
      );
      const sealed = sealedOf(input);
      const saved = await asActor(c, (trx, userId) =>
        appendVaultRevision(trx, userId, id, {
          baseRevision: input.baseRevision,
          ...sealed,
        }),
      );
      return c.json({
        revision: saved.revision,
        updatedAt: saved.updatedAt.toISOString(),
      });
    })
    .delete("/api/vault/notes/:id", async (c) => {
      const id = noteId(c.req.param("id"));
      await asActor(c, (trx, userId) => deleteVaultNote(trx, userId, id));
      return c.body(null, 204);
    })
    .get("/api/vault/notes/:id/revisions", async (c) => {
      const id = noteId(c.req.param("id"));
      const revisions = await asActor(c, (trx, userId) =>
        vaultRevisions(trx, userId, id),
      );
      return c.json({
        revisions: revisions.map((r) => ({
          revision: r.revision,
          createdAt: r.createdAt.toISOString(),
          size: r.size,
        })),
      });
    })
    .get("/api/vault/notes/:id/revisions/:n", async (c) => {
      const id = noteId(c.req.param("id"));
      const n = c.req.param("n");
      if (!REVISION.test(n)) throw new NotFoundError();
      const r = await asActor(c, (trx, userId) =>
        vaultRevision(trx, userId, id, Number(n)),
      );
      return c.json({
        nonce: r.nonce.toString("base64"),
        ciphertext: r.ciphertext.toString("base64"),
      });
    });
}
