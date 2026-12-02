// How long a device takes to open N vault notes with core's own sealNote/openNote, and to scan them as searchPersonal does.
import { randomBytes, randomUUID } from "node:crypto";
import { sealNote, openNote } from "../../../../../../packages/core/dist/crypto/aead.js";
const words = Array.from({ length: 5000 }, () => randomBytes(4).toString("hex"));
const body = (chars) => { let s = ""; while (s.length < chars) s += words[(Math.random() * words.length) | 0] + " "; return s; };
const key = randomBytes(32);
for (const [n, chars] of [[2000, 4000], [10000, 4000], [2000, 50000], [50000, 2000]]) {
  const owner = "u1";
  const sealed = [];
  for (let i = 0; i < n; i++) {
    const aad = { ownerId: owner, noteId: randomUUID(), revision: 1 };
    sealed.push({ aad, s: await sealNote(key, aad, { path: `n/${i}.md`, title: `Note ${i}`, tags: [], body: body(chars) }) });
  }
  const before = process.memoryUsage().heapUsed;
  let t = performance.now();
  const open = [];
  for (const { aad, s } of sealed) open.push(await openNote(key, aad, s));
  const openMs = performance.now() - t;
  globalThis.gc?.();
  const heapMiB = (process.memoryUsage().heapUsed - before) / 2 ** 20;
  const re = /zzzznotthere/iu; // worst case: no hit, every note scanned
  t = performance.now();
  let hits = 0;
  for (const p of open) if ([p.title, p.path, p.body].some((x) => re.test(x))) hits++;
  const scanMs = performance.now() - t;
  console.log({ notes: n, charsEach: chars, plainMiB: +(n * chars / 2 ** 20).toFixed(1), openMs: Math.round(openMs), heapMiB: Math.round(heapMiB), scanMs: +scanMs.toFixed(1), hits });
}
