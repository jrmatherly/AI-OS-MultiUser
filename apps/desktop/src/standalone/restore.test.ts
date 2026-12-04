import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { type Keychain, newSecrets } from "../secrets.js";
import {
  placeRestore,
  prepareStart,
  recoverRestore,
  restoreFs,
} from "./first-run.js";

// A crash matrix: every starting state, a stop after each file operation of a
// restore (its own roll-back included), then a stop after each operation of the
// next recovery, then two clean recoveries. Every file operation goes through
// `restoreFs`, so the Nth one can be made to throw.

const reversed = (b: Buffer) => Buffer.from(b).reverse();
const keychain: Keychain = {
  available: () => true,
  seal: (text) => reversed(Buffer.from(text)),
  open: (sealed) => reversed(sealed).toString(),
};

// Four contents no two of which are alike, so a mix of one's data with the other's keys shows.
const ORIGINAL_DATA = "original notes\n";
const ORIGINAL_SECRETS = keychain.seal(JSON.stringify(newSecrets()));
const UNREADABLE_SECRETS = Buffer.from([0, 1, 2, 250]);
const RESTORED_DATA = "restored notes\n";
const restoredSecrets = newSecrets();
const RESTORED_SECRETS = keychain.seal(JSON.stringify(restoredSecrets));

type Start = { data: boolean; secrets: Buffer | null };
const STARTS: Record<string, Start> = {
  "data and secrets": { data: true, secrets: ORIGINAL_SECRETS },
  "secrets only": { data: false, secrets: ORIGINAL_SECRETS },
  "data only": { data: true, secrets: null },
  neither: { data: false, secrets: null },
  "data and unreadable secrets": { data: true, secrets: UNREADABLE_SECRETS },
};

