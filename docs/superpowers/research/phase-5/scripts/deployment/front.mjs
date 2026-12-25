// The repo's fake model (apps/server/src/testing/model.ts) behind TLS, because ASSISTANT_MODEL_BASE_URL must be https.
// POST /__script replaces the turns it answers with.
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { startFakeModel } from "./model.ts";

const fake = await startFakeModel([]);

https
  .createServer(
    {
      cert: readFileSync("/tls/tls.crt"),
      key: readFileSync("/tls/tls.key"),
    },
    async (req, res) => {
      if (req.url === "/__script") {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        fake.script(JSON.parse(raw));
        res.writeHead(204).end();
        return;
      }
      const up = http.request(
        fake.url + req.url,
        { method: req.method, headers: req.headers },
        (answer) => {
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
        },
      );
      up.on("error", () => res.destroy());
      res.on("close", () => up.destroy());
      req.pipe(up);
    },
  )
  .listen(8443, () => console.log("fake model on 8443"));
