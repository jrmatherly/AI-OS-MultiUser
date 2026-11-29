import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { ConfigError, readEnv } from "./env.js";

function secretFile(content: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "aios-env-")), "secret");
  writeFileSync(path, content);
  return path;
}

test("reads NAME_FILE", () => {
  expect(readEnv("SECRET", { SECRET_FILE: secretFile("s3cret\n") })).toBe(
    "s3cret",
  );
});

test("both NAME and NAME_FILE is an error", () => {
  expect(() =>
    readEnv("SECRET", { SECRET: "a", SECRET_FILE: secretFile("b") }),
  ).toThrow(ConfigError);
});