const root = mkdtempSync(join(tmpdir(), "aios-crash-matrix-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let folders = 0;
const fresh = () => join(root, String(++folders));

function install(start: Start): string {
  const dir = fresh();
  mkdirSync(dir);
  writeFileSync(join(dir, "settings.json"), "{}\n");
  if (start.data) {
    mkdirSync(join(dir, "data"));
    writeFileSync(join(dir, "data", "PG_VERSION"), ORIGINAL_DATA);
  }
  if (start.secrets !== null)
    writeFileSync(join(dir, "secrets.bin"), start.secrets);
  return dir;
}

/** Every entry under `dir`, a folder as `name/` and a file with its bytes, with the replaced folder's time left out. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(e.parentPath, e.name)
      .slice(dir.length + 1)
      .replaceAll("\\", "/")
      .replace(/^replaced-\d{8}-\d{6}/, "replaced");
    out[e.isDirectory() ? `${path}/` : path] = e.isDirectory()
      ? ""
      : readFileSync(join(e.parentPath, e.name), "latin1");
  }
  return out;
}

function restoredState(start: Start): Record<string, string> {
  const out: Record<string, string> = {
    "settings.json": "{}\n",
    "data/": "",
    "data/PG_VERSION": RESTORED_DATA,
    "secrets.bin": RESTORED_SECRETS.toString("latin1"),
  };
  if (start.data || start.secrets !== null) out["replaced/"] = "";
  if (start.data) {
    out["replaced/data/"] = "";
    out["replaced/data/PG_VERSION"] = ORIGINAL_DATA;
  }
  if (start.secrets !== null)
    out["replaced/secrets.bin"] = start.secrets.toString("latin1");
  return out;
}

// The seam: ops count up, and a plan says which one throws.
const real = { ...restoreFs };
let count = 0;
let plan: { failAt?: number; crashFrom?: number } = {};
function tick() {
  count++;
  if (count === plan.failAt || count >= (plan.crashFrom ?? Infinity))
    throw new Error(`stopped at operation ${count}`);
}
for (const k of Object.keys(real) as (keyof typeof real)[])
  (restoreFs as Record<string, unknown>)[k] = (...args: unknown[]) => {
    tick();
    return (real[k] as (...a: unknown[]) => unknown)(...args);
  };
function run<T>(p: typeof plan, fn: () => T): { count: number; value?: T } {
  count = 0;
  plan = p;
  try {
    const value = fn();
    return { count, value };
  } catch {
    return { count };
  } finally {
    plan = {};
  }
}
async function runAsync(p: typeof plan, fn: () => Promise<unknown>) {
  count = 0;
  plan = p;
  try {
    const value = await fn();
    return { count, value };
  } catch {
    return { count };
  } finally {
    plan = {};
  }
}

const restore = (dir: string) =>
  placeRestore(dir, {
    secrets: restoredSecrets,
    keychain,
    database: async (into) => {
      tick();
      mkdirSync(into);
      // A stop here leaves an empty, half-made folder.
      tick();
      writeFileSync(join(into, "PG_VERSION"), RESTORED_DATA);
    },
  });

/** (i) and (iii): the originals survive somewhere, and no start happens while the journal is there. */
function holds(dir: string, start: Start, where: string) {
  const now = snapshot(dir);
  if (start.data)
    expect(
      ["data/PG_VERSION", "replaced/data/PG_VERSION"].some(
        (p) => now[p] === ORIGINAL_DATA,
      ),
      `${where}: the original data/`,
    ).toBe(true);
  if (start.secrets !== null) {
    const bytes = start.secrets.toString("latin1");
    expect(
      ["secrets.bin", "replaced/secrets.bin"].some((p) => now[p] === bytes),
      `${where}: the original secrets.bin`,
    ).toBe(true);
  }
  if ("restore-pending.json" in now) {
    expect(
      prepareStart(dir, join(dir, "data"), keychain),
      `${where}: a start while the journal is there`,
    ).toEqual({ kind: "blocked", reason: "restore-unfinished" });
    expect(snapshot(dir), `${where}: prepareStart wrote`).toEqual(now);
  }
}

let scenarios = 0;

/** Every way the first recovery can stop, then two clean ones. */
function recoverEveryWay(dir: string, start: Start, where: string) {
  for (let k = 1; ; k++) {
    const copy = fresh();
    cpSync(dir, copy, { recursive: true });
    const stopped = run({ crashFrom: k }, () => recoverRestore(copy));
    const label = `${where}, recovery stopped at ${k}`;
    holds(copy, start, label);
    recoverRestore(copy);
    holds(copy, start, `${label}, then clean`);
    const settled = snapshot(copy);
    expect(
      [snapshot(install(start)), restoredState(start)],
      `${label}: neither the original nor the restored state`,
    ).toContainEqual(settled);
    recoverRestore(copy);
    expect(snapshot(copy), `${label}: a second recovery changed it`).toEqual(
      settled,
    );
    scenarios++;
    if (stopped.value !== undefined) break;
  }
}

/** Every way the restore can stop: a crash at op n, one failed op n, or op n failing and a crash at m during the roll-back. */
async function everyRestore(start: Start, name: string) {
  const plans: (typeof plan)[] = [];
  for (let n = 1; ; n++) {
    plans.push({ crashFrom: n });
    const dir = install(start);
    const r = await runAsync({ crashFrom: n }, () => restore(dir));
    if (r.value !== undefined) break;
    plans.push({ failAt: n });
    for (let m = n + 1; ; m++) {
      const d = install(start);
      const s = await runAsync({ failAt: n, crashFrom: m }, () => restore(d));
      plans.push({ failAt: n, crashFrom: m });
      // The roll-back ran to the end before op m: no later stop to try.
      if (s.count < m) break;
    }
  }
  for (const p of plans) {
    const dir = install(start);
    const outcome = await runAsync(p, () => restore(dir));
    const where = `${name}, restore ${JSON.stringify(p)}`;
    holds(dir, start, where);
    if ("restore-pending.json" in snapshot(dir)) {
      // A second restore over an unsettled journal is refused and changes nothing.
      const before = snapshot(dir);
      expect(await restore(dir), `${where}: a second restore`).toBe(
        "UNFINISHED",
      );
      expect(snapshot(dir)).toEqual(before);
    }
    if (outcome.value === "done")
      expect(snapshot(dir), where).toEqual(restoredState(start));
    recoverEveryWay(dir, start, where);
  }
  return plans.length;
}

for (const [name, start] of Object.entries(STARTS))
  test(`crash matrix: ${name}`, { timeout: 120_000 }, async () => {
    const before = scenarios;
    const plans = await everyRestore(start, name);
    expect(plans).toBeGreaterThan(10);
    expect(scenarios - before).toBeGreaterThan(plans);
    console.log(
      `crash matrix: ${name}: ${plans} restore stops, ${scenarios - before} scenarios`,
    );
  });
