import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { BusyError, FullError, GoneError } from "../../assistant/pool.js";
import { SandboxError } from "../../assistant/sandbox.js";
import type { AssistantEvent } from "../../assistant/turn.js";
import type { ServerDeps } from "../../deps.js";
import { HttpError, readBody } from "../errors.js";
import { type AppEnv, requireMember } from "../session.js";

const turnBody = z.object({
  prompt: z
    .string()
    .refine((s) => s.trim() !== "" && Buffer.byteLength(s) <= 32_768),
  conversation: z.uuid().optional(),
});

const REFUSALS: [abstract new (...args: never[]) => Error, HttpError][] = [
  [
    BusyError,
    new HttpError(409, "ASSISTANT_BUSY", "A turn is already running"),
  ],
  [
    GoneError,
    new HttpError(410, "CONVERSATION_GONE", "That conversation is gone"),
  ],
  [FullError, new HttpError(503, "ASSISTANT_FULL", "No sandbox is free")],
  [
    SandboxError,
    new HttpError(503, "ASSISTANT_SANDBOX", "The sandbox did not start"),
  ],
];

/** One turn as server-sent events, and the caller's sandbox. Not there while the assistant is off. */
export function assistantRoutes(deps: ServerDeps) {
  const pool = () => {
    if (deps.assistant === undefined) {
      throw new HttpError(404, "NOT_FOUND", "Not found");
    }
    return deps.assistant;
  };
  return new Hono<AppEnv>()
    .get("/api/assistant", requireMember(deps), (c) => {
      pool();
      return c.json({ available: true });
    })
    .post("/api/assistant/turns", requireMember(deps), async (c) => {
      const assistant = pool();
      const input = await readBody(c, turnBody);
      let events: AsyncIterable<AssistantEvent>;
      try {
        // The server aborts this signal when the connection closes, while the sandbox starts too.
        events = await assistant.turn(c.get("actor"), {
          ...input,
          signal: c.req.raw.signal,
        });
      } catch (e) {
        throw REFUSALS.find(([type]) => e instanceof type)?.[1] ?? e;
      }
      return streamSSE(c, async (stream) => {
        for await (const e of events) {
          await stream.writeSSE({ event: e.type, data: JSON.stringify(e) });
        }
      });
    })
    .delete("/api/assistant/session", requireMember(deps), async (c) => {
      await pool().stopUser(c.get("actor").userId);
      return c.body(null, 204);
    });
}
