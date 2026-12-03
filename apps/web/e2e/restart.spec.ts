import { connect } from "node:net";
import { expect, test } from "./fixtures";

// A browser keeps spare connections open. One held the server's stop until
// the browser let go, and timed out whichever test restarted the server.
test("a restart is not held by a connection that sent no request", async ({
  restartServer,
  baseURL,
}) => {
  const port = Number(new URL(baseURL ?? "").port);
  const socket = connect(port, "localhost");
  try {
    await new Promise<void>((r) => socket.once("connect", () => r()));
    const started = Date.now();
    await restartServer();
    expect(Date.now() - started).toBeLessThan(15_000);
  } finally {
    socket.destroy();
  }
});
