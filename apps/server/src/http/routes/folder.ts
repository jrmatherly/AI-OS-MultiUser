import {
  type AuditType,
  appendAudit,
  FolderOffError,
  folderStored,
  hasUserKey,
  LockedError,
  NotConfiguredError,
  NotFoundError,
  type NoticeFacts,
  noticeFacts,
  recordTold,
  type Tx,
  turnFolderOff,
  turnFolderOn,
  WrongKeyError,
  wasTold,
  withUser,
} from "@aios/core";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { ServerDeps } from "../../deps.js";
import { HttpError, readBody } from "../errors.js";
import type { AppEnv } from "../session.js";
import { withKey } from "./personal.js";

/** A run reads the Automation folder only in `on`. */
export type FolderState = "unavailable" | "off" | "agree" | "on";

/** The notice that the folder needs. Null with scheduled runs or personal notes switched off. */
const folderNotice = ({ config }: Pick<ServerDeps, "config">) =>
  config.assistant?.backgroundRuns ? noticeFacts(config.assistant) : null;

/**
 * `unavailable` with scheduled runs or personal notes switched off, `off`
 * without the server's copy of the key, and `agree` until the person has
 * agreed to the notice of now. `key` is whether the server has that copy.
 */
export async function folderStateOf(
  deps: Pick<ServerDeps, "config">,
  trx: Tx,
  userId: string,
): Promise<{ state: FolderState; key: boolean; empty: boolean }> {
  const notice = folderNotice(deps);
  const { key, empty } = await folderStored(trx, userId);
  if (notice === null) return { state: "unavailable", key, empty };
  if (!key) return { state: "off", key, empty };
  const told = await wasTold(trx, userId, notice.version);
  return { state: told ? "on" : "agree", key, empty };
}

/** Refuses a note into the folder in every state but `on`. Core refuses it without the key, and does not know the notice. */
export async function requireFolderOn(
  deps: ServerDeps,
  trx: Tx,
  userId: string,
): Promise<void> {
  const { state } = await folderStateOf(deps, trx, userId);
  if (state === "unavailable") throw new NotFoundError();
  if (state !== "on") throw new FolderOffError();
}

const noticeBody = z.object({ version: z.string() });

/** `facts`, once the body names their version: the person agrees to what they were shown. */
export async function agreedNotice(
  c: Context<AppEnv>,
  facts: NoticeFacts | null,
): Promise<NoticeFacts> {
  if (facts === null) throw new NotFoundError();
  const { version } = await readBody(c, noticeBody);
  if (version !== facts.version) {
    throw new HttpError(409, "NOTICE_CHANGED", "The notice has changed");
  }
  return facts;
}

type Audit = (type: AuditType, data?: NoticeFacts) => Promise<void>;

/** `audited` for a change that leaves no row, one or two. */
async function changing(
  deps: ServerDeps,
  userId: string,
  fn: (trx: Tx, audit: Audit) => Promise<void>,
): Promise<void> {
  const lines: string[] = [];
  await withUser(deps.db, userId, (trx) =>
    fn(trx, (type, data) =>
      appendAudit(
        trx,
        { type, actorId: userId, subjectId: userId, ...(data && { data }) },
        (l) => lines.push(l),
      ),
    ),
  );
  for (const line of lines) deps.log(line);
}

/** The person's Automation folder. Mounted after `personalRoutes`, whose gate its paths pass first. */
export function folderRoutes(deps: ServerDeps) {
  const pepper = deps.config.personalKeyPepper;
  return new Hono<AppEnv>()
    .get("/api/personal/automation", async (c) => {
      const { userId } = c.get("actor");
      const { assistant } = deps.config;
      const folder = await withUser(deps.db, userId, (trx) =>
        folderStateOf(deps, trx, userId),
      );
      return c.json({
        ...folder,
        notice: assistant === undefined ? null : noticeFacts(assistant),
      });
    })
    .post("/api/personal/automation", async (c) => {
      const notice = await agreedNotice(c, folderNotice(deps));
      const { userId } = c.get("actor");
      await withKey(deps, c, (key) =>
        changing(deps, userId, async (trx, audit) => {
          const dek = key();
          if (dek === undefined) {
            throw (await hasUserKey(trx, userId))
              ? new LockedError()
              : new NotConfiguredError();
          }
          // First, since it takes the person's lock: a second press then sees what this one wrote.
          const turnedOn = await turnFolderOn(trx, pepper, userId, dek).catch(
            (e: unknown) => {
              // The session's key was replaced a moment ago.
              throw e instanceof WrongKeyError ? new LockedError() : e;
            },
          );
          if (!(await wasTold(trx, userId, notice.version))) {
            await recordTold(trx, userId, notice);
            await audit("assistant.notice", notice);
          }
          if (turnedOn) await audit("personal.folder-on");
        }),
      );
      return c.body(null, 204);
    })
    .delete("/api/personal/automation", async (c) => {
      const { userId } = c.get("actor");
      await changing(deps, userId, async (trx, audit) => {
        if (await turnFolderOff(trx, userId))
          await audit("personal.folder-off");
      });
      return c.body(null, 204);
    });
}
