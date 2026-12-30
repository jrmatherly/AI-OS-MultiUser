import { type ChildProcessByStdio, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { PassThrough, type Readable, type Writable } from "node:stream";
import type { MacSandbox } from "@aios/core";
import { closeWithin } from "../http/close.js";
import { kind } from "./meter.js";
import {
  placeable,
  type Sandbox,
  SandboxError,
  type SandboxProcess,
  type SandboxRuntime,
} from "./sandbox.js";

/** The profile does not hold on this Mac, so the assistant must not start. The name alone reaches the app's log. */
export class AssistantCheckError extends Error {
  override name = "AssistantCheckError";
}

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/**
 * How it was found is in docs/superpowers/research/phase-5/mac-sandbox.md. BIN and ROOT are real paths, since macOS
 * matches no other. The denials of `kern.proc` and `process-info*` close the environment of the person's other
 * programs together, and neither does alone. "localhost" is every address of this Mac (run). claude is told 127.0.0.1.
 * The server follows the path of ROOT and writes the skills under it, so the program may put no link in either place.
 */
const PROFILE = `(version 1)
(deny default)
(allow process-exec (literal (param "BIN")))
(allow signal (target same-sandbox))
(allow sysctl-read)
(deny sysctl-read (sysctl-name-prefix "kern.proc"))
(deny process-info*)
(allow process-info* (target self))
(allow file-read-metadata)
(allow file-read* (literal "/") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/zero") (subpath "/usr/lib") (subpath "/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes") (subpath "/private/var/db/dyld") (subpath "/usr/share") (subpath "/private/etc/ssl") (subpath "/private/var/db/timezone") (literal (param "BIN")) (subpath (param "ROOT")))
(allow file-write* (subpath (param "ROOT")) (literal "/dev/null"))
(deny file-write* (literal (param "ROOT")) (subpath (string-append (param "ROOT") "/skills")))
(allow network-outbound (remote tcp (string-append "localhost:" (param "PORT"))))`;

/** The arguments of sandbox-exec that run `bin` with the folder `root` and the local port `port`. */
const under = (bin: string, root: string, port: string, args: string[]) => [
  "-p",
  PROFILE,
  "-D",
  `BIN=${bin}`,
  "-D",
  `ROOT=${root}`,
  "-D",
  `PORT=${port}`,
  bin,
  ...args,
];

/** An error's code or class, which is all the log may hold of it. */
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? kind(e);

/** Runs `claude` under macOS's own sandbox. Each sandbox has a folder of its own under `dir`, where the disk in memory is mounted. */
export function macRuntime({
  program,
  dir,
  meterKey,
  log,
}: Omit<MacSandbox, "kind"> & {
  meterKey: string;
  log: (line: string) => void;
}): SandboxRuntime & {
  /** Rejects with AssistantCheckError unless a program under the profile reads its own file and reaches its port, and is refused another file and another port. */
  check(): Promise<void>;
} {
  /** Throws when `path` is on the disk that holds the mount point: the disk in memory was ejected. */
  const onMemoryDisk = async (path: string) => {
    const beneath = await stat(dirname(await realpath(dir)));
    const here = await stat(path);
    if (here.dev === beneath.dev) throw new Failed("NOT_MOUNTED");
  };
  /** A new folder of mode 0700, by its real path. */
  const folder = async () => {
    await onMemoryDisk(dir);
    return mkdtemp(join(await realpath(dir), "s-"));
  };

  return {
    async start(_id, signal) {
      let root: string | undefined;
      try {
        signal?.throwIfAborted();
        root = await folder();
        await mkdir(join(root, "home"));
        await mkdir(join(root, "work"));
        signal?.throwIfAborted();
        const real = await realpath(program).catch((e) => {
          throw new Failed(`PROGRAM ${codeOf(e)}`);
        });
        return macSandbox(real, root, {
          meterKey,
          log,
          mounted: onMemoryDisk,
        });
      } catch (e) {
        if (root !== undefined)
          await rm(root, { recursive: true, force: true }).catch(() => {});
        if (!signal?.aborted)
          log(`assistant: sandbox start failed: ${reason(e)}`);
        throw new SandboxError("The sandbox did not start");
      }
    },

    async check() {
      let made: string | undefined;
      const listeners = [0, 1].map(() =>
        createServer((_req, res) => res.end(OK)),
      );
      try {
        if (process.platform !== "darwin") throw new Failed("platform");
        made = await folder();
        const root = join(made, "root");
        const inside = join(root, "file");
        const outside = join(made, "file");
        await mkdir(root);
        await Promise.all([writeFile(inside, OK), writeFile(outside, OK)]);
        const [own, other] = await Promise.all(
          listeners.map(async (l) => {
            await once(l.listen(0, "127.0.0.1"), "listening");
            return (l.address() as AddressInfo).port;
          }),
        );
        const run = (bin: string, ...args: string[]) =>
          limited(under(bin, root, String(own), args), root);
        const curl = (port: number | undefined) =>
          run(
            "/usr/bin/curl",
            "-q",
            "-s",
            "-m",
            "2",
            `http://127.0.0.1:${port}/`,
          );
        const cat = (path: string) => run("/bin/cat", path);
        const [read, refusedRead, reached, refusedPort] = await Promise.all([
          cat(inside),
          cat(outside),
          curl(own),
          curl(other),
        ]);
        const holds = (step: string, r: Ran, code: number, out: string) => {
          if (r.code !== code)
            throw new Failed(`${step} ${r.code ?? "TIMEOUT"}`);
          if (r.out !== out) throw new Failed(`${step} OUTPUT`);
        };
        holds("own file", read, 0, OK);
        holds("own port", reached, 0, OK);
        // The exact codes of a refusal: a command that never ran, or ran out of time, shows nothing.
        holds("another file", refusedRead, 1, "");
        holds("another port", refusedPort, 7, "");
      } catch (e) {
        log(`assistant: sandbox check failed: ${reason(e)}`);
        throw new AssistantCheckError("The sandbox does not hold");
      } finally {
        for (const l of listeners) void closeWithin(l, 0).catch(() => {});
        if (made !== undefined)
          await rm(made, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}

/** A step of ours that failed. Its message is a fixed word and a code, for the log. */
class Failed extends Error {}

const reason = (e: unknown) => (e instanceof Failed ? e.message : codeOf(e));

const OK = "aios";

/** `code` is a word when it did not start, and null when it was killed. */
type Ran = { code: number | string | null; out: string };

const limited = (args: string[], cwd: string) =>
  new Promise<Ran>((resolve) =>
    execFile(
      SANDBOX_EXEC,
      args,
      { cwd, env: {}, timeout: 5_000, killSignal: "SIGKILL" },
      (e, out) => resolve({ code: e ? (e.code ?? null) : 0, out }),
    ),
  );

type Claude = ChildProcessByStdio<Writable, Readable, null>;

/**
 * Ends `child` when this process is gone, however it went. claude would run on for minutes, sending the conversation and
 * the meter's key to whoever holds the port next (run). The guard waits on a pipe that only this process holds open.
 */
function guard(child: Claude, log: (line: string) => void) {
  const failed = (e: unknown) => {
    log(`assistant: claude not guarded: ${codeOf(e)}`);
    child.kill("SIGKILL");
  };
  try {
    const sh = spawn(
      "/bin/sh",
      ["-c", 'read _; kill -9 "$1"', "sh", String(child.pid)],
      { env: {}, stdio: ["pipe", "ignore", "ignore"] },
    );
    sh.on("error", failed);
    // Not started, and then it may have no pipes.
    if (sh.pid === undefined) return;
    sh.stdin.on("error", () => {});
    // At its exit and not its close, so that the guard never outlives the pid it names.
    child.once("exit", () => sh.kill("SIGKILL"));
  } catch (e) {
    failed(e);
  }
}

/** What `spawn` gives when nothing was started. */
function ended(): SandboxProcess {
  const stdout = new PassThrough();
  stdout.end();
  return {
    stdin: new PassThrough().resume(),
    stdout,
    exit: Promise.resolve(1),
    kill() {},
  };
}

function macSandbox(
  program: string,
  root: string,
  {
    meterKey,
    log,
    mounted,
  }: {
    meterKey: string;
    log: (line: string) => void;
    mounted: (path: string) => Promise<void>;
  },
): Sandbox {
  const running = new Map<Claude, Promise<number>>();
  let stopped: Promise<void> | undefined;
  return {
    async ready(signal) {
      if (signal.aborted) return;
      try {
        // Its own folder and not the mount point: a disk mounted afresh does not hold it.
        await mounted(root);
      } catch (e) {
        log(`assistant: sandbox not ready: ${reason(e)}`);
        throw new SandboxError("The sandbox is not ready");
      }
    },

    spawn(command, { env, signal }) {
      const base = env.ANTHROPIC_BASE_URL ?? "";
      const port = URL.canParse(base) ? new URL(base).port : "";
      if (stopped !== undefined || port === "") {
        log(`assistant: claude not started: ${stopped ? "STOPPED" : "PORT"}`);
        return ended();
      }
      let child: Claude;
      try {
        child = spawn(
          SANDBOX_EXEC,
          under(program, root, port, command.slice(1)),
          {
            cwd: join(root, "work"),
            // Nothing of this process's own. Without CLAUDE_CODE_TMPDIR claude wants /tmp/claude-<uid>, which the profile refuses.
            env: {
              ...env,
              HOME: join(root, "home"),
              TMPDIR: root,
              CLAUDE_CODE_TMPDIR: root,
              PATH: "/usr/bin:/bin",
              ANTHROPIC_API_KEY: meterKey,
            },
            stdio: ["pipe", "pipe", "ignore"],
            signal,
            // claude's SIGTERM handler lets its loop call the model once more.
            killSignal: "SIGKILL",
          },
        );
      } catch (e) {
        log(`assistant: claude not started: ${codeOf(e)}`);
        return ended();
      }
      child.on("error", (e) => {
        if (e.name !== "AbortError")
          log(`assistant: claude not started: ${codeOf(e)}`);
      });
      // Not started, and then it may have no pipes.
      if (child.pid === undefined) return ended();
      // A write to a claude that has just ended fails, and with no listener that would end the server.
      child.stdin.on("error", () => {});
      child.stdout.on("error", () => {});
      const exit = new Promise<number>((resolve) =>
        child.on("close", (code, by) => {
          running.delete(child);
          // Not our own kill.
          if (!child.killed && (by ?? code) !== 0)
            log(`assistant: claude ended: ${by ?? code}`);
          resolve(code ?? 1);
        }),
      );
      running.set(child, exit);
      guard(child, log);
      return {
        stdin: child.stdin,
        stdout: child.stdout,
        exit,
        kill: () => child.kill("SIGKILL"),
      };
    },

    async place(name, files) {
      try {
        if (!placeable(name, files)) throw new Failed("NAME");
        const skills = join(root, "skills");
        const to = join(skills, name);
        await rm(skills, { recursive: true, force: true });
        // Not recursive: without the sandbox's folder, on a disk ejected before this, it fails and makes nothing.
        await mkdir(skills);
        await mkdir(to);
        for (const [file, text] of Object.entries(files)) {
          await mkdir(dirname(join(to, file)), { recursive: true });
          await writeFile(join(to, file), text);
        }
        return to;
      } catch (e) {
        log(`assistant: skills not written: ${reason(e)}`);
        throw new SandboxError("The skills could not be placed");
      }
    },

    async *log() {},

    stop() {
      stopped ??= (async () => {
        for (const child of running.keys()) child.kill("SIGKILL");
        await Promise.all(running.values());
        await rm(root, { recursive: true, force: true }).catch((e) => {
          log(`assistant: sandbox stop failed: ${codeOf(e)}`);
          throw new SandboxError("The sandbox did not stop");
        });
      })();
      return stopped;
    },
  };
}
