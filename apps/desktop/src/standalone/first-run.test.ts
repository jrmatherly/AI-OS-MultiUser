import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  newSecrets,
  readSecrets,
  type Vault,
  writeSecrets,
} from "../secrets.js";
import {
  placeRestore,
  planRecovery,
  planStart,
  prepareStart,
  type RestoreMarker,
  recoverRestore,
  standaloneEnv,
} from "./first-run.js";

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

const marker: RestoreMarker = {
  replaced: "replaced-20261201-100000",
  startedAt: "2026-12-01T10:00:00.000Z",
};
const found = {
  marker,
  data: true,
  secrets: true,
  incomingData: false,
  incomingSecrets: false,
};

test("planRecovery is none with no marker", () => {
  expect(planRecovery({ ...found, marker: null })).toBe("none");
  expect(
    planRecovery({ ...found, marker: null, data: false, incomingData: true }),
  ).toBe("none");
});

test("planRecovery is finish with a marker, data and secrets present and nothing incoming", () => {
  expect(planRecovery(found)).toBe("finish");
});

test("planRecovery is roll-back with a marker and data/ absent", () => {
  expect(planRecovery({ ...found, data: false })).toBe("roll-back");
});

test("planRecovery is roll-back with a marker and secrets.bin.incoming still present", () => {
  expect(planRecovery({ ...found, incomingSecrets: true })).toBe("roll-back");
});

/** Every file under `root` and its text, so a test can say nothing changed. */
function files(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(root, { recursive: true, withFileTypes: true }))
    if (e.isFile()) {
      const path = join(e.parentPath, e.name);
      out[path.slice(root.length + 1)] = readFileSync(path, "latin1");
    }
  return out;
}

/** An install with notes in data/ and a secrets.bin the vault cannot open. */
function installWithUnreadableSecrets() {
  const dir = mkdtempSync(join(tmpdir(), "aios-restore-"));
  mkdirSync(join(dir, "data"));
  writeFileSync(join(dir, "data", "PG_VERSION"), "old notes\n");
  writeFileSync(join(dir, "secrets.bin"), Buffer.from([0, 1, 2, 250]));
  writeFileSync(join(dir, "settings.json"), "{}\n");
  return dir;
}

const restored = newSecrets();
const database = async (into: string) => {
  mkdirSync(into);
  writeFileSync(join(into, "PG_VERSION"), "restored notes\n");
};

test("a restore over an unreadable secrets.bin keeps it intact in the replaced folder", async () => {
  const dir = installWithUnreadableSecrets();
  const before = files(dir);
  await placeRestore(dir, { secrets: restored, vault, database });
  const replaced = readdirSync(dir).filter((n) => n.startsWith("replaced-"));
  expect(replaced).toHaveLength(1);
  const kept = join(dir, replaced[0] as string);
  expect(files(kept)).toEqual({
    "data/PG_VERSION": before["data/PG_VERSION"],
    "secrets.bin": before["secrets.bin"],
  });
  expect(readSecrets(dir, vault)).toEqual(restored);
  expect(readFileSync(join(dir, "data", "PG_VERSION"), "utf8")).toBe(
    "restored notes\n",
  );
  expect(readdirSync(dir).sort()).toEqual(
    ["data", replaced[0], "secrets.bin", "settings.json"].sort(),
  );
});

test("a restore with nothing in place makes no replaced folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aios-restore-"));
  await placeRestore(dir, { secrets: restored, vault, database });
  expect(readdirSync(dir).sort()).toEqual(["data", "secrets.bin"]);
  expect(readSecrets(dir, vault)).toEqual(restored);
});

test("a database that does not unpack removes the incoming files and changes nothing else", async () => {
  const dir = installWithUnreadableSecrets();
  const before = files(dir);
  const failing = async (into: string) => {
    await database(into);
    throw new Error("unpack failed");
  };
  await expect(
    placeRestore(dir, { secrets: restored, vault, database: failing }),
  ).rejects.toThrow("unpack failed");
  expect(files(dir)).toEqual(before);
  expect(readdirSync(dir).sort()).toEqual([
    "data",
    "secrets.bin",
    "settings.json",
  ]);
});

