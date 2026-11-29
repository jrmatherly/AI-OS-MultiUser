import {
  type Actor,
  createNote,
  deleteNote,
  getNote,
  getRevision,
  listNotes,
  listRevisions,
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
import { type AppEnv, requireMember } from "../session.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Nine digits stays inside the revision column's int.
const REVISION = /^[1-9]\d{0,8}$/;

const target = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("org") }),
  z.object({ scope: z.literal("team"), teamId: z.string() }),
]);

// PostgreSQL text cannot hold NUL. The path's own check is the repository's, so it answers INVALID_PATH.
const text = z.string().refine((s) => !s.includes("\u0000"));
const title = text.max(1000);

const noteFields = {
  title,
  body: text,
  tags: z.array(z.string()).optional(),
};

const createBody = z.object({ path: z.string(), ...noteFields }).and(target);

const updateBody = z.object({
  // One below int's maximum, since the save stores baseRevision + 1.
  baseRevision: z.number().int().min(1).max(2_147_483_646),
  path: z.string().optional(),
  ...noteFields,
  title: title.optional(),
});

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

/** Organization and team notes. The actor is the member gate's, never the body's or the session's active team. */
export function noteRoutes(deps: ServerDeps) {
  const member = requireMember(deps);
  const as = <T>(
    c: Context<AppEnv>,
    fn: (trx: Tx, actor: Actor) => Promise<T>,
  ) => {
    const actor = c.get("actor");
    return withUser(deps.db, actor.userId, (trx) => fn(trx, actor));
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
      const notes = await as(c, (trx, actor) => listNotes(trx, actor, q.data));
      return c.json({ notes });
    })
    .post("/api/notes", member, async (c) => {
      const input = await readBody(c, createBody);
      const t: Target =
        input.scope === "team"
          ? { scope: "team", teamId: input.teamId }
          : { scope: "org" };
      const note = await as(c, (trx, actor) =>
        createNote(trx, actor, t, input),
      );
      return c.json(note, 201);
    })
    .get("/api/notes/:id", member, async (c) => {
      const id = noteId(c);
      return c.json(await as(c, (trx, actor) => getNote(trx, actor, id)));
    })
    .put("/api/notes/:id", member, async (c) => {
      const id = noteId(c);
      const input = await readBody(c, updateBody);
      return c.json(
        await as(c, (trx, actor) => updateNote(trx, actor, id, input)),
      );
    })
    .delete("/api/notes/:id", member, async (c) => {
      const id = noteId(c);
      await as(c, (trx, actor) => deleteNote(trx, actor, id));
      return c.body(null, 204);
    })
    .get("/api/notes/:id/revisions", member, async (c) => {
      const id = noteId(c);
      const revisions = await as(c, (trx, actor) =>
        listRevisions(trx, actor, id),
      );
      return c.json({ revisions });
    })
    .get("/api/notes/:id/revisions/:n", member, async (c) => {
      const id = noteId(c);
      const n = revisionOf(c);
      return c.json(
        await as(c, (trx, actor) => getRevision(trx, actor, id, n)),
      );
    });
}
