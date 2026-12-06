import { Worker } from "node:worker_threads";
const M = process.argv[2];
const code = `const { parentPort, workerData } = require("node:worker_threads");
import(workerData.m).then(({ Marked }) => { const p = new Marked(); const out = [];
  p.walkTokens(p.lexer(workerData.text), (t) => { if (t.type === "link" || t.type === "image") out.push(t.href); });
  parentPort.postMessage(out); });`;
const links = (text, ms) => new Promise((resolve) => {
  const w = new Worker(code, { eval: true, workerData: { m: M, text } });
  const timer = setTimeout(() => { w.terminate(); resolve("TIMEOUT"); }, ms);
  w.once("message", (v) => { clearTimeout(timer); w.terminate(); resolve(v); });
  w.once("error", (e) => { clearTimeout(timer); resolve(`ERROR ${e.name}`); });
});
let s = "", i = 0; while (s.length < 1048576) { s += " ".repeat(i * 2) + "- x\n"; i++; }
let ticks = 0; const iv = setInterval(() => ticks++, 10);
let t = performance.now();
console.log("nested 1 MiB:", await links(s.slice(0, 1048576), 1000), `${(performance.now() - t).toFixed(0)} ms, main-thread ticks ${ticks}`);
t = performance.now();
console.log("normal note:", await links("See [docs](https://example.com) and ![x](https://img).", 1000), `${(performance.now() - t).toFixed(0)} ms`);
console.log("nested >:", await links(">".repeat(1048576), 1000));
clearInterval(iv);