test("files left by an earlier restore are DATA_EXISTS and stay as they were", async () => {
  const dir = installWithUnreadableSecrets();
  mkdirSync(join(dir, "data.incoming"));
  writeFileSync(join(dir, "data.incoming", "x"), "left");
  const before = files(dir);
  expect(await placeRestore(dir, { secrets: restored, vault, database })).toBe(
    "DATA_EXISTS",
  );
  expect(files(dir)).toEqual(before);
});

test("a step that fails after the move puts the old folder and its keys back", async () => {
  const dir = installWithUnreadableSecrets();
  const before = files(dir);
  await expect(
    placeRestore(dir, { secrets: restored, vault, database }, async () => {
      throw new Error("stopped");
    }),
  ).rejects.toThrow("stopped");
  expect(files(dir)).toEqual(before);
  expect(readdirSync(dir).sort()).toEqual([
    "data",
    "secrets.bin",
    "settings.json",
  ]);
});

/** The folder as a crash would leave it, by stopping placeRestore after its move. */
async function interrupted() {
  const dir = installWithUnreadableSecrets();
  const before = files(dir);
  let left = "";
  await expect(
    placeRestore(dir, { secrets: restored, vault, database }, async () => {
      left = mkdtempSync(join(tmpdir(), "aios-crash-"));
      // A copy of the folder at this moment is what the next launch finds.
      for (const [path, text] of Object.entries(files(dir))) {
        mkdirSync(join(left, path, ".."), { recursive: true });
        writeFileSync(join(left, path), text, "latin1");
      }
      for (const e of readdirSync(dir))
        if (!existsSync(join(left, e))) mkdirSync(join(left, e));
      throw new Error("crashed");
    }),
  ).rejects.toThrow("crashed");
  return { dir: left, before };
}

test("recoverRestore after a crash between the move and the rename rolls back", async () => {
  const { dir, before } = await interrupted();
  expect(existsSync(join(dir, "restore-pending.json"))).toBe(true);
  expect(existsSync(join(dir, "data"))).toBe(false);
  expect(recoverRestore(dir)).toBe("roll-back");
  expect(files(dir)).toEqual(before);
  expect(readdirSync(dir).sort()).toEqual([
    "data",
    "secrets.bin",
    "settings.json",
  ]);
});

test("recoverRestore after the data folder was renamed into place still rolls back", async () => {
  const { dir, before } = await interrupted();
  // Step 5's first rename happened, the second did not.
  const { renameSync } = await import("node:fs");
  renameSync(join(dir, "data.incoming"), join(dir, "data"));
  expect(recoverRestore(dir)).toBe("roll-back");
  expect(files(dir)).toEqual(before);
});

test("recoverRestore with both renames done only removes the marker", async () => {
  const { dir } = await interrupted();
  const { renameSync } = await import("node:fs");
  renameSync(join(dir, "data.incoming"), join(dir, "data"));
  renameSync(join(dir, "secrets.bin.incoming"), join(dir, "secrets.bin"));
  const now = files(dir);
  expect(recoverRestore(dir)).toBe("finish");
  const after = files(dir);
  expect(after).toEqual(
    Object.fromEntries(
      Object.entries(now).filter(([p]) => p !== "restore-pending.json"),
    ),
  );
  expect(readSecrets(dir, vault)).toEqual(restored);
});

test("recoverRestore with no marker changes nothing", () => {
  const dir = installWithUnreadableSecrets();
  mkdirSync(join(dir, "data.incoming"));
  const before = files(dir);
  expect(recoverRestore(dir)).toBe("none");
  expect(files(dir)).toEqual(before);
  expect(existsSync(join(dir, "data.incoming"))).toBe(true);
});
