import {
  type Actor,
  createNote,
  deleteNote,
  getNote,
  getRevision,
  listNotes,
  listRevisions,
  moveNote,
  NotFoundError,
  type Target,
  type Tx,
  updateNote,
  withUser,
} from "@aios/core";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { ServerDeps } from "../../deps.js";
import { HttpError, readBody } from "../errors.js";
import { type AppEnv, requireFreshSession } from "../session.js";
import { requireFolderOn } from "./folder.js";
import { requireSecure, withKey } from "./personal.js";

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Nine digits stays inside the revision column's int.
const REVISION = /^[1-9]\d{0,8}$/;

export const target = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("org") }),
  z.object({ scope: z.literal("team"), teamId: z.string() }),
  z.object({ scope: z.literal("personal") }),
]);

// PostgreSQL text cannot hold NUL. The path's own check is the repository's, so it answers INVALID_PATH.
export const text = z.string().refine((s) => !s.includes("\u0000"));
export const title = text.max(1000);

const noteFields = {
  title,
  body: text,
  // Kept for personal notes, inside the ciphertext, which these bound.
  tags: z.array(z.string().max(200)).max(100).optional(),
};

const createBody = z
  .object({
    path: z.string(),
    ...noteFields,
    automation: z.literal(true).optional(),
  })
  .and(target)
  .refine((n) => !n.automation || n.scope === "personal", {
    path: ["automation"],
  });

const moveBody = z.object({ to: z.enum(["automation", "standard"]) });

export const updateBody = z.object({
  // One below int's maximum, since the save stores baseRevision + 1.
  baseRevision: z.number().int().min(1).max(2_147_483_646),
  path: z.string().optional(),
  ...noteFields,
  title: title.optional(),
});

/** The scope a request names. A personal one is always the actor's own, and needs HTTPS. */
export function targetOf(
  deps: ServerDeps,
  c: Context<AppEnv>,
  t: z.infer<typeof target>,
): Target {
  if (t.scope === "team") return { scope: "team", teamId: t.teamId };
  if (t.scope === "org") return { scope: "org" };
  requireSecure(deps, c);
  return { scope: "personal", ownerId: c.get("actor").userId };
}

// A malformed id or revision answers as a hidden note does, before any query.
function noteId(c: Context<AppEnv>): string {
  const id = c.req.param("id") ?? "";
  if (!UUID.test(id)) throw new NotFoundError();
  return id;
}

function revisionOf(c: Context<AppEnv>): number {
  const n = c.req.param("n") ?? "";
  if (!REVISION.test(n)) throw new NotFoundError();
  return Number(n);
}

/**
 * Notes in every scope. The actor is the member gate's, never the body's or
 * the session's active team, and a personal target is always the actor's own.
 * The session is read from the database, since these routes can touch the
 * personal space. A personal id over plain HTTP answers as a locked one does.
 */
export function noteRoutes(deps: ServerDeps) {
  const member = requireFreshSession(deps);
  const as = <T>(
    c: Context<AppEnv>,
    fn: (trx: Tx, actor: Actor, dek: () => Buffer | undefined) => Promise<T>,
  ) => {
    const actor = c.get("actor");
    return withKey(deps, c, (dek) =>
      withUser(deps.db, actor.userId, (trx) => fn(trx, actor, dek)),
    );
  };

  return new Hono<AppEnv>()
    .get("/api/notes", member, async (c) => {
      const q = target.safeParse(c.req.query());
      if (!q.success) {
        throw new HttpError(
          400,
          "INVALID_INPUT",
          "The input is not valid: scope, teamId",
        );
      }
      const t = targetOf(deps, c, q.data);
      const notes = await as(c, (trx, actor, dek) =>
        listNotes(trx, actor, t, dek),
      );
      return c.json({ notes });
    })
    .post("/api/notes", member, async (c) => {
      const input = await readBody(c, createBody);
      const t = targetOf(deps, c, input);
      const note = await as(c, async (trx, actor, dek) => {
        // A locked space is core's to refuse, here and in a move, as it is for any note.
        if (input.automation && dek() !== undefined) {
          await requireFolderOn(deps, trx, actor.userId);
        }
        return createNote(trx, actor, t, input, dek);
      });
      return c.json(note, 201);
    })
    .get("/api/notes/:id", member, async (c) => {
      const id = noteId(c);
      return c.json(
        await as(c, (trx, actor, dek) => getNote(trx, actor, id, dek)),
      );
    })
    .put("/api/notes/:id", member, async (c) => {
      const id = noteId(c);
      const input = await readBody(c, updateBody);
      return c.json(
        await as(c, (trx, actor, dek) =>
          updateNote(trx, actor, id, input, dek),
        ),
      );
    })
    .delete("/api/notes/:id", member, async (c) => {
      const id = noteId(c);
      await as(c, (trx, actor, dek) => deleteNote(trx, actor, id, dek));
      return c.body(null, 204);
    })
    .post("/api/notes/:id/move", member, async (c) => {
      const id = noteId(c);
      const { to } = await readBody(c, moveBody);
      return c.json(
        await as(c, async (trx, actor, dek) => {
          if (to === "automation" && dek() !== undefined) {
            await requireFolderOn(deps, trx, actor.userId);
          }
          return moveNote(trx, actor, id, to, dek);
        }),
      );
    })
    .get("/api/notes/:id/revisions", member, async (c) => {
      const id = noteId(c);
      const revisions = await as(c, (trx, actor, dek) =>
        listRevisions(trx, actor, id, dek),
      );
      return c.json({ revisions });
    })
    .get("/api/notes/:id/revisions/:n", member, async (c) => {
      const id = noteId(c);
      const n = revisionOf(c);
      return c.json(
        await as(c, (trx, actor, dek) => getRevision(trx, actor, id, n, dek)),
      );
    });
}
