import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closeLeftover,
  DISKUTIL,
  HDIUTIL,
  openMemoryDisk,
} from "./memory-disk.js";

vi.setConfig({ testTimeout: 60_000 });

const mounts = () => execFileSync("/sbin/mount", { encoding: "utf8" });
/** The devices mounted at `at`. */
const devices = (at: string) =>
  mounts()
    .split("\n")
    .filter((line) => line.includes(` on ${at} (`))
    .map((line) => line.split(" ")[0] ?? "");
const memoryDisks = () =>
  execFileSync("/usr/bin/hdiutil", ["info"], { encoding: "utf8" }).split(
    "ram://1048576",
  ).length - 1;
const mode = (path: string) => statSync(path).mode & 0o777;

describe.skipIf(process.platform !== "darwin")("on a Mac", () => {
  // With a space and an accent, as "Application Support" and a person's name have.
  const base = realpathSync(mkdtempSync(join(tmpdir(), "disk é ")));
  const program = join(base, "claude");
  const other = join(base, "claude two");
  const made: string[] = [];
  const at = () => {
    const path = join(mkdtempSync(join(base, "a ")), "assistant", "memory");
    made.push(path);
    return path;
  };
  beforeAll(() => {
    // A copy of a program of macOS's own is killed as it starts (run).
    for (const path of [program, other])
      execFileSync("/usr/bin/cc", ["-x", "c", "-o", path, "-"], {
        input:
          "#include <unistd.h>\nint main(void) { write(1, &(char){'.'}, 1); pause(); }\n",
      });
  });
  afterEach(async () => {
    vi.useRealTimers();
    for (const path of made.splice(0)) await closeLeftover(path, program);
  });

  /** Runs `file` with its working folder in `cwd`, as Claude Code's is on the disk. */
  const start = async (file: string, cwd: string) => {
    const child = spawn(file, { cwd, stdio: ["ignore", "pipe", "ignore"] });
    const ended = once(child, "exit");
    await once(child.stdout, "data");
    return { child, ended };
  };

  // An older macOS has no such verb, or no disk in memory in what it says of it.
  const { stdout } = spawnSync("/usr/sbin/diskutil", ["image", "attach"], {
    encoding: "utf8",
  });
  const tools = [
    ["hdiutil", HDIUTIL] as const,
    ...(stdout?.includes("ram://") ? [["diskutil", DISKUTIL] as const] : []),
  ];

  it.each(tools)(
    "%s makes a disk that this account alone can read, and ends it",
    async (_name, tool) => {
      const where = at();
      mkdirSync(dirname(where));
      chmodSync(dirname(where), 0o755);
      const before = memoryDisks();
      const disk = await openMemoryDisk(where, program, [tool]);
      const [device = "", ...more] = devices(where);
      expect(more).toEqual([]);
      expect(device).toMatch(/^\/dev\/disk\d+$/);
      expect(mode(device)).toBe(0o600);
      expect(mode(device.replace("disk", "rdisk"))).toBe(0o600);
      expect(mode(dirname(where))).toBe(0o700);
      expect(mounts()).toMatch(new RegExp(`${device} on .*nobrowse`));
      writeFileSync(join(where, "note"), "text");
      await disk.close();
      expect(devices(where)).toEqual([]);
      await vi.waitFor(() => expect(memoryDisks()).toBe(before), 5_000);
      await disk.close();
    },
  );

  it("a disk that our program uses closes, and only our program is ended", async () => {
    const where = at();
    const disk = await openMemoryDisk(where, program);
    const ours = await start(program, where);
    const theirs = await start(other, base);
    try {
      await disk.close();
      expect(devices(where)).toEqual([]);
      expect(await ours.ended).toEqual([null, "SIGKILL"]);
      expect(theirs.child.exitCode ?? theirs.child.signalCode).toBeNull();
    } finally {
      theirs.child.kill("SIGKILL");
    }
  });

  it.each(tools)(
    "%s closes a disk that another program uses",
    async (_name, tool) => {
      const where = at();
      const disk = await openMemoryDisk(where, program, [tool]);
      const theirs = await start(other, where);
      try {
        await disk.close();
        expect(devices(where)).toEqual([]);
      } finally {
        theirs.child.kill("SIGKILL");
      }
    },
  );

  it("every disk an earlier launch left is ended, with what lies under it", async () => {
    const where = at();
    mkdirSync(where, { recursive: true });
    writeFileSync(join(where, "beneath"), "text");
    await openMemoryDisk(where, program);
    await openMemoryDisk(where, program);
    expect(devices(where)).toHaveLength(2);
    const ours = await start(program, base);
    // One tool alone: the second ends some disks that the first could not in the wrong order.
    await closeLeftover(where, program, [HDIUTIL]);
    expect(await ours.ended).toEqual([null, "SIGKILL"]);
    expect(devices(where)).toEqual([]);
    expect(readdirSync(dirname(where))).toEqual([]);
  });

  it("a disk that does not detach is said, and the next try ends every one", async () => {
    const where = at();
    await openMemoryDisk(where, program);
    await openMemoryDisk(where, program);
    // Fails once, and after that is hdiutil.
    const once = `[ -e "$0" ] && exec /usr/bin/hdiutil detach -force "$1"; touch "$0"; exit 3`;
    const detach = ["/bin/sh", "-c", once, join(base, "failed")] as const;
    const tools = [{ ...HDIUTIL, detach }];
    const e = await closeLeftover(where, program, tools).catch((e) => e);
    expect(e.message).toBe("detach 3");
    await closeLeftover(where, program, tools);
    expect(devices(where)).toEqual([]);
  });

  it("a disk is ended when the processes cannot be listed", async () => {
    const where = at();
    await openMemoryDisk(where, program);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const closed = closeLeftover(where, program).catch((e) => e.message);
    while (vi.getTimerCount() === 0) await new Promise((r) => setImmediate(r));
    vi.advanceTimersByTime(10_000);
    expect(await closed).toBe("processes TIMEOUT");
    expect(devices(where)).toEqual([]);
  });

  it("with nothing left, and no folder at all, closing does nothing", async () => {
    await closeLeftover(join(base, "none", "memory"), join(base, "none", "x"));
  });

  it("a disk that cannot be mounted is not left behind", async () => {
    const where = at();
    mkdirSync(dirname(where));
    writeFileSync(where, "a file in its place");
    const before = memoryDisks();
    const e = await openMemoryDisk(where, program).catch((e) => e);
    expect(e.message).toBe("folder EEXIST");
    await vi.waitFor(() => expect(memoryDisks()).toBe(before), 5_000);
  });

  it("a Mac without the first tool uses the second", async () => {
    const gone = ["/usr/bin/gone"] as const;
    const where = at();
    const disk = await openMemoryDisk(where, program, [
      { attach: gone, detach: gone },
      HDIUTIL,
    ]);
    expect(devices(where)).toHaveLength(1);
    await disk.close();
    expect(devices(where)).toEqual([]);
  });

  it("a command that never ends is given up after 10 s, and no other tool is tried", async () => {
    // The shell's child holds its output open after the shell is killed.
    const hangs = ["/bin/sh", "-c", "sleep 20 & wait"] as const;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let ended = false;
    const opened = openMemoryDisk(at(), program, [
      { attach: hangs, detach: hangs },
      HDIUTIL,
    ])
      .catch((e) => e.message)
      .finally(() => {
        ended = true;
      });
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    await vi.advanceTimersByTimeAsync(9_000);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await opened).toBe("attach TIMEOUT");
  });
});
