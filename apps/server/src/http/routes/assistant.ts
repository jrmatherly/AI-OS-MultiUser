import {
  type Actor,
  type AssistantConfig,
  noticeFacts,
  recordTold,
  skillSet,
  skillsInUse,
  standing,
  wasTold,
  withUser,
} from "@aios/core";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { ChatFullError } from "../../assistant/chats.js";
import { BusyError, FullError, GoneError } from "../../assistant/pool.js";
import { SandboxError } from "../../assistant/sandbox.js";
import type { ServerDeps } from "../../deps.js";
import { HttpError, readBody } from "../errors.js";
import { type AppEnv, requireMember } from "../session.js";
import { audited, isSecure } from "./personal.js";

const KEEP_ALIVE_MS = 15_000;

const turnBody = z.object({
  prompt: z
    .string()
    .refine((s) => s.trim() !== "" && Buffer.byteLength(s) <= 32_768),
  chat: z.uuid().optional(),
  personal: z.boolean().default(false),
});

const answerBody = z.object({ allow: z.boolean() });

const noticeBody = z.object({ version: z.string() });

const notFound = () => new HttpError(404, "NOT_FOUND", "Not found");

const gone = new HttpError(
  410,
  "CONVERSATION_GONE",
  "That conversation is gone",
);

const REFUSALS: [abstract new (...args: never[]) => Error, HttpError][] = [
  [
    BusyError,
    new HttpError(409, "ASSISTANT_BUSY", "A turn is already running"),
  ],
  [
    ChatFullError,
    new HttpError(409, "CONVERSATION_FULL", "That conversation is full"),
  ],
  [GoneError, gone],
  [FullError, new HttpError(503, "ASSISTANT_FULL", "No sandbox is free")],
  // The sandbox did not start, or the pool is stopped.
  [
    SandboxError,
    new HttpError(503, "ASSISTANT_SANDBOX", "The sandbox did not start"),
  ],
];

const refusal = (e: unknown) =>
  REFUSALS.find(([type]) => e instanceof type)?.[1] ?? e;

const told = (deps: ServerDeps, actor: Actor, version: string) =>
  withUser(deps.db, actor.userId, (trx) => wasTold(trx, actor.userId, version));

const standingOf = (deps: ServerDeps, actor: Actor) =>
  withUser(deps.db, actor.userId, (trx) =>
    standing(trx, actor.userId, deps.now()),
  );

