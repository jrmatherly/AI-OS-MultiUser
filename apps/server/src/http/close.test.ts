import { createServer, get, type Server } from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";
import { afterEach, expect, it } from "vitest";
import { closeWithin, trackRequests } from "./close.js";

const sockets: Socket[] = [];
afterEach(() => {
  for (const s of sockets.splice(0)) s.destroy();
});

async function listening(
  replyAfterMs = 0,
  tracked = false,
): Promise<[Server, number]> {
  const server = createServer((_req, res) => {
    setTimeout(() => res.end("ok"), replyAfterMs);
  });
  if (tracked) trackRequests(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return [server, (server.address() as AddressInfo).port];
}

/** A connection that sends nothing, as a browser's spare one does. */
async function spare(server: Server, port: number): Promise<void> {
  // The close must find it accepted: one still in the backlog holds nothing.
  const accepted = new Promise<void>((r) =>
    server.once("connection", () => r()),
  );
  sockets.push(connect(port, "127.0.0.1"));
  await accepted;
}

/** A request the server has begun to answer, and its body. */
async function underWay(
  server: Server,
  port: number,
): Promise<{ body: Promise<string> }> {
  const begun = new Promise<void>((r) => server.once("request", () => r()));
  const body = new Promise<string>((resolve, reject) => {
    get({ port, host: "127.0.0.1", agent: false }, (res) => {
      let text = "";
      res.on("data", (c: Buffer) => {
        text += c.toString();
      });
      res.on("end", () => resolve(text));
    }).on("error", reject);
  });
  await begun;
  // In an object: an async function would wait for a promise it returned.
  return { body };
}

it("a connection that sent no request does not hold the close past the grace", async () => {
  const [server, port] = await listening();
  await spare(server, port);
  const started = Date.now();
  await closeWithin(server, 200);
  // Node alone waits until the client lets go.
  expect(Date.now() - started).toBeLessThan(3_000);
});

it("with no grace the close ends such a connection at once", async () => {
  const [server, port] = await listening();
  await spare(server, port);
  const started = Date.now();
  await closeWithin(server, 0);
  expect(Date.now() - started).toBeLessThan(1_000);
});

it("a request answered within the grace gets its answer", async () => {
  const [server, port] = await listening(100);
  const { body } = await underWay(server, port);
  await closeWithin(server, 2_000);
  expect(await body).toBe("ok");
});

it("on a tracked server a connection that sent no request ends at once, whatever the grace", async () => {
  const [server, port] = await listening(0, true);
  await spare(server, port);
  const started = Date.now();
  await closeWithin(server, 60_000);
  expect(Date.now() - started).toBeLessThan(3_000);
});

it("on a tracked server a request under way is answered beside one, and the close follows its answer", async () => {
  const [server, port] = await listening(300, true);
  await spare(server, port);
  const { body } = await underWay(server, port);
  const started = Date.now();
  await closeWithin(server, 60_000);
  expect(await body).toBe("ok");
  expect(Date.now() - started).toBeLessThan(5_000);
});
