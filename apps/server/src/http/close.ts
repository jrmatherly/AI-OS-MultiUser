import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { ServerType } from "@hono/node-server";

/** Every open connection of a tracked server, with how many requests it carries now. */
type Seen = { open: Map<Socket, number>; stopping: boolean };
const seen = new WeakMap<object, Seen>();

/**
 * Notes which connections carry a request, so `closeWithin` can end the
 * others at once. Call it when the server is made.
 */
export function trackRequests(server: Server): void {
  const state: Seen = { open: new Map(), stopping: false };
  seen.set(server, state);
  server.on("connection", (socket: Socket) => {
    state.open.set(socket, 0);
    socket.once("close", () => state.open.delete(socket));
  });
  server.on("request", (req: IncomingMessage, res: ServerResponse) => {
    const socket = req.socket;
    state.open.set(socket, (state.open.get(socket) ?? 0) + 1);
    res.once("close", () => {
      const left = (state.open.get(socket) ?? 1) - 1;
      if (state.open.has(socket)) state.open.set(socket, left);
      // Answered while stopping: nothing more is coming on it.
      if (state.stopping && left === 0) socket.destroy();
    });
  });
}

/**
 * Stops listening, then ends every connection still open after `graceMs`.
 * `close` alone waits for each one. A connection that has sent no request, as
 * a browser's spare ones have not, is not idle to Node, so it holds the close
 * until the client lets go, and a client could hold one open without any
 * token. On a tracked server those end at once and only requests under way
 * get the grace.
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
  const state = seen.get(server);
  if (state !== undefined) {
    state.stopping = true;
    for (const [socket, requests] of state.open) {
      if (requests === 0) socket.destroy();
    }
  }
  const timer = setTimeout(end, graceMs);
  return closed.finally(() => clearTimeout(timer));
}