/** Turns and chats as server-sent events, and the caller's sandbox. Not there while the assistant is off. */
export function assistantRoutes(deps: ServerDeps) {
  const on = () => {
    const pool = deps.assistant;
    const cfg: AssistantConfig | undefined = deps.config.assistant;
    if (pool === undefined || cfg === undefined) throw notFound();
    return { pool, cfg };
  };
  return new Hono<AppEnv>()
    .get("/api/assistant", requireMember(deps), async (c) => {
      const { cfg } = on();
      const notice = noticeFacts(cfg);
      const actor = c.get("actor");
      const inUse = await withUser(deps.db, actor.userId, (trx) =>
        skillsInUse(trx, deps.skills),
      );
      const { month, spent, limit, resetsAt } = await standingOf(deps, actor);
      return c.json({
        available: true,
        personalNotes: cfg.personalNotes,
        told: notice !== null && (await told(deps, actor, notice.version)),
        notice,
        idleSeconds: cfg.idleSeconds,
        skills: skillSet(inUse, actor, cfg.personalNotes).skills.map(
          ({ name, personal }) => ({ name, personal }),
        ),
        budget: { month, spent, limit, resetsAt: resetsAt.toISOString() },
      });
    })
    .post("/api/assistant/notice", requireMember(deps), async (c) => {
      const facts = noticeFacts(on().cfg);
      if (facts === null) throw notFound();
      const { version } = await readBody(c, noticeBody);
      if (version !== facts.version) {
        throw new HttpError(409, "NOTICE_CHANGED", "The notice has changed");
      }
      const actor = c.get("actor");
      await audited(
        deps,
        actor,
        "assistant.notice",
        (trx) => recordTold(trx, actor.userId, facts),
        () => facts,
      );
      return c.body(null, 204);
    })
    .post("/api/assistant/turns", requireMember(deps), async (c) => {
      const { pool, cfg } = on();
      const input = await readBody(c, turnBody);
      const actor = c.get("actor");
      const { spent, limit } = await standingOf(deps, actor);
      if (limit !== null && spent >= limit) {
        throw new HttpError(
          429,
          "ASSISTANT_LIMIT",
          "You have reached your spending limit",
        );
      }
      const facts = noticeFacts(cfg);
      const personal =
        input.personal &&
        facts !== null &&
        isSecure(deps, c) &&
        (await told(deps, actor, facts.version));
      try {
        return c.json(
          pool.start(actor, {
            prompt: input.prompt,
            chat: input.chat,
            personal,
          }),
        );
      } catch (e) {
        throw refusal(e);
      }
    })
    .get("/api/assistant/chats", requireMember(deps), (c) =>
      c.json({ chats: on().pool.list(c.get("actor"), isSecure(deps, c)) }),
    )
    .get("/api/assistant/chats/:id/events", requireMember(deps), (c) => {
      const { pool } = on();
      const raw = c.req.query("after") ?? "0";
      if (!/^\d{1,15}$/.test(raw)) {
        throw new HttpError(
          400,
          "INVALID_INPUT",
          "after must be a whole number",
        );
      }
      const after = Number(raw);
      const id = c.req.param("id");
      if (!z.uuid().safeParse(id).success) throw gone;
      // A follower stays on its chat until this aborts, so the client leaving must abort it.
      const left = new AbortController();
      let followed: ReturnType<typeof pool.follow>;
      try {
        followed = pool.follow(
          c.get("actor"),
          id,
          after,
          AbortSignal.any([c.req.raw.signal, left.signal]),
          isSecure(deps, c),
        );
      } catch (e) {
        throw refusal(e);
      }
      const { head, entries } = followed;
      // Hono's streamSSE does not set it, and nginx would otherwise hold an approval in its buffer.
      c.header("X-Accel-Buffering", "no");
      return streamSSE(c, async (stream) => {
        stream.onAbort(() => left.abort());
        // An SSE comment, so a proxy keeps the connection while the turn waits for the person.
        const beat = setInterval(
          () => void stream.write(": keep-alive\n\n"),
          KEEP_ALIVE_MS,
        );
        const ready = () => stream.writeSSE({ event: "ready", data: "{}" });
        try {
          if (after >= head) await ready();
          for await (const { seq, event } of entries) {
            await stream.writeSSE({
              id: String(seq),
              event: event.type,
              data: JSON.stringify(event),
            });
            if (seq === head) await ready();
          }
        } finally {
          clearInterval(beat);
          left.abort();
        }
      });
    })
    .delete("/api/assistant/chats/:id", requireMember(deps), (c) => {
      const ended = on().pool.end(
        c.get("actor"),
        c.req.param("id"),
        isSecure(deps, c),
      );
      if (!ended) throw notFound();
      return c.body(null, 204);
    })
    .delete("/api/assistant/run", requireMember(deps), (c) => {
      on().pool.stopRun(c.get("actor").userId);
      return c.body(null, 204);
    })
    .post("/api/assistant/approvals/:id", requireMember(deps), async (c) => {
      const { pool } = on();
      const { allow } = await readBody(c, answerBody);
      const id = c.req.param("id");
      if (id.length > 128 || !pool.answer(c.get("actor").userId, id, allow)) {
        throw notFound();
      }
      return c.body(null, 204);
    })
    .post("/api/assistant/approvals/:id/more", requireMember(deps), (c) => {
      const id = c.req.param("id");
      if (id.length > 128 || !on().pool.extend(c.get("actor").userId, id)) {
        throw notFound();
      }
      return c.body(null, 204);
    })
    .delete("/api/assistant/session", requireMember(deps), async (c) => {
      await on().pool.stopUser(c.get("actor").userId);
      return c.body(null, 204);
    });
}
