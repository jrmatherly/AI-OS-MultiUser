import {
  type AuditType,
  changeSchedule,
  createSchedule,
  deleteSchedule,
  hasUserKey,
  listRuns,
  listSchedules,
  NotFoundError,
  openAnswer,
  pauseSchedule,
  resumeSchedule,
  scheduleSettings,
  schedulesOverview,
  setScheduleSettings,
  type Tx,
  wasTold,
  withUser,
} from "@aios/core";
import { type Context, Hono } from "hono";
import { z } from "zod";
import {
  BackgroundFullError,
  BackgroundOffError,
} from "../../assistant/background.js";
import type { ServerDeps } from "../../deps.js";
import { type ErrorBody, HttpError, readBody } from "../errors.js";
import { type AppEnv, requireFreshSession, requireMember } from "../session.js";
import { folderNotice, folderStateOf } from "./folder.js";
import { audited, callerOf, isSecure, noKey, withKey } from "./personal.js";

// Shapes only: core checks what is in them, and names the field.
const scheduleBody = z.object({
  name: z.string(),
  prompt: z.string(),
  mail: z.boolean(),
  // A form that was open before an upgrade sends none.
  personal: z.boolean().optional(),
  at: z.string(),
  days: z.array(z.number()),
  zone: z.string(),
});
const settingsBody = z.strictObject({
  stopped: z.boolean(),
  monthLimit: z.number().nullable(),
  runLimit: z.number(),
  keepDays: z.number(),
});
/** `was` is what the page last read. */
const settingsChange = settingsBody.extend({ was: settingsBody });

/** An id of the path. PostgreSQL raises on one that is no UUID. */
const idOf = (c: Context<AppEnv>, name: "id" | "run") => {
  const id = z.uuid().safeParse(c.req.param(name));
  if (!id.success) throw new NotFoundError();
  return id.data;
};

/**
 * A person's schedules and their answers, and the administrators' settings and
 * list. Mounted after `adminRoutes`, whose `/api/admin/*` gate the
 * administrators' paths pass first. Not there while background runs are off.
 */
