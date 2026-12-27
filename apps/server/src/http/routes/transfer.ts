import {
  decide,
  exportScope,
  ForbiddenError,
  hasUserKey,
  LockedError,
  NotConfiguredError,
  NotFoundError,
  type PathCache,
  PathTakenError,
  planImport,
  readZip,
  runImport,
  StaleRevisionError,
  type Target,
  type Tx,
  withUser,
} from "@aios/core";
import { Hono } from "hono";
import { z } from "zod";
import type { ServerDeps } from "../../deps.js";
import { HttpError, PartialImportError, readBody } from "../errors.js";
import { type AppEnv, requireFreshSession } from "../session.js";
import { target, targetOf } from "./notes.js";
import { audited, withKey } from "./personal.js";

// Each batch is its own transaction, so a long import holds no personal lock or connection throughout.
const BATCH = 50;

const exportBody = z.object({ dek: z.string().optional() }).and(target);

/** The scope and counts only: never a path, a title or text. A team row may carry these keys. */
const auditData = (t: Target, counts: Record<string, number>) => ({
  scope: t.scope,
  ...(t.scope === "team" && { teamId: t.teamId }),
  ...counts,
});

const conflict = () =>
  new HttpError(
    409,
    "IMPORT_CONFLICT",
    "Another save changed a note this import writes. Import again to save on top of it.",
  );

/** Markdown import from a zip and export to one, for a scope the caller may write or read. */
export function transferRoutes(deps: ServerDeps) {
  const member = requireFreshSession(deps);

  return new Hono<AppEnv>()
    .post("/api/import", member, async (c) => {
      const form = await c.req.parseBody().catch(() => ({}));
      const named = target.safeParse(form);
      const file = (form as Record<string, unknown>).file;
      if (!(file instanceof File) || !named.success) {
        throw new HttpError(
          400,
          "INVALID_INPUT",
          "The input is not valid: file, scope, teamId",
        );
      }
      const t = targetOf(deps, c, named.data);
      const actor = c.get("actor");
      // Access and the key are settled before the archive is read, so a refused import parses nothing.
      if (!decide(actor, "read", t)) throw new NotFoundError();
      if (!decide(actor, "write", t)) throw new ForbiddenError();
      const result = await withKey(deps, c, async (dek) => {
        if (t.scope === "personal" && dek() === undefined) {
          const configured = await withUser(deps.db, actor.userId, (trx) =>
            hasUserKey(trx, t.ownerId),
          );
          throw configured ? new LockedError() : new NotConfiguredError();
        }
        const plan = planImport(await readZip(file.stream()));
        const { rejected } = plan;
        const done = { created: 0, revised: 0 };
        // At least one, so an import with nothing to save is still decided and audited.
        const batches = Array.from(
          { length: Math.max(1, Math.ceil(plan.accepted.length / BATCH)) },
          (_, i) => plan.accepted.slice(i * BATCH, (i + 1) * BATCH),
        );
        const paths: PathCache = new Map();
        for (const [i, accepted] of batches.entries()) {
          const run = (trx: Tx) =>
            runImport(trx, actor, t, { accepted, rejected: [] }, dek, paths);
          try {
            const r =
              i < batches.length - 1
                ? await withUser(deps.db, actor.userId, run)
                : await audited(deps, actor, "import", run, (r) =>
                    auditData(t, {
                      created: done.created + r.created,
                      revised: done.revised + r.revised,
                      rejected: rejected.length + r.refused.length,
                    }),
                  );
            done.created += r.created;
            done.revised += r.revised;
            for (const path of r.refused) {
              rejected.push({ path, reason: "automation" });
            }
          } catch (e) {
            const cause =
              e instanceof PathTakenError || e instanceof StaleRevisionError
                ? conflict()
                : e;
            const committed = done.created + done.revised;
            if (committed === 0) throw cause;
            // Earlier batches committed without the audit row the last one carries.
            await audited(
              deps,
              actor,
              "import",
              async () => undefined,
              () => auditData(t, { ...done, rejected: rejected.length }),
            );
            throw new PartialImportError(cause, committed);
          }
        }
        return { ...done, rejected };
      });
      return c.json(result);
    })
    .post("/api/export", member, async (c) => {
      const input = await readBody(c, exportBody);
      const t = targetOf(deps, c, input);
      const actor = c.get("actor");
      // The key from the body, never the session's: an export asks for it again.
      const dek = Buffer.from(input.dek ?? "", "base64");
      try {
        const { zip } = await audited(
          deps,
          actor,
          "export",
          (trx) => exportScope(trx, actor, t, dek),
          (r) => auditData(t, { count: r.count }),
        );
        return c.body(zip, 200, {
          "content-type": "application/zip",
          "content-disposition": 'attachment; filename="export.zip"',
        });
      } finally {
        dek.fill(0);
      }
    });
}
