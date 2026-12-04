import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { expect, test } from "vitest";

const SRC = resolve(import.meta.dirname, "..");
const FORBIDDEN = [
  /\bfetch\b/,
  /XMLHttpRequest/,
  /WebSocket/,
  /EventSource/,
  /sendBeacon/,
  /RTCPeerConnection/,
];
// A package added here is read first: none of these reaches the network.
const PACKAGES = ["dompurify", "marked", "react", "react-dom/client"];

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

/** Every module src/vault/main.tsx reaches through relative imports inside apps/web/src, and the packages they import. */
function walk(entry: string) {
  const modules = new Map<string, string>();
  const packages = new Set<string>();
  const todo = [entry];
  for (let file = todo.pop(); file !== undefined; file = todo.pop()) {
    if (modules.has(file)) continue;
    const text = readFileSync(file, "utf8");
    modules.set(file, text);
    for (const m of text.matchAll(
      /(?:from|import)\s*\(?\s*["']([^"']+)["']/g,
    )) {
      const spec = m[1] ?? "";
      if (!spec.startsWith(".")) packages.add(spec);
      else {
        const next = resolveImport(file, spec);
        if (next.startsWith(SRC)) todo.push(next);
      }
    }
  }
  return { modules, packages };
}

test("the vault window's code reaches nothing that can use the network", () => {
  const { modules, packages } = walk(join(SRC, "vault", "main.tsx"));
  expect(modules.size).toBeGreaterThan(3);
  expect([...packages].sort()).toEqual(PACKAGES);
  for (const [file, text] of modules) {
    const name = relative(SRC, file);
    expect(name).not.toBe(join("api", "client.ts"));
    for (const word of FORBIDDEN)
      expect(text, `${name}: ${word}`).not.toMatch(word);
  }
});