export function scheduleRoutes(deps: ServerDeps) {
  const pepper = deps.config.personalKeyPepper;
  const on = () => {
    if (deps.background === undefined) {
      throw new HttpError(404, "NOT_FOUND", "Not found");
    }
    return deps.background;
  };
  /** A change to the path's schedule, with its audit row. Resolves with the schedule's id. */
  const change = async (
    c: Context<AppEnv>,
    type: AuditType,
    fn: (trx: Tx, userId: string, id: string) => Promise<unknown>,
  ) => {
    const actor = c.get("actor");
    const id = idOf(c, "id");
    await audited(
      deps,
      actor,
      type,
      (trx) => fn(trx, actor.userId, id),
      () => ({ schedule: id }),
    );
    return id;
  };
  /** Answers with the run that a person asked for, or why none may start. */
  const starting = async (c: Context<AppEnv>, start: () => Promise<string>) => {
    try {
      return c.json({ run: await start() }, 202);
    } catch (e) {
      if (e instanceof BackgroundFullError) {
        throw new HttpError(
          503,
          "SCHEDULES_FULL",
          "Too many scheduled runs are going",
        );
      }
      if (!(e instanceof BackgroundOffError)) throw e;
      const { message, state } = e;
      const body: ErrorBody = {
        error: { code: "SCHEDULES_OFF", message, state },
      };
      return c.json(body, 409);
    }
  };

  return (
    new Hono<AppEnv>()
      .get("/api/schedules", requireMember(deps), async (c) => {
        on();
        const actor = c.get("actor");
        const { userId, teamIds } = actor;
        const notes = folderNotice(deps) !== null;
        const unlocked = isSecure(deps, c) && deps.unlock.has(callerOf(actor));
        return c.json(
          await withUser(deps.db, userId, async (trx) => {
            const { stopped, monthLimit, keepDays } =
              await scheduleSettings(trx);
            const runs = await listRuns(trx, userId, teamIds, deps.now());
            const hasSpace = await hasUserKey(trx, userId);
            return {
              schedules: await listSchedules(trx, pepper, userId),
              runs: runs.map((r) => ({
                ...r,
                waits: r.waits && notes && hasSpace,
              })),
              state: stopped
                ? ("stopped" as const)
                : monthLimit === null
                  ? ("no-limit" as const)
                  : ("on" as const),
              keepDays,
              mail: deps.mail !== undefined,
              folder: await folderStateOf(deps, trx, userId),
              space: !hasSpace
                ? ("none" as const)
                : unlocked
                  ? ("unlocked" as const)
                  : ("locked" as const),
            };
          }),
        );
      })
      .post("/api/schedules", requireMember(deps), async (c) => {
        on();
        const input = await readBody(c, scheduleBody);
        const actor = c.get("actor");
        const { id } = await audited(
          deps,
          actor,
          "schedule.created",
          (trx) => createSchedule(trx, pepper, actor.userId, input, deps.now()),
          (s) => ({ schedule: s.id }),
        );
        return c.json({ id }, 201);
      })
      .put("/api/schedules/:id", requireMember(deps), async (c) => {
        on();
        const input = await readBody(c, scheduleBody);
        await change(c, "schedule.changed", (trx, userId, id) =>
          changeSchedule(trx, pepper, userId, id, input, deps.now()),
        );
        return c.body(null, 204);
      })
      .delete("/api/schedules/:id", requireMember(deps), async (c) => {
        const background = on();
        const id = await change(c, "schedule.deleted", deleteSchedule);
        background.scheduleDeleted(id);
        return c.body(null, 204);
      })
      .post("/api/schedules/:id/pause", requireMember(deps), async (c) => {
        on();
        await change(c, "schedule.changed", pauseSchedule);
        return c.body(null, 204);
      })
      .post("/api/schedules/:id/resume", requireMember(deps), async (c) => {
        on();
        await change(c, "schedule.changed", (trx, userId, id) =>
          resumeSchedule(trx, userId, id, deps.now()),
        );
        return c.body(null, 204);
      })
      // Its audit row is the one the run's end writes, as for "finish" below.
      .post("/api/schedules/:id/run", requireMember(deps), (c) =>
        starting(c, () => on().runNow(c.get("actor").userId, idOf(c, "id"))),
      )
      .get("/api/schedules/runs/:run", requireFreshSession(deps), async (c) => {
        on();
        const { userId, teamIds } = c.get("actor");
        const run = idOf(c, "run");
        const answer = await withKey(deps, c, (dek) =>
          withUser(deps.db, userId, (trx) =>
            openAnswer(trx, pepper, userId, run, teamIds, deps.now(), dek),
          ),
        );
        return c.json({ answer });
      })
      .post(
        "/api/schedules/runs/:run/finish",
        requireFreshSession(deps),
        async (c) => {
          const background = on();
          const notice = folderNotice(deps);
          if (notice === null) throw new NotFoundError();
          const run = idOf(c, "run");
          const actor = c.get("actor");
          const { userId } = actor;
          await withKey(deps, c, (key) =>
            withUser(deps.db, userId, async (trx) => {
              if (key() === undefined) throw await noKey(trx, userId);
              if (!(await wasTold(trx, userId, notice.version))) {
                throw new HttpError(
                  409,
                  "NOTICE_CHANGED",
                  "The notice has changed",
                );
              }
            }),
          );
          return starting(c, () => background.finishNow(actor, run));
        },
      )
      .get("/api/admin/schedules", async (c) => {
        on();
        return c.json(
          await withUser(deps.db, c.get("actor").userId, async (trx) => ({
            settings: await scheduleSettings(trx),
            schedules: await schedulesOverview(trx, deps.now()),
          })),
        );
      })
      .put("/api/admin/schedules/settings", async (c) => {
        const background = on();
        const { was, ...after } = await readBody(c, settingsChange);
        const actor = c.get("actor");
        await audited(
          deps,
          actor,
          "schedule.settings",
          (trx) => setScheduleSettings(trx, actor, after, was, deps.now()),
          ({ before }) => ({ before, after }),
          () => null,
        );
        if (after.stopped) background.stopRunning();
        return c.body(null, 204);
      })
  );
}
