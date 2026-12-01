import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  newSecrets,
  readSecrets,
  type Vault,
  writeSecrets,
} from "../secrets.js";
import { planStart, prepareStart, standaloneEnv } from "./first-run.js";

const kept = newSecrets();

test("with no secure storage nothing starts, whatever is on disk", () => {
  for (const dataExists of [true, false])
    for (const secrets of [kept, "missing", "unreadable"] as const)
      expect(planStart({ dataExists, secrets, vaultAvailable: false })).toEqual(
        { kind: "blocked", reason: "storage-unavailable" },
      );
});

test("no data and no secrets: a first run with new secrets", () => {
  const plan = planStart({
    dataExists: false,
    secrets: "missing",
    vaultAvailable: true,
  });
  expect(plan.kind === "start" && plan.firstRun).toBe(true);
  if (plan.kind !== "start") return;
  expect(Buffer.from(plan.secrets.pepper, "base64")).toHaveLength(32);
  expect(plan.secrets.pepper).not.toBe(kept.pepper);
});

test("no data but secrets: a first run with those secrets", () => {
  expect(
    planStart({ dataExists: false, secrets: kept, vaultAvailable: true }),
  ).toEqual({ kind: "start", secrets: kept, firstRun: true });
});

test("data and secrets: a start with those secrets", () => {
  expect(
    planStart({ dataExists: true, secrets: kept, vaultAvailable: true }),
  ).toEqual({ kind: "start", secrets: kept, firstRun: false });
});

test("data but no readable secrets: blocked, and no new secrets", () => {
  for (const secrets of ["missing", "unreadable"] as const)
    expect(
      planStart({ dataExists: true, secrets, vaultAvailable: true }),
    ).toEqual({ kind: "blocked", reason: "secrets-missing" });
});

test("no data and unreadable secrets: blocked", () => {
  expect(
    planStart({
      dataExists: false,
      secrets: "unreadable",
      vaultAvailable: true,
    }),
  ).toEqual({ kind: "blocked", reason: "secrets-missing" });
});

test("standaloneEnv never includes a key ending in PASSWORD", () => {
  const env = standaloneEnv(kept, "/data");
  expect(Object.keys(env).filter((k) => k.endsWith("PASSWORD"))).toEqual([]);
  expect(Object.values(env)).not.toContain(kept.password);
  expect(env).toEqual({
    PUBLIC_URL: "http://localhost",
    PGLITE_DIR: "/data",
    BETTER_AUTH_SECRETS: `1:${kept.authSecret}`,
    PERSONAL_KEY_PEPPER: kept.pepper,
    AUTH_OAUTH_CLIENT_HOSTS: "none",
    AUTH_DESKTOP_SIGN_IN: "false",
  });
});

const reversed = (b: Buffer) => Buffer.from(b).reverse();
const vault: Vault = {
  available: () => true,
  seal: (text) => reversed(Buffer.from(text)),
  open: (sealed) => reversed(sealed).toString(),
};

test("a first run has written its secrets when prepareStart returns, and made no data folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "aios-prepare-"));
  const data = join(dir, "data");
  const plan = prepareStart(dir, data, vault);
  expect(plan.kind === "start" && plan.firstRun).toBe(true);
  if (plan.kind !== "start") return;
  expect(readSecrets(dir, vault)).toEqual(plan.secrets);
  expect(existsSync(data)).toBe(false);
});

test("prepareStart with data and no secrets writes none", () => {
  const dir = mkdtempSync(join(tmpdir(), "aios-prepare-"));
  mkdirSync(join(dir, "data"));
  expect(prepareStart(dir, join(dir, "data"), vault)).toEqual({
    kind: "blocked",
    reason: "secrets-missing",
  });
  expect(readSecrets(dir, vault)).toBe("missing");
});

test("prepareStart reuses the secrets on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "aios-prepare-"));
  const kept = newSecrets();
  writeSecrets(dir, vault, kept);
  mkdirSync(join(dir, "data"));
  expect(prepareStart(dir, join(dir, "data"), vault)).toEqual({
    kind: "start",
    secrets: kept,
    firstRun: false,
  });
});
