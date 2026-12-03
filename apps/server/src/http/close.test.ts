import { createServer, get, type Server } from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";
import { afterEach, expect, it } from "vitest";
import { closeWithin } from "./close.js";

const sockets: Socket[] = [];
afterEach(() => {
  for (const s of sockets.splice(0)) s.destroy();
});

async function listening(replyAfterMs = 0): Promise<[Server, number]> {
  const server = createServer((_req, res) => {
    setTimeout(() => res.end("ok"), replyAfterMs);
  });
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

it("a connection that sent no request does not hold the close past the grace", async () => {
  const [server, port] = await listening();
  await spare(server, port);
  const started = Date.now();
  await closeWithin(server, 200);
  // Node alone waits for its 60-second headers timeout.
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
  const body = new Promise<string>((resolve, reject) => {
    get({ port, host: "127.0.0.1", agent: false }, (res) => {
      let text = "";
      res.on("data", (c: Buffer) => {
        text += c.toString();
      });
      res.on("end", () => resolve(text));
    }).on("error", reject);
  });
  // The request is in flight before the close starts.
  await new Promise((r) => setTimeout(r, 30));
  await closeWithin(server, 2_000);
  expect(await body).toBe("ok");
});
