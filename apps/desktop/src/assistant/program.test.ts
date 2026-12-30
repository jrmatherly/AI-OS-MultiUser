import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { closeLeftover, openMemoryDisk } from "./memory-disk.js";
import {
  checkProgram,
  ensureProgram,
  haveProgram,
  type Pin,
  ProgramError,
  removeProgram,
} from "./program.js";

const hash = (name: string, of: Buffer, as: "hex" | "base64") =>
  createHash(name).update(of).digest(as);
const never = new AbortController().signal;
const temp = () => mkdtempSync(join(tmpdir(), "program-"));

/** An archive as npm makes one, with `bytes` as its program and a second file beside it. */
function pack(bytes: Buffer): Buffer {
  const at = temp();
  mkdirSync(join(at, "package"));
  writeFileSync(join(at, "package", "claude"), bytes, { mode: 0o755 });
  writeFileSync(join(at, "package", "README.md"), "read me");
  execFileSync("/usr/bin/tar", [
    "-czf",
    join(at, "a.tgz"),
    "-C",
    at,
    "package",
  ]);
  return readFileSync(join(at, "a.tgz"));
}

// codesign, and the signature of a program of macOS's own, are on a Mac alone.
describe.skipIf(process.platform !== "darwin")("on a Mac", () => {
  let program: Buffer;
  let archive: Buffer;
  let answer: (res: ServerResponse) => void;
  let asked = 0;
  let url: string;
  const server = createServer((_req, res) => {
    asked++;
    answer(res);
  });
  beforeAll(async () => {
    program = readFileSync("/bin/cat");
    archive = pack(program);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/a.tgz`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  let dir: string;
  beforeEach(() => {
    dir = join(temp(), "assistant");
    asked = 0;
    answer = (res) => res.end(archive);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const pinned = (over: Partial<Pin> = {}): Pin => ({
    version: "1.2.3",
    url,
    size: archive.length,
    sha512: hash("sha512", archive, "base64"),
    sha256: hash("sha256", program, "hex"),
    requirement: 'anchor apple and identifier "com.apple.cat"',
    space: 0,
    ...over,
  });
  const ensure = (pin = pinned(), signal = never) =>
    ensureProgram(dir, () => {}, signal, fetch, pin);
  const failure = async (p: Promise<unknown>) => {
    const e = await p.then(
      () => undefined,
      (e) => e,
    );
    expect(e).toBeInstanceOf(ProgramError);
    expect((e as Error).message).not.toContain("/");
    return (e as ProgramError).at;
  };

  it("the program is put in place, for this person alone", async () => {
    const seen: [number, number][] = [];
    const path = await ensureProgram(
      dir,
      (done, total) => seen.push([done, total]),
      never,
      fetch,
      pinned(),
    );
    expect(path).toBe(join(dir, "1.2.3", "claude"));
    expect(readFileSync(path).equals(program)).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o500);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readdirSync(dir)).toEqual(["1.2.3"]);
    expect(seen[0]).toEqual([0, archive.length]);
    expect(seen.at(-1)).toEqual([archive.length, archive.length]);
  });

  it("a folder that other accounts could open is closed to them", async () => {
    mkdirSync(dir);
    chmodSync(dir, 0o755);
    await ensure();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it("a second call fetches nothing", async () => {
    const path = await ensure();
    expect(await ensure()).toBe(path);
    expect(asked).toBe(1);
  });

  it.each<[string, Partial<Pin>]>([
    [
      "archive's hash",
      { sha512: hash("sha512", Buffer.from("other"), "base64") },
    ],
    ["program's hash", { sha256: hash("sha256", Buffer.from("other"), "hex") }],
    ["signer", { requirement: 'anchor apple and identifier "com.apple.ls"' }],
  ])("a download with another %s leaves nothing", async (_what, over) => {
    expect(await failure(ensure(pinned(over)))).toBe("check");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a body longer than its pin is cut off", async () => {
    const closed = new Promise<void>((done) => {
      answer = (res) => {
        res.on("close", done);
        const more = () => {
          while (!res.destroyed && res.write(randomBytes(65_536)));
        };
        res.on("drain", more);
        more();
      };
    });
    expect(await failure(ensure())).toBe("check");
    await closed;
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a refusal, a short body and a server that is not there are failed downloads", async () => {
    answer = (res) => res.writeHead(404).end(archive);
    expect(await failure(ensure())).toBe("download");
    answer = (res) => res.end(archive.subarray(0, 100));
    expect(await failure(ensure())).toBe("download");
    answer = (res) => res.destroy();
    expect(await failure(ensure())).toBe("download");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a failure says its code, Electron's own among them", async () => {
    const said = (fetch: () => Promise<Response>) =>
      ensureProgram(dir, () => {}, never, fetch, pinned()).catch(
        (e) => e.message,
      );
    const offline = new Error("net::ERR_INTERNET_DISCONNECTED");
    expect(await said(() => Promise.reject(offline))).toBe(
      "download ERR_INTERNET_DISCONNECTED",
    );
    const refused = new TypeError("fetch failed", {
      cause: Object.assign(new Error("at /a/path"), { code: "ECONNREFUSED" }),
    });
    expect(await said(() => Promise.reject(refused))).toBe(
      "download ECONNREFUSED",
    );
  });

  it("a download stopped halfway leaves nothing, and the next one works", async () => {
    answer = (res) => void res.write(archive.subarray(0, 100));
    const stop = new AbortController();
    const stopped = ensureProgram(
      dir,
      () => stop.abort(),
      stop.signal,
      fetch,
      pinned(),
    );
    expect(await failure(stopped)).toBe("download");
    expect(readdirSync(dir)).toEqual([]);
    answer = (res) => res.end(archive);
    expect(existsSync(await ensure())).toBe(true);
  });

  it("a stop after the last byte still puts nothing in place", async () => {
    const stop = new AbortController();
    const stopped = ensureProgram(
      dir,
      () => stop.abort(),
      stop.signal,
      // All of it is there already, so the stop ends no request.
      async () => new Response(new Uint8Array(archive)),
      pinned(),
    );
    expect(await failure(stopped)).toBe("download");
    expect(haveProgram(dir, pinned())).toBe(false);
  });

  it("a server that falls silent is a failed download after 30 s", async () => {
    answer = (res) => void res.write(archive.subarray(0, 100));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let ended = false;
    let got = () => {};
    const first = new Promise<void>((done) => {
      got = done;
    });
    const failed = failure(
      ensureProgram(dir, () => got(), never, fetch, pinned()),
    ).finally(() => {
      ended = true;
    });
    await first;
    await vi.advanceTimersByTimeAsync(29_000);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await failed).toBe("download");
  });

  it("what a killed app left half done is cleared", async () => {
    mkdirSync(join(dir, "incoming", "package"), { recursive: true });
    writeFileSync(join(dir, "incoming", "claude.tgz"), "half");
    expect(haveProgram(dir, pinned())).toBe(false);
    await ensure();
    expect(readdirSync(dir)).toEqual(["1.2.3"]);
  });

  it("a program changed on disk is found, and fetched again", async () => {
    const path = await ensure();
    expect(await checkProgram(dir, pinned())).toBe(path);
    chmodSync(path, 0o700);
    copyFileSync("/bin/ls", path);
    expect(await failure(checkProgram(dir, pinned()))).toBe("check");
    expect(await ensure()).toBe(path);
    expect(asked).toBe(2);
    expect(readFileSync(path).equals(program)).toBe(true);
  });

  it("a program with the right hash and another signer does not pass", async () => {
    await ensure();
    const other = pinned({ requirement: "anchor apple and identifier other" });
    expect(await failure(checkProgram(dir, other))).toBe("check");
  });

  it("a changed pin fetches its own program and removes the old one", async () => {
    await ensure();
    const next = pinned({ version: "1.2.4" });
    expect(haveProgram(dir, pinned())).toBe(true);
    expect(haveProgram(dir, next)).toBe(false);
    await ensure(next);
    expect(readdirSync(dir)).toEqual(["1.2.4"]);
    expect(haveProgram(dir, next)).toBe(true);
  });

  it("removing takes every version and a half download, and leaves the disk's folder", async () => {
    await removeProgram(dir);
    await ensure();
    for (const name of ["1.0.0", "incoming", "memory"])
      mkdirSync(join(dir, name));
    await removeProgram(dir);
    expect(readdirSync(dir)).toEqual(["memory"]);
  });

  it("a full disk is told apart, before, during and after the download", async () => {
    const at = join(temp(), "assistant", "memory");
    await openMemoryDisk(at);
    try {
      // The disk has 512 MB.
      dir = join(at, "assistant");
      expect(await failure(ensure(pinned({ space: 1e9 })))).toBe("space");
      expect(asked).toBe(0);

      const wide = pack(Buffer.alloc(600e6));
      answer = (res) => res.end(wide);
      const unpacked = pinned({
        size: wide.length,
        sha512: hash("sha512", wide, "base64"),
      });
      expect(await failure(ensure(unpacked))).toBe("space");

      const long = randomBytes(1e6);
      answer = (res) => {
        const more = () => {
          while (!res.destroyed && res.write(long));
        };
        res.on("drain", more);
        more();
      };
      expect(await failure(ensure(pinned({ size: 900e6 })))).toBe("space");
      expect(readdirSync(dir)).toEqual([]);

      const fill = openSync(join(at, "fill"), "w");
      for (const part of [long, Buffer.alloc(4096)])
        try {
          for (;;) writeSync(fill, part);
        } catch (e) {
          expect((e as NodeJS.ErrnoException).code).toBe("ENOSPC");
        }
      closeSync(fill);
      dir = join(at, "x".repeat(200), "assistant");
      answer = (res) => res.end(archive);
      const full = await ensure().catch((e) => e);
      expect(full.message).toBe("space folder ENOSPC");
    } finally {
      await closeLeftover(at, join(dirname(at), "claude"));
    }
  }, 60_000);
});
