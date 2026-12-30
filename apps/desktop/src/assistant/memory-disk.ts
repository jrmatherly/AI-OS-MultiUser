import { randomBytes } from "node:crypto";
import { chmod, mkdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ownFolder, run, StepError, step } from "./step.js";

type Command = readonly [string, ...string[]];
/** What makes a disk in memory, given its address, and what ends one, given its device or that of a volume on it. */
type Tool = { attach: Command; detach: Command };

export const HDIUTIL: Tool = {
  attach: ["/usr/bin/hdiutil", "attach", "-nomount"],
  detach: ["/usr/bin/hdiutil", "detach", "-force"],
};
export const DISKUTIL: Tool = {
  attach: ["/usr/sbin/diskutil", "image", "attach", "--noMount"],
  detach: ["/usr/sbin/diskutil", "eject", "force"],
};
/** macOS 27 has both, and calls hdiutil deprecated. A macOS whose diskutil cannot do it fails at once. */
const TOOLS: readonly Tool[] = [DISKUTIL, HDIUTIL];

/** 512 MB in sectors, taken only as it is used. */
const DISK = "ram://1048576";

const command = (word: string, c: Command, input?: string) =>
  run(word, 10_000, c, input);
const diskutil = (word: string, args: string[], input?: string) =>
  command(word, ["/usr/sbin/diskutil", ...args], input);

/** The device that `diskutil apfs` says it made. */
function made(word: string, said: string): string {
  const [, device] =
    /^Disk from APFS operation: (disk\d+(?:s\d+)?)$/m.exec(said) ?? [];
  if (device === undefined) throw new StepError(`${word} OUTPUT`);
  return device;
}

/** The answer of the first tool that does not fail. One that ran out of time ends it: it may have done its work, and then a second would make another disk, or end one that has taken the number since. */
async function first(
  word: "attach" | "detach",
  tools: readonly Tool[],
  arg: string,
): Promise<string> {
  let failed: unknown;
  for (const tool of tools) {
    try {
      return await command(word, [...tool[word], arg]);
    } catch (e) {
      failed ??= e;
      if (e instanceof StepError && e.message.endsWith(" TIMEOUT")) break;
    }
  }
  throw failed;
}

/** The devices of the disks mounted at `at`, the last one mounted first. */
async function mountedAt(at: string): Promise<string[]> {
  const real = await realpath(at).catch(() => at);
  return (await command("mounts", ["/sbin/mount"]))
    .split("\n")
    .flatMap((line) => {
      const [, device, where] =
        /^(\/dev\/disk\d+(?:s\d+)?) on (.*) \([^()]*\)$/.exec(line) ?? [];
      return device !== undefined && where === real ? [device] : [];
    })
    .reverse();
}

/** Ends every process that runs the file `program`. ps shows the path a program was started by, and the server starts this one by its real path (mac.ts). */
async function endAll(program: string): Promise<void> {
  const real = await realpath(dirname(program)).then(
    (dir) => join(dir, basename(program)),
    () => program,
  );
  const list = await command("processes", [
    "/bin/ps",
    "-axww",
    "-o",
    "pid=,comm=",
  ]);
  for (const line of list.split("\n")) {
    const [, pid, file] = /^ *(\d+) (.*)$/.exec(line) ?? [];
    if (file !== real) continue;
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {
      // It has just ended.
    }
  }
}

/**
 * Makes a disk that exists in memory alone and mounts it at `at`. What is on it is encrypted with a key that nothing
 * keeps, since another account may have opened its device before it was closed to them. The folder above is closed to
 * them too: the disk is mounted without owners, so a mode on it may not keep them out. Rejects with a StepError, also
 * when a disk is mounted there: `closeLeftover` comes first.
 */
export async function openMemoryDisk(
  at: string,
  program: string,
  tools = TOOLS,
): Promise<{
  /** `closeLeftover`, so it is safe to call twice. */
  close(): Promise<void>;
}> {
  await ownFolder(dirname(at));
  // macOS asks the person for an administrator's password before it mounts a disk over an encrypted one (run).
  if ((await mountedAt(at)).length > 0) throw new StepError("mount TAKEN");
  const said = await first("attach", tools, DISK);
  const device = /^\/dev\/disk\d+/.exec(said)?.[0];
  if (device === undefined) throw new StepError("attach OUTPUT");
  try {
    // hdiutil lets the group `staff` read both, and every account on the Mac is in it. One that opens a node before this
    // still reads the memory after it (run). diskutil's are closed from the start.
    for (const node of [device, device.replace("/dev/", "/dev/r")])
      await step("device", chmod(node, 0o600));
    const container = made(
      "container",
      await diskutil("container", ["apfs", "createContainer", device]),
    );
    const key = randomBytes(32).toString("base64");
    const add = ["apfs", "addVolume", container, "APFS", "AIOS assistant"];
    const secret = ["-stdinpassphrase", "-nomount"];
    const volume = made(
      "volume",
      await diskutil("volume", [...add, ...secret], key),
    );
    await diskutil("unlock", ["apfs", "unlockVolume", volume, ...secret], key);
    await step("folder", mkdir(at, { recursive: true }));
    await diskutil("mount", ["mount", "nobrowse", "-mountPoint", at, volume]);
  } catch (e) {
    await first("detach", tools, device).catch(() => {});
    throw e;
  }
  return { close: () => closeLeftover(at, program, tools) };
}

/**
 * Ends every process that runs `program`, then every disk mounted at `at`, used or not, and removes the folder. A disk
 * is found by where it is mounted and never by a device kept from before: macOS gives the number of an ejected disk to
 * the next one, which may be the person's. Rejects with a StepError.
 */
export async function closeLeftover(
  at: string,
  program: string,
  tools = TOOLS,
): Promise<void> {
  // A disk is ended by force, so a failure here is said once the disks are gone.
  const alive = await endAll(program).then(
    () => undefined,
    (e) => e,
  );
  // The last one mounted first, and none after one that fails: macOS ends no disk that another covers (run).
  for (const device of await mountedAt(at))
    await first("detach", tools, device);
  await step("folder", rm(at, { recursive: true, force: true }));
  if (alive !== undefined) throw alive;
}
