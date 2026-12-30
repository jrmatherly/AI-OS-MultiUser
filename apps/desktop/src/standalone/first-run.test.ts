import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { expect, test } from "vitest";
import {
  type Keychain,
  newSecrets,
  readSecrets,
  writeSecrets,
} from "../secrets.js";
import { CookieJar } from "../transport/jar.js";
import { socketName } from "../transport/socket.js";
import {
  nothingHere,
  placeRestore,
  planRecovery,
  planStart,
  prepareStart,
  processEnv,
  type RestoreMarker,
  recoverRestore,
  restoreFs,
  setAssistantLimit,
  standaloneEnv,
} from "./first-run.js";

const kept = newSecrets();

test("nothing is here only when both the notes and their keys are absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "aios-nothing-"));
  expect(nothingHere(dir)).toBe(true);
  writeFileSync(join(dir, "secrets.bin"), "");
  // Keys without notes is a first run that stopped, and starts as one.
  expect(nothingHere(dir)).toBe(false);
  mkdirSync(join(dir, "data"));
  expect(nothingHere(dir)).toBe(false);
  const other = mkdtempSync(join(tmpdir(), "aios-nothing-"));
  mkdirSync(join(other, "data"));
  // Notes without keys is the missing-keys page, never this one.
  expect(nothingHere(other)).toBe(false);
});

test("with no secure storage nothing starts, whatever is on disk", () => {
  for (const dataExists of [true, false])
    for (const secrets of [kept, "missing", "unreadable"] as const)
      expect(
        planStart({
          restorePending: false,
          dataExists,
          secrets,
          vaultAvailable: false,
        }),
      ).toEqual({ kind: "blocked", reason: "storage-unavailable" });
});

