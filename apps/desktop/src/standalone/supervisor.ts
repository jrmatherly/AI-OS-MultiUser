import type { FromServer, ToServer } from "./server-process.js";

/** The part of Electron's UtilityProcess the supervisor uses. */
export type UtilityLike = {
  postMessage(message: ToServer): void;
  on(event: "message", fn: (message: FromServer) => void): unknown;
  once(event: "exit", fn: (code: number) => void): unknown;
  kill(): boolean;
};

type StartOptions = Extract<ToServer, { type: "start" }>["options"];
export type ConnectorState = Omit<
  Extract<FromServer, { type: "connector-state" }>,
  "type"
>;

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
  // The server answers connector requests one by one, in the order sent.
  const connectorWaits: ((state: ConnectorState) => void)[] = [];
  let dumping:
    | { resolve(archive: Uint8Array): void; reject(e: Error): void }
    | undefined;
  const failure = (name: string, what: string) => {
    const e = new Error(`${what}: ${name}`);
    e.name = name;
    return e;
  };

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
            dumping?.reject(new Error(`the server exited (${code})`));
            dumping = undefined;
            for (const answer of connectorWaits.splice(0))
              answer({ open: false });
            if (!started) reject(new Error(`the server exited (${code})`));
            else for (const fn of exitFns) fn(expected);
          }),
        );
        c.on("message", (message) => {
          if (message.type === "log") deps.log(message.line);
          else if (message.type === "ready") {
            started = true;
            resolve({ firstRun: message.firstRun });
          } else if (message.type === "connector-state") {
            const { type: _, ...state } = message;
            connectorWaits.shift()?.(state);
          } else if (message.type === "dumped") {
            dumping?.resolve(message.archive);
            dumping = undefined;
          } else if (message.type === "failed" && started) {
            dumping?.reject(failure(message.name, "the dump failed"));
            dumping = undefined;
          } else if (message.type === "failed") {
            reject(failure(message.name, "the server did not start"));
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

    /** The running server's database as a gzipped tar. */
    dump(): Promise<Uint8Array> {
      const c = child;
      if (c === undefined || dumping !== undefined)
        return Promise.reject(new Error("no server to dump, or a dump runs"));
      return new Promise((resolve, reject) => {
        dumping = { resolve, reject };
        c.postMessage({ type: "dump" });
      });
    },

    /** Opens the connector port with `open`, or closes it with null. */
    connector(
      open: { port: number; token: string } | null,
    ): Promise<ConnectorState> {
      const c = child;
      if (c === undefined) return Promise.resolve({ open: false });
      return new Promise((resolve) => {
        connectorWaits.push(resolve);
        c.postMessage(
          open === null
            ? { type: "connector-off" }
            : { type: "connector", ...open },
        );
      });
    },

    /** Unpacks `archive` into `dir` in a process of its own, before any start. */
    async restore(dir: string, archive: Uint8Array): Promise<void> {
      if (child !== undefined) throw new Error("the server is running");
      const c = deps.fork();
      let gone = false;
      const exited = new Promise<number>((done) =>
        c.once("exit", (code) => {
          gone = true;
          done(code);
        }),
      );
      const result = new Promise<void>((resolve, reject) => {
        c.on("message", (message) => {
          if (message.type === "log") deps.log(message.line);
          else if (message.type === "restored") resolve();
          else if (message.type === "failed")
            reject(failure(message.name, "the restore failed"));
        });
        exited.then((code) =>
          reject(new Error(`the restore exited (${code})`)),
        );
      });
      c.postMessage({ type: "restore", dir, archive });
      try {
        await result;
      } finally {
        if (!gone) c.postMessage({ type: "stop" });
        const timer = setTimeout(() => c.kill(), STOP_GRACE_MS);
        deps.log(`restore process exited ${await exited}`);
        clearTimeout(timer);
      }
    },

    onExit(fn: (expected: boolean) => void): void {
      exitFns.push(fn);
    },
  };
}

export type Supervisor = ReturnType<typeof createSupervisor>;
