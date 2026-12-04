import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { expect, test } from "vitest";

const SRC = resolve(import.meta.dirname, "..");
const FORBIDDEN = [
  "fetch(",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "sendBeacon",
  "RTCPeerConnection",
];

/** The file a relative import names: as written, or with a source extension. */
function resolveImport(from: string, spec: string): string {
  const base = resolve(dirname(from), spec);
  const found = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
  ].find((f) => existsSync(f) && statSync(f).isFile());
  if (found === undefined)
    throw new Error(
      `${relative(SRC, from)} imports ${spec}, which is not found`,
    );
  return found;
}

/** Every module src/vault/main.tsx reaches through relative imports inside apps/web/src. */
function walk(entry: string): Map<string, string> {
  const seen = new Map<string, string>();
  const todo = [entry];
  for (let file = todo.pop(); file !== undefined; file = todo.pop()) {
    if (seen.has(file)) continue;
    const text = readFileSync(file, "utf8");
    seen.set(file, text);
    for (const m of text.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)) {
      const spec = m[1] ?? "";
      if (spec.startsWith(".")) {
        const next = resolveImport(file, spec);
        if (next.startsWith(SRC)) todo.push(next);
      }
    }
  }
  return seen;
}

test("the vault window's code reaches nothing that can use the network", () => {
  const modules = walk(join(SRC, "vault", "main.tsx"));
  expect(modules.size).toBeGreaterThan(3);
  for (const [file, text] of modules) {
    const name = relative(SRC, file);
    expect(name).not.toBe(join("api", "client.ts"));
    expect(text, name).not.toMatch(/["']react-router["']/);
    for (const word of FORBIDDEN)
      expect(text, `${name}: ${word}`).not.toContain(word);
  }
});