test("no data and no secrets: a first run with new secrets", () => {
  const plan = planStart({
    restorePending: false,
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
    planStart({
      restorePending: false,
      dataExists: false,
      secrets: kept,
      vaultAvailable: true,
    }),
  ).toEqual({ kind: "start", secrets: kept, firstRun: true });
});

test("data and secrets: a start with those secrets", () => {
  expect(
    planStart({
      restorePending: false,
      dataExists: true,
      secrets: kept,
      vaultAvailable: true,
    }),
  ).toEqual({ kind: "start", secrets: kept, firstRun: false });
});

test("data but no readable secrets: blocked, and no new secrets", () => {
  for (const secrets of ["missing", "unreadable"] as const)
    expect(
      planStart({
        restorePending: false,
        dataExists: true,
        secrets,
        vaultAvailable: true,
      }),
    ).toEqual({ kind: "blocked", reason: "secrets-missing" });
});

test("no data and unreadable secrets: blocked", () => {
  expect(
    planStart({
      restorePending: false,
      dataExists: false,
      secrets: "unreadable",
      vaultAvailable: true,
    }),
  ).toEqual({ kind: "blocked", reason: "secrets-missing" });
});

test("the server process gets PATH alone, and on Windows SystemRoot and windir too", () => {
  const env = {
    PATH: "/usr/bin",
    HOME: "/Users/example",
    SystemRoot: "C:\\Windows",
    windir: "C:\\Windows",
    BETTER_AUTH_SECRETS: "1:x",
  };
  expect(processEnv("darwin", env)).toEqual({ PATH: "/usr/bin" });
  expect(processEnv("win32", env)).toEqual({
    PATH: "/usr/bin",
    SystemRoot: "C:\\Windows",
    windir: "C:\\Windows",
  });
  expect(processEnv("win32", {})).toEqual({ PATH: "" });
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

test("the assistant's limit goes to the server in whole millionths, and an answer that is not a 2xx rejects", async () => {
  const seen: unknown[] = [];
  let status = 204;
  const { path, cleanup } = socketName(process.platform, tmpdir());
  const server = createServer(async (req, res) => {
    seen.push([
      req.method,
      req.url,
      req.headers["x-launch-token"],
      await new Response(Readable.toWeb(req) as ReadableStream).json(),
    ]);
    res.writeHead(status).end();
  });
  await new Promise<void>((done) => server.listen(path, done));
  const set = (dollars: number | null) =>
    setAssistantLimit(
      {
        kind: "socket",
        socketPath: path,
        token: "t",
        origin: "http://localhost",
      },
      new CookieJar(),
      dollars,
    );
  try {
    for (const dollars of [20, 0.07, null]) await set(dollars);
    const route = ["PUT", "/api/admin/usage/default-limit", "t"];
    expect(seen).toEqual([
      [...route, { limit: 20_000_000 }],
      [...route, { limit: 70_000 }],
      [...route, { limit: null }],
    ]);
    status = 404;
    // The code is what the log says of it.
    await expect(set(20)).rejects.toMatchObject({ code: "HTTP_404" });
  } finally {
    server.close();
    cleanup();
  }
});

const reversed = (b: Buffer) => Buffer.from(b).reverse();
const keychain: Keychain = {
  available: () => true,
  seal: (text) => reversed(Buffer.from(text)),
  open: (sealed) => reversed(sealed).toString(),
};

test("a first run has written its secrets when prepareStart returns, and made no data folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "aios-prepare-"));
  const data = join(dir, "data");
  const plan = prepareStart(dir, data, keychain);
  expect(plan.kind === "start" && plan.firstRun).toBe(true);
  if (plan.kind !== "start") return;
  expect(readSecrets(dir, keychain)).toEqual(plan.secrets);
  expect(existsSync(data)).toBe(false);
});

test("prepareStart with data and no secrets writes none", () => {
  const dir = mkdtempSync(join(tmpdir(), "aios-prepare-"));
  mkdirSync(join(dir, "data"));
  expect(prepareStart(dir, join(dir, "data"), keychain)).toEqual({
    kind: "blocked",
    reason: "secrets-missing",
  });
  expect(readSecrets(dir, keychain)).toBe("missing");
});

test("prepareStart reuses the secrets on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "aios-prepare-"));
  const kept = newSecrets();
  writeSecrets(dir, keychain, kept);
  mkdirSync(join(dir, "data"));
  expect(prepareStart(dir, join(dir, "data"), keychain)).toEqual({
    kind: "start",
    secrets: kept,
    firstRun: false,
  });
});

const marker: RestoreMarker = {
  replaced: "replaced-20261201-100000",
  moved: ["data", "secrets"],
  startedAt: "2026-12-01T10:00:00.000Z",
};
const found = {
  marker,
  data: true,
  secrets: true,
  incomingData: false,
  incomingSecrets: false,
  keptData: true,
  keptSecrets: true,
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

test("planRecovery is roll-back when a moved original is no longer in the replaced folder", () => {
  expect(planRecovery({ ...found, keptData: false })).toBe("roll-back");
  // Not moved, so not looked for.
  expect(
    planRecovery({
      ...found,
      marker: { ...marker, moved: ["secrets"] },
      keptData: false,
    }),
  ).toBe("finish");
});

/** Every file under `root` and its text, so a test can say nothing changed. */
function files(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(root, { recursive: true, withFileTypes: true }))
    if (e.isFile()) {
      const path = join(e.parentPath, e.name);
      out[path.slice(root.length + 1).replaceAll("\\", "/")] = readFileSync(
        path,
        "latin1",
      );
    }
  return out;
}

/** An install with notes in data/ and a secrets.bin the keychain cannot open. */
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
  await placeRestore(dir, { secrets: restored, keychain, database });
  const replaced = readdirSync(dir).filter((n) => n.startsWith("replaced-"));
  expect(replaced).toHaveLength(1);
  const kept = join(dir, replaced[0] as string);
  expect(files(kept)).toEqual({
    "data/PG_VERSION": before["data/PG_VERSION"],
    "secrets.bin": before["secrets.bin"],
  });
  expect(readSecrets(dir, keychain)).toEqual(restored);
  expect(readFileSync(join(dir, "data", "PG_VERSION"), "utf8")).toBe(
    "restored notes\n",
  );
  expect(readdirSync(dir).sort()).toEqual(
    ["data", replaced[0], "secrets.bin", "settings.json"].sort(),
  );
});

