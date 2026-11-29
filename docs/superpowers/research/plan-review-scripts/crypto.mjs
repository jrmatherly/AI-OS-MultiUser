// Check 10: AES-256-GCM with AAD in Node WebCrypto, and Argon2id timing with hash-wasm.
import { argon2id } from "hash-wasm";
const { subtle } = globalThis.crypto;
const raw = crypto.getRandomValues(new Uint8Array(32));
const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
const iv = crypto.getRandomValues(new Uint8Array(12));
const aad = new TextEncoder().encode("alice\nnote-1\n1");
const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, key, new TextEncoder().encode(JSON.stringify({ body: "hi" })));
console.log("ciphertext bytes", ct.byteLength, "(plaintext 13 + 16 tag)");
console.log("same AAD:", new TextDecoder().decode(await subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad }, key, ct)));
try { await subtle.decrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode("alice\nnote-1\n2") }, key, ct); console.log("changed AAD: DECRYPTED (bad)"); }
catch (e) { console.log("changed AAD:", e.name, e.message); }
for (const p of [{ memoryKiB: 65536, iterations: 3 }, { memoryKiB: 19456, iterations: 2 }]) {
  const times = [];
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    await argon2id({ password: "correct horse battery", salt: crypto.getRandomValues(new Uint8Array(16)), parallelism: 1, iterations: p.iterations, memorySize: p.memoryKiB, hashLength: 32, outputType: "binary" });
    times.push(Math.round(performance.now() - t));
  }
  console.log(`argon2id m=${p.memoryKiB} t=${p.iterations} p=1: ms`, times.join(", "));
}
