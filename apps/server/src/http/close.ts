import type { ServerType } from "@hono/node-server";

/**
 * Stops listening, then ends every connection still open after `graceMs`.
 * `close` alone waits for each one. A connection that has sent no request, as
 * a browser's spare ones have not, is not idle to Node, so it would hold the
 * close until the 60-second headers timeout, and a client could hold one open
 * without any token.
 */
export function closeWithin(
  server: ServerType,
  graceMs: number,
): Promise<void> {
  const closed = new Promise<void>((resolve, reject) =>
    server.close((e) => (e ? reject(e) : resolve())),
  );
  const end = () => {
    if ("closeAllConnections" in server) server.closeAllConnections();
  };
  if (graceMs === 0) {
    end();
    return closed;
  }
  const timer = setTimeout(end, graceMs);
  return closed.finally(() => clearTimeout(timer));
}
