import { createServer } from "node:http";
import { run } from "../main.js";
import { localSandbox, TEST_METER_KEY } from "./assistant.js";
import { type FakeTurn, startFakeModel } from "./model.js";

/**
 * The server for the browser tests of the assistant: main.ts with `claude`
 * run locally against a scripted model. The tests script the model through
 * POST /script and read what it was offered from GET /requests, on
 * 127.0.0.1:E2E_MODEL_CONTROL_PORT.
 */
// Set here, not by the callers, so the meter key has one home: the web and
// desktop tests cannot import it from @aios/server/testing without loading kit.js.
process.env.ASSISTANT_METER_KEY ??= TEST_METER_KEY;
process.env.ASSISTANT_MODEL_KEY ??= "e2e-model-key";
const model = await startFakeModel([]);
const sandboxes = localSandbox(model);
await run(() => ({ runtime: sandboxes, upstream: model.url }));

const control = createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/script") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    model.script(JSON.parse(raw) as FakeTurn[]);
    res.writeHead(204).end();
  } else if (req.method === "GET" && req.url === "/requests") {
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(
        JSON.stringify(
          model.requests.map((r) => r.body.tools.map((t) => t.name)),
        ),
      );
  } else res.writeHead(404).end();
});
control.listen(Number(process.env.E2E_MODEL_CONTROL_PORT), "127.0.0.1");

// No exit here: run's own handler stops the pool, and with it every sandbox, then exits.
process.once("SIGTERM", () => {
  control.close();
  void model.close();
});
