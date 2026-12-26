// The repo's fake model (apps/server/src/testing/model.ts) behind TLS, because ASSISTANT_MODEL_BASE_URL must be https.
// On 127.0.0.1:8081, for ask.mjs: POST replaces the turns it answers with, GET says how many it has been asked for since.
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { startFakeModel } from "./model.ts";

const fake = await startFakeModel([]);

http
  .createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.method === "POST") fake.script(JSON.parse(raw));
    res.end(String(fake.requests.length));
  })
  .listen(8081, "127.0.0.1");

https
  .createServer(
    {
      cert: readFileSync("/tls/tls.crt"),
      key: readFileSync("/tls/tls.key"),
    },
    (req, res) => {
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
