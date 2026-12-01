import type { FromServer, ToServer } from "./server-process.js";

/** The part of Electron's UtilityProcess the supervisor uses. */
export type UtilityLike = {
  postMessage(message: ToServer): void;
  on(event: "message", fn: (message: FromServer) => void): unknown;
  once(event: "exit", fn: (code: number) => void): unknown;
  kill(): boolean;
};

type StartOptions = Extract<ToServer, { type: "start" }>["options"];

const STOP_GRACE_MS = 5_000;

/**
 * Runs the server in one utility process at a time. It never restarts one
 * that stopped on its own: `onExit(false)` reports it and a person decides.
 */
export function createSupervisor(deps: {
  fork(): UtilityLike;
  log(line: string): void;
}) {
  let child: UtilityLike | undefined;
  let exited: Promise<void> = Promise.resolve();
  let expected = false;
  const exitFns: ((expected: boolean) => void)[] = [];

  return {
    start(options: StartOptions): Promise<{ firstRun: boolean }> {
      if (child !== undefined) throw new Error("the server is running");
      const c = deps.fork();
      child = c;
      expected = false;
      let started = false;
      return new Promise((resolve, reject) => {
        exited = new Promise((done) =>
          c.once("exit", (code) => {
            child = undefined;
            deps.log(`server exited ${code}`);
            done();
            if (!started) reject(new Error(`the server exited (${code})`));
            else for (const fn of exitFns) fn(expected);
          }),
        );
        c.on("message", (message) => {
          if (message.type === "log") deps.log(message.line);
          else if (message.type === "ready") {
            started = true;
            resolve({ firstRun: message.firstRun });
          } else {
            const e = new Error(`the server did not start: ${message.name}`);
            e.name = message.name;
            reject(e);
            c.kill();
          }
        });
        c.postMessage({ type: "start", options });
      });
    },

    /** Asks the server to close the database, and kills it after 5 s. */
    async stop(): Promise<void> {
      const c = child;
      if (c === undefined) return exited;
      expected = true;
      c.postMessage({ type: "stop" });
      const timer = setTimeout(() => c.kill(), STOP_GRACE_MS);
      await exited;
      clearTimeout(timer);
    },

    onExit(fn: (expected: boolean) => void): void {
      exitFns.push(fn);
    },
  };
}

export type Supervisor = ReturnType<typeof createSupervisor>;
