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
   * Starts a command inside the sandbox. `env` is everything the process gets beyond the sandbox's own. Returns at once.
   * `signal` and `kill` should end the process with no grace: claude given a grace calls the model once more.
   * The test kit's local sandbox kills at once (SIGKILL). OpenShell only cancels the exec stream and sends no kill;
   * whether its gateway then ends the remote process is not known.
   */
  spawn(
    command: string[],
    opts: { env: Record<string, string>; signal?: AbortSignal },
  ): SandboxProcess;
  /** Tears the sandbox down. Safe to call twice. */
  stop(): Promise<void>;
};

export type SandboxRuntime = {
  /** Resolves when the sandbox can run a command. Rejects with SandboxError. */
  start(userId: string): Promise<Sandbox>;
};

export class SandboxError extends Error {}
