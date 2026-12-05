/** One server-sent event. `id` is the last id the stream named, so an event without one (`ready`) carries it. */
export type Sent = { id: number; type: string; data: unknown };

/**
 * Reads a text/event-stream body. Throws when an event's data is not JSON, or
 * when nothing arrives for `idleMs`: the server writes a comment every 15 s, so
 * a longer silence is a connection that died without closing.
 */
// shortcut: lines end in LF only, as Hono's streamSSE writes them; a CR-ending server would need the full spec.
export async function* readEvents(
  res: Response,
  idleMs = 45_000,
): AsyncGenerator<Sent> {
  if (!res.body) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let id = 0;
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The event stream went quiet")),
          idleMs,
        );
      });
      const { done, value } = await Promise.race([reader.read(), idle]).finally(
        () => clearTimeout(timer),
      );
      if (done) return;
      buffer += value;
      for (
        let end = buffer.indexOf("\n\n");
        end >= 0;
        end = buffer.indexOf("\n\n")
      ) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        let type = "message";
        const data: string[] = [];
        for (const line of block.split("\n")) {
          if (line.startsWith(":")) continue;
          const colon = line.indexOf(":");
          const field = colon < 0 ? line : line.slice(0, colon);
          const v = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
          if (field === "id") id = Number(v);
          else if (field === "event") type = v;
          else if (field === "data") data.push(v);
        }
        if (data.length > 0)
          yield { id, type, data: JSON.parse(data.join("\n")) };
      }
    }
  } finally {
    // A consumer that stops early, or data that does not parse, closes the request with it.
    await reader.cancel().catch(() => undefined);
  }
}

/** The wait before reconnect attempt `attempt` (counted from 0), or null to give up. */
export const nextDelay = (attempt: number): number | null =>
  attempt < 4 ? 1000 * 2 ** attempt : null;