test("a restore with nothing in place makes no replaced folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aios-restore-"));
  await placeRestore(dir, { secrets: restored, keychain, database });
  expect(readdirSync(dir).sort()).toEqual(["data", "secrets.bin"]);
  expect(readSecrets(dir, keychain)).toEqual(restored);
});

test("a database that does not unpack removes the incoming files and changes nothing else", async () => {
  const dir = installWithUnreadableSecrets();
  const before = files(dir);
  const failing = async (into: string) => {
    await database(into);
    throw new Error("unpack failed");
  };
  await expect(
    placeRestore(dir, { secrets: restored, keychain, database: failing }),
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
  expect(
    await placeRestore(dir, { secrets: restored, keychain, database }),
  ).toBe("DATA_EXISTS");
  expect(files(dir)).toEqual(before);
});

test("a step that fails after the move puts the old folder and its keys back", async () => {
  const dir = installWithUnreadableSecrets();
  const before = files(dir);
  await expect(
    placeRestore(dir, { secrets: restored, keychain, database }, async () => {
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
    placeRestore(dir, { secrets: restored, keychain, database }, async () => {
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
  expect(readSecrets(dir, keychain)).toEqual(restored);
});

test("recoverRestore with no marker changes nothing", () => {
  const dir = installWithUnreadableSecrets();
  mkdirSync(join(dir, "data.incoming"));
  const before = files(dir);
  expect(recoverRestore(dir)).toBe("none");
  expect(files(dir)).toEqual(before);
  expect(existsSync(join(dir, "data.incoming"))).toBe(true);
});

test("a pending restore marker never yields a start plan, whatever is on disk", () => {
  for (const dataExists of [true, false])
    for (const secrets of [kept, "missing", "unreadable"] as const)
      expect(
        planStart({
          dataExists,
          secrets,
          vaultAvailable: true,
          restorePending: true,
        }),
      ).toEqual({ kind: "blocked", reason: "restore-unfinished" });
});

test("prepareStart with a marker and nothing in place makes no keys", () => {
  const dir = mkdtempSync(join(tmpdir(), "aios-prepare-"));
  writeFileSync(join(dir, "restore-pending.json"), JSON.stringify(marker));
  expect(prepareStart(dir, join(dir, "data"), keychain)).toEqual({
    kind: "blocked",
    reason: "restore-unfinished",
  });
  expect(readdirSync(dir)).toEqual(["restore-pending.json"]);
});

/** An install holding only `names` of data/ and secrets.bin, each with recognisable contents. */
function installWith(names: ("data" | "secrets.bin")[]) {
  const dir = mkdtempSync(join(tmpdir(), "aios-restore-"));
  if (names.includes("data")) {
    mkdirSync(join(dir, "data"));
    writeFileSync(join(dir, "data", "PG_VERSION"), "old notes\n");
  }
  if (names.includes("secrets.bin"))
    writeFileSync(join(dir, "secrets.bin"), Buffer.from([9, 8, 7]));
  return dir;
}

/** Runs placeRestore on `dir` and returns a copy of the folder as a crash after `renamed` of step 5 leaves it. */
async function crashAfterRenames(dir: string, renamed: string[]) {
  let left = "";
  await expect(
    placeRestore(dir, { secrets: restored, keychain, database }, async () => {
      left = mkdtempSync(join(tmpdir(), "aios-crash-"));
      for (const [path, text] of Object.entries(files(dir))) {
        mkdirSync(join(left, path, ".."), { recursive: true });
        writeFileSync(join(left, path), text, "latin1");
      }
      throw new Error("crashed");
    }),
  ).rejects.toThrow("crashed");
  const { renameSync } = await import("node:fs");
  for (const name of renamed)
    renameSync(join(left, `${name}.incoming`), join(left, name));
  return left;
}

test("with only secrets.bin before, a crash after the data rename rolls back to exactly that", async () => {
  const dir = installWith(["secrets.bin"]);
  const before = files(dir);
  const left = await crashAfterRenames(dir, ["data"]);
  expect(recoverRestore(left)).toBe("roll-back");
  expect(files(left)).toEqual(before);
  expect(readdirSync(left)).toEqual(["secrets.bin"]);
});

test("with only data/ before, a crash after the data rename rolls back to exactly that", async () => {
  const dir = installWith(["data"]);
  const before = files(dir);
  const left = await crashAfterRenames(dir, ["data"]);
  expect(recoverRestore(left)).toBe("roll-back");
  expect(files(left)).toEqual(before);
  expect(readdirSync(left)).toEqual(["data"]);
});

test("with only data/ before, a crash after the secrets rename finishes and keeps the old data", async () => {
  const dir = installWith(["data"]);
  const before = files(dir);
  const left = await crashAfterRenames(dir, ["data", "secrets.bin"]);
  expect(recoverRestore(left)).toBe("finish");
  expect(readSecrets(left, keychain)).toEqual(restored);
  const kept = readdirSync(left).filter((n) => n.startsWith("replaced-"));
  expect(kept).toHaveLength(1);
  expect(files(join(left, kept[0] as string))).toEqual(before);
});

test("a leftover temporary file from an earlier restore is DATA_EXISTS and stays", async () => {
  for (const name of ["restore-pending.json.tmp"]) {
    const dir = installWithUnreadableSecrets();
    writeFileSync(join(dir, name), "left");
    const before = files(dir);
    expect(
      await placeRestore(dir, { secrets: restored, keychain, database }),
    ).toBe("DATA_EXISTS");
    expect(files(dir)).toEqual(before);
  }
});

/** A journal and a folder that contradict it, as a hand edit or a moved folder leaves them. */
function contradicted(journal: object, files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "aios-journal-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(
    join(dir, "restore-pending.json"),
    JSON.stringify({ startedAt: "2026-12-01T10:00:00.000Z", ...journal }),
  );
  return dir;
}

const R = "replaced-20261201-100000";
const both = { replaced: R, moved: ["data", "secrets"] };
const CONTRADICTIONS: Record<string, [object, Record<string, string>]> = {
  "the replaced folder renamed by hand after the data swap (P2)": [
    both,
    {
      "data/PG_VERSION": "restored notes",
      "secrets.bin.incoming": "restored keys",
      "by-hand/data/PG_VERSION": "original notes",
      "by-hand/secrets.bin": "original keys",
    },
  ],
  "moved [] with only the original data/ in place (P3b)": [
    { replaced: null, moved: [] },
    { "data/PG_VERSION": "original notes" },
  ],
  "replaced names an older restore's folder, with a data.incoming (P5b)": [
    { replaced: "replaced-20250101-000000", moved: ["data", "secrets"] },
    {
      "data/PG_VERSION": "original notes",
      "secrets.bin": "original keys",
      "data.incoming/PG_VERSION": "restored notes",
      "replaced-20250101-000000/data/PG_VERSION": "older notes",
      "replaced-20250101-000000/secrets.bin": "older keys",
    },
  ],
  "moved names a data/ that never existed, after step 5 (P6)": [
    both,
    {
      "data/PG_VERSION": "restored notes",
      "secrets.bin": "restored keys",
      [`${R}/secrets.bin`]: "original keys",
    },
  ],
  "moved names a data/ that never existed, after a stop in step 5's roll-back":
    [
      both,
      {
        "data/PG_VERSION": "restored notes",
        "secrets.bin.incoming": "restored keys",
        [`${R}/secrets.bin`]: "original keys",
      },
    ],
  "the replaced folder holds a file the journal does not name": [
    both,
    {
      "data.incoming/PG_VERSION": "restored notes",
      "secrets.bin.incoming": "restored keys",
      [`${R}/data/PG_VERSION`]: "original notes",
      [`${R}/secrets.bin`]: "original keys",
      [`${R}/notes.txt`]: "someone's file",
    },
  ],
};

for (const [name, [journal, files_]] of Object.entries(CONTRADICTIONS))
  test(`recovery refuses and touches nothing: ${name}`, () => {
    const dir = contradicted(journal, files_);
    const before = files(dir);
    expect(() => recoverRestore(dir)).toThrow("does not match");
    expect(files(dir)).toEqual(before);
    expect(before["restore-pending.json"]).toBeDefined();
    expect(prepareStart(dir, join(dir, "data"), keychain)).toEqual({
      kind: "blocked",
      reason: "restore-unfinished",
    });
    expect(files(dir)).toEqual(before);
  });

test("the journal's folder entry is flushed before anything moves, and after it goes", async () => {
  const dir = installWithUnreadableSecrets();
  const ops: string[] = [];
  const real = { ...restoreFs };
  for (const k of Object.keys(real) as (keyof typeof real)[])
    (restoreFs as Record<string, unknown>)[k] = (...args: unknown[]) => {
      const [a, b] = args.map((x) =>
        typeof x === "string" ? x.slice(dir.length + 1) : "",
      );
      ops.push(`${k} ${a}${b ? ` ${b}` : ""}`.trim());
      return (real[k] as (...a: unknown[]) => unknown)(...args);
    };
  try {
    await placeRestore(dir, { secrets: restored, keychain, database });
  } finally {
    Object.assign(restoreFs, real);
  }
  const journalIn = ops.indexOf(
    "rename restore-pending.json.tmp restore-pending.json",
  );
  const firstMove = ops.findIndex((o) => o.startsWith("mkdir replaced-"));
  expect(journalIn).toBeGreaterThanOrEqual(0);
  expect(ops[journalIn + 1]).toBe("syncDir");
  expect(firstMove).toBeGreaterThan(journalIn + 1);
  expect(ops.slice(-2)).toEqual(["rm restore-pending.json", "syncDir"]);
});

for (const hidden of [".DS_Store", "._data"])
  test(`a ${hidden} file in the replaced folder does not block recovery`, async () => {
    const { dir, before } = await interrupted();
    const replaced = readdirSync(dir).find((n) => n.startsWith("replaced-"));
    expect(replaced).toBeDefined();
    const finder = join(replaced as string, hidden);
    writeFileSync(join(dir, finder), "Finder");
    expect(recoverRestore(dir)).toBe("roll-back");
    expect(files(dir)).toEqual({
      ...before,
      [`${replaced}/${hidden}`]: "Finder",
    });
    expect(readdirSync(dir).sort()).toEqual(
      ["data", replaced, "secrets.bin", "settings.json"].sort(),
    );
  });

/** Runs `run` with the `nth` call to `syncDir` (1-based, or "last") failing with EIO. */
async function withFailingSync<T>(
  nth: number | "last",
  run: () => Promise<T>,
): Promise<T> {
  const real = restoreFs.syncDir;
  let calls = 0;
  restoreFs.syncDir = (dir: string) => {
    calls++;
    // placeRestore syncs twice when it succeeds: after the journal goes in, and after it goes.
    if (calls === (nth === "last" ? 2 : nth))
      throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
    real(dir);
  };
  try {
    return await run();
  } finally {
    restoreFs.syncDir = real;
  }
}

test("a failed folder sync after the journal is removed does not fail a finished restore", async () => {
  const dir = installWithUnreadableSecrets();
  expect(
    await withFailingSync("last", () =>
      placeRestore(dir, { secrets: restored, keychain, database }),
    ),
  ).toBe("done");
  expect(readSecrets(dir, keychain)).toEqual(restored);
  expect(readFileSync(join(dir, "data", "PG_VERSION"), "utf8")).toBe(
    "restored notes\n",
  );
  expect(existsSync(join(dir, "restore-pending.json"))).toBe(false);
});

test("a failed folder sync after the journal is written stops the restore before anything moves", async () => {
  const dir = installWithUnreadableSecrets();
  const before = files(dir);
  await expect(
    withFailingSync(1, () =>
      placeRestore(dir, { secrets: restored, keychain, database }),
    ),
  ).rejects.toThrow("EIO");
  const { "restore-pending.json": journal, ...rest } = files(dir);
  expect(journal).toBeDefined();
  expect(rest).toEqual(before);
  expect(recoverRestore(dir)).toBe("roll-back");
  expect(files(dir)).toEqual(before);
  expect(readdirSync(dir).sort()).toEqual([
    "data",
    "secrets.bin",
    "settings.json",
  ]);
});
