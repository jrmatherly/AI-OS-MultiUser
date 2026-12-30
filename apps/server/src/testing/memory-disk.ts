import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = (file: string, ...args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(file, args, { timeout: 30_000 }, (e, out) =>
      e ? reject(e) : resolve(out),
    ),
  );

/** A disk in memory of 128 MB, mounted at `at`. macOS only. The caller ends it with `eject`, whatever the test did. */
export async function memoryDisk(): Promise<{
  at: string;
  /** Detaches it, open files or not, and leaves the folder. Safe to call twice. */
  eject(): Promise<void>;
  /** Mounts a new and empty one in its place. */
  mount(): Promise<void>;
}> {
  const at = join(realpathSync(mkdtempSync(join(tmpdir(), "disk-"))), "memory");
  let device: string | undefined;
  const eject = async () => {
    if (device === undefined) return;
    await run("/usr/bin/hdiutil", "detach", "-force", device);
    device = undefined;
  };
  const mount = async () => {
    mkdirSync(at, { recursive: true });
    const out = await run(
      "/usr/bin/hdiutil",
      "attach",
      "-nomount",
      "ram://262144",
    );
    device = out.trim();
    if (!/^\/dev\/disk\d+$/.test(device))
      throw new Error("hdiutil named no disk");
    try {
      const raw = device.replace("/dev/", "/dev/r");
      chmodSync(device, 0o600);
      chmodSync(raw, 0o600);
      await run("/sbin/newfs_hfs", "-v", "aios-test", raw);
      await run(
        "/usr/sbin/diskutil",
        "mount",
        "nobrowse",
        "-mountPoint",
        at,
        device,
      );
    } catch (e) {
      await eject();
      throw e;
    }
  };
  await mount();
  return { at, eject, mount };
}
