import type { Readable, Writable } from "node:stream";

export type SandboxProcess = {
  stdin: Writable;
  stdout: Readable;
  /** Resolves with the exit code. Never rejects. */
  exit: Promise<number>;
  kill(): void;
};

export type Sandbox = {
  /**
   * Resolves when the sandbox can run a command again, or at once when `signal` aborts.
   * Rejects with SandboxError when it is gone, or not back within 90 seconds.
   */
  ready(signal: AbortSignal): Promise<void>;
  /**
   * Starts a command inside the sandbox. `env` is everything the process gets beyond the sandbox's own. Returns at once.
   * `signal` and `kill` should end the process with no grace: claude given a grace calls the model once more.
   * The Mac's and the test kit's local sandbox kill at once (SIGKILL). OpenShell only cancels the exec stream and sends no kill:
   * the remote process was gone within 10 seconds (`a stopped turn's process is gone` in openshell.sandbox.ts).
   */
  spawn(
    command: string[],
    opts: { env: Record<string, string>; signal?: AbortSignal },
  ): SandboxProcess;
  /**
   * Writes `files` (a relative path to its text) into a folder of the sandbox named `name`, replacing the folder,
   * and resolves with the folder's absolute path as a process in the sandbox sees it. Rejects with SandboxError.
   */
  place(name: string, files: Record<string, string>): Promise<string>;
  /**
   * The sandbox's own log about network requests, from its start until `signal` aborts or the sandbox goes.
   * It goes on after the gateway was away. `lost` means lines are missing, or may be. A runtime with no such log
   * yields nothing and ends. It may throw; only the error's class is logged.
   */
  log(signal: AbortSignal): AsyncIterable<{ line: string } | { lost: true }>;
  /** Tears the sandbox down. Safe to call twice. May try for 90 seconds, then rejects with SandboxError. */
  stop(): Promise<void>;
};

export type SandboxRuntime = {
  /**
   * Resolves when the sandbox can run a command. Rejects with SandboxError. When `signal` aborts first, a start that
   * waits removes what it made and then rejects. An abort after it resolved changes nothing.
   * `id` is the person's for their chat and `schedule:<run id>` for a scheduled run. A start may replace the
   * sandbox of the same id.
   */
  start(id: string, signal?: AbortSignal): Promise<Sandbox>;
};

export class SandboxError extends Error {}

/** Whether `place` may write these: a plain folder name, and no path that leaves the folder. */
export const placeable = (name: string, files: Record<string, string>) =>
  /^[a-z0-9]+$/.test(name) &&
  Object.keys(files).every(
    (f) => !f.startsWith("/") && !f.split("/").includes(".."),
  );
