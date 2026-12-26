import type { ServerDeps } from "../deps.js";
import { createNetworkLog } from "./network.js";
import type { Sandbox } from "./sandbox.js";

/** Reads one sandbox's log for its whole life, into `assistant.network` rows for `userId`. */
export function recordNetwork(
  deps: Pick<ServerDeps, "audit" | "log">,
  userId: string,
  sandbox: Promise<Sandbox>,
): {
  /** Writes what the log showed since the last row, if anything. Never rejects. */
  write(): Promise<void>;
  /**
   * Waits up to `drainMs` for the log to end, stops reading it and writes the last row. Never rejects.
   * Call it once `sandbox` has settled, or the wait runs while it starts.
   */
  end(drainMs: number): Promise<void>;
} {
  const net = createNetworkLog();
  const stop = new AbortController();
  // One reader for the sandbox's life, from when it is up.
  const read = sandbox.then(
    async (s) => {
      let lost = false;
      let error: unknown;
      try {
        for await (const item of s.log(stop.signal)) {
          net.add(item);
          lost = "lost" in item;
        }
      } catch (e) {
        lost = true;
        error = e;
        net.add({ lost: true });
      }
      // A log with nothing to read, the local sandbox's, ends at once and loses nothing.
      if (stop.signal.aborted || !lost) return;
      net.end();
      deps.log(
        `assistant: network log ended${error instanceof Error ? `: ${error.name}` : ""}`,
      );
    },
    () => {}, // it never started; whoever awaits the start reports that
  );
  const write = async () => {
    const data = net.take();
    if (data === undefined) return;
    await deps
      .audit({ type: "assistant.network", actorId: userId, data })
      .catch(() => deps.log("assistant: network row not written"));
  };
  return {
    write,
    async end(drainMs) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (drainMs > 0)
        await Promise.race([
          read,
          new Promise((r) => {
            timer = setTimeout(r, drainMs);
          }),
        ]);
      clearTimeout(timer);
      stop.abort();
      // The log may still say that lines were lost.
      await Promise.race([read, new Promise((r) => setImmediate(r))]);
      await write();
    },
  };
}
