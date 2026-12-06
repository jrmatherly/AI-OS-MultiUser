import {
  approveSkill,
  decideSkill,
  getSkillVersion,
  listSkills,
  refuseSkill,
  type SkillSummary,
  type SkillVersion,
  submitSkill,
  withdrawSkill,
  withUser,
} from "@aios/core";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { showHidden } from "../../assistant/approval.js";
import { skillHash } from "../../assistant/skills.js";
import type { ServerDeps } from "../../deps.js";
import { HttpError, readBody } from "../errors.js";
import {
  type AppEnv,
  requireFreshSession,
  requireMember,
  requireOwner,
  requireWriter,
} from "../session.js";
import { audited } from "./personal.js";

const skillBody = z.object({
  name: z.string(),
  description: z.string(),
  body: z.string(),
  personal: z.boolean(),
  audience: z.enum(["everyone", "org-writers"]),
});

const approveBody = z.object({ version: z.number().int().min(0) });

const notFound = () => new HttpError(404, "NOT_FOUND", "Not found");

/** The version in the path, or 404. */
const versionOf = (c: Context<AppEnv>) => {
  const raw = c.req.param("version") ?? "";
  if (!/^\d{1,9}$/.test(raw)) throw notFound();
  return Number(raw);
};

/** Author id to name, or null for an author with no user row. Outside any transaction: Better Auth must not run inside one. */
async function authorNames(
  deps: ServerDeps,
  ids: (string | null)[],
): Promise<(id: string | null) => string | null> {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  const users =
    wanted.length === 0
      ? []
      : await (await deps.auth.$context).adapter.findMany<{
          id: string;
          name: string;
        }>({
          model: "user",
          where: [{ field: "id", value: wanted, operator: "in" }],
        });
  const byId = new Map(users.map((u) => [u.id, u.name]));
  return (id) => (id === null ? null : (byId.get(id) ?? null));
}

/** The versions above the name's last decision are the newest `waiting` ones. */
const waits = (s: SkillSummary, version: number) =>
  s.waiting > 0 &&
  s.versions.slice(-s.waiting).some((v) => v.version === version);

/** The skills routes, for owners, administrators and editors. Not there while the assistant is off. */
export function skillRoutes(deps: ServerDeps) {
  // After the member gate, so a signed-out request is 401 with the assistant off too.
  const on: MiddlewareHandler<AppEnv> = async (_c, next) => {
    if (deps.config.assistant === undefined) throw notFound();
    await next();
  };
  const writer = [requireMember(deps), on, requireWriter] as const;
  const owner = [requireFreshSession(deps), on, requireOwner] as const;

  return new Hono<AppEnv>()
    .get("/api/skills", ...writer, async (c) => {
      const listed = await withUser(
        deps.db,
        c.get("actor").userId,
        async (trx) =>
          Promise.all(
            (await listSkills(trx, deps.skills)).map(async (s) => {
              const shown = s.inUse ?? s.versions.at(-1)?.version ?? 0;
              // A name a later release dropped, with no version of its own, has no text to show.
              if (shown === 0 && !s.shipped)
                return {
                  ...s,
                  description: null,
                  personal: null,
                  audience: null,
                };
              const v = await getSkillVersion(trx, deps.skills, s.name, shown);
              return {
                ...s,
                description: v.description,
                personal: v.personal,
                audience: v.audience,
              };
            }),
          ),
      );
      const name = await authorNames(
        deps,
        listed.flatMap((s) => s.versions.map((v) => v.authorId)),
      );
      return c.json({
        skills: listed.map((s) => ({
          ...s,
          versions: s.versions.map((v) => ({
            ...v,
            authorName: name(v.authorId),
          })),
        })),
        mayApprove: decideSkill(c.get("actor"), "approve"),
        personalNotes: deps.config.assistant?.personalNotes ?? false,
      });
    })
    .get("/api/skills/:name/versions/:version", ...writer, async (c) => {
      const name = c.req.param("name");
      const version = versionOf(c);
      const { v, summary, before } = await withUser(
        deps.db,
        c.get("actor").userId,
        async (trx) => {
          const v = await getSkillVersion(trx, deps.skills, name, version);
          const summary = (await listSkills(trx, deps.skills)).find(
            (s) => s.name === name,
          ) as SkillSummary;
          const before: SkillVersion | null =
            summary.inUse === null
              ? null
              : await getSkillVersion(trx, deps.skills, name, summary.inUse);
          return { v, summary, before };
        },
      );
      const author = await authorNames(deps, [v.authorId]);
      return c.json({
        ...v,
        authorName: author(v.authorId),
        shown: {
          before: before && showHidden(before.body),
          after: showHidden(v.body),
          beforeDescription: before && showHidden(before.description),
          description: showHidden(v.description),
        },
        uses: {
          before: before && {
            personal: before.personal,
            audience: before.audience,
          },
          after: { personal: v.personal, audience: v.audience },
        },
        waiting: waits(summary, version),
        inUse: summary.inUse,
        shipped: summary.shipped,
        mayApprove: decideSkill(c.get("actor"), "approve"),
      });
    })
    .post("/api/skills", ...writer, async (c) => {
      const input = await readBody(c, skillBody);
      const actor = c.get("actor");
      const sent = await audited(
        deps,
        actor,
        "skill.submitted",
        (trx) => submitSkill(trx, actor, input),
        (r) => r,
      );
      return c.json(sent, 201);
    })
    .post("/api/skills/:name/approve", ...owner, async (c) => {
      const { version } = await readBody(c, approveBody);
      const actor = c.get("actor");
      const name = c.req.param("name");
      const { now, before } = await audited(
        deps,
        actor,
        "skill.approved",
        (trx) => approveSkill(trx, actor, deps.skills, name, version),
        ({ now }) => ({ name, version: now.version, sha256: skillHash(now) }),
        ({ now }) => now.authorId,
      );
      // After the commit, so a read of the skills that starts later sees the new pin.
      if (before !== null && before !== now.version) {
        deps.assistant?.skillChanged(name);
      }
      return c.body(null, 204);
    })
    .post("/api/skills/:name/versions/:version/refuse", ...owner, async (c) => {
      const actor = c.get("actor");
      const name = c.req.param("name");
      const version = versionOf(c);
      // Nothing in use changes, so no run or conversation ends.
      await audited(
        deps,
        actor,
        "skill.refused",
        (trx) => refuseSkill(trx, actor, deps.skills, name, version),
        (v) => ({ name, version: v.version, sha256: skillHash(v) }),
        (v) => v.authorId,
      );
      return c.body(null, 204);
    })
    .post("/api/skills/:name/withdraw", ...owner, async (c) => {
      const actor = c.get("actor");
      const name = c.req.param("name");
      await audited(
        deps,
        actor,
        "skill.withdrawn",
        (trx) => withdrawSkill(trx, actor, deps.skills, name),
        ({ version }) => ({ name, version }),
      );
      deps.assistant?.skillChanged(name);
      return c.body(null, 204);
    });
}
