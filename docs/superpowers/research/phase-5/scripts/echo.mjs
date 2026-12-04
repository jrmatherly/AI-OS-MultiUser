import http from "node:http";
http.createServer((q, s) => { console.log(q.method, q.url, "x-api-key=" + q.headers["x-api-key"]); s.end("echo-ok\n"); }).listen(18099, "0.0.0.0", () => console.log("echo listening"));
