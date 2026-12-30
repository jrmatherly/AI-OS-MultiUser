import type {
  AssistantAnswer,
  AssistantFailure,
  AssistantState,
  AssistantWish,
} from "../ipc.js";
import {
  type AssistantModel,
  isLimit,
  isModel,
  type Settings,
} from "../settings.js";
import { assistantEnv } from "./model.js";
import { ProgramError } from "./program.js";
import { codeOf, limited, StepError, step } from "./step.js";

/** A start with the assistant that takes longer is given up, and the notes start without it. */
const START_MS = 30_000;
/** Clearing up before a start and at a quit. Its commands have limits of their own, which could add up to more. */
const CLEAR_MS = 15_000;

type Deps = {
  /** An Apple Silicon Mac, and not --check-only. Nothing of the assistant's runs anywhere else. */
  supported: boolean;
  settings(): Settings;
  save(assistant: Settings["assistant"]): void;
  key(): string | undefined;
  /** Whether the notes have been opened, so that a key can be kept. */
  opened(): boolean;
  /** Throws when the secure storage does not take it. */
  storeKey(key: string | undefined): void;
  checkKey(key: string): Promise<"ok" | "refused" | "unreachable">;
  port(): Promise<number>;
  /** For tests: settings of the server's, over the assistant's own. */
  serverEnv?: Record<string, string>;
  program: {
    have(): boolean;
    check(): Promise<string>;
    ensure(
      onProgress: (done: number, total: number) => void,
      signal: AbortSignal,
    ): Promise<string>;
    remove(): Promise<void>;
  };
  /** The disk in memory, mounted at `at`. */
  disk: {
    at: string;
    open(): Promise<void>;
    clear(): Promise<void>;
  };
  log(line: string): void;
  /** `state()` gives something new. */
  changed(): void;
};

/** The server of the notes, as a launch starts it. */
type Server = {
  /** The model key among the secrets it starts with. */
  key: string | undefined;
  /** Resolves once it answers and the person is signed in. */
  start(env: Record<string, string>): Promise<void>;
  /** Resolves once its process is gone. */
  stop(): Promise<void>;
  /** In dollars a month, null for none. */
  setLimit(limit: number | null): Promise<void>;
};

/** `v` as a page sent it. Throws on anything else. */
function wishOf(v: unknown): AssistantWish {
  const w = (v ?? {}) as Record<string, unknown>;
  if (w.enabled === false) return { enabled: false };
  const { enabled, model, key, limit } = w;
  if (
    enabled !== true ||
    !isModel(model) ||
    (key !== undefined && typeof key !== "string") ||
    (limit !== undefined && !isLimit(limit))
  )
    throw new StepError("refused");
  return {
    enabled,
    model,
    ...(key !== undefined && { key: key.trim() }),
    ...(limit !== undefined && { limit }),
  };
}

/** The assistant on this Mac: what the settings page shows of it, what a person changes, and the order of a launch and of a quit. */
export function createAssistant(deps: Deps) {
  /** What the last launch made of it. */
  let launched:
    | { kind: "off" }
    | { kind: "on"; model: AssistantModel; port: number }
    | { kind: "failed"; model: AssistantModel } = { kind: "off" };
  /** Aborted by a quit. */
  let launching: AbortController | undefined;
  /** While the server runs with the assistant and is not known to work: its end is then no news for the person. */
  let trying = false;
  /** What the next launch will make of it, once a person has changed it. */
  let due: "on" | "off" | undefined;
  /** The one change under way. Two downloads at once break each other. */
  let change: { stop: AbortController; done: Promise<unknown> } | undefined;
  let progress: { done: number; total: number } | undefined;
  let failed: AssistantFailure | undefined;
  /** One at a time: a disk still being made would be mounted after it was cleared. */
  let diskWork: Promise<unknown> = Promise.resolve();

  const logged = (what: string) => (e: unknown) =>
    deps.log(`assistant: ${what}: ${codeOf(e)}`);
  const onDisk = <T>(work: () => Promise<T>): Promise<T> => {
    const next = diskWork.then(work);
    diskWork = next.catch(() => {});
    return next;
  };
  const clear = () => limited("disk", CLEAR_MS, onDisk(deps.disk.clear));
  const shown = () => {
    const { mode, assistantPreview } = deps.settings();
    return deps.supported && mode === "standalone" && assistantPreview === true;
  };

  function state(): AssistantState {
    // What a launch makes of it is not known before it ends.
    if (!shown() || launching !== undefined || !deps.opened())
      return { kind: "hidden" };
    if (progress !== undefined)
      return {
        kind: "downloading",
        ...progress,
        ...(launched.kind !== "off" && { on: true }),
      };
    if (due !== undefined) return { kind: "restart", to: due };
    const last = failed !== undefined && { failed };
    if (launched.kind !== "off") return { ...launched, ...last };
    const { assistant } = deps.settings();
    return {
      kind: "off",
      model: assistant?.model ?? "claude-sonnet-5-6",
      hasKey: deps.key() !== undefined,
      hasProgram: deps.program.have(),
      needsLimit: assistant === undefined,
      ...last,
    };
  }

  /** Throws unless a change may begin now, in one of the states `kinds`. */
  function begins(...kinds: AssistantState["kind"][]) {
    if (change !== undefined || !kinds.includes(state().kind))
      throw new StepError("refused");
    failed = undefined;
  }

  /** Runs the one change under way. A page hears of its end. */
  async function changing<T>(
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const stop = new AbortController();
    const running = work(stop.signal);
    const done = running.then(
      () => {},
      () => {},
    );
    change = { stop, done };
    try {
      return await running;
    } finally {
      change = undefined;
      progress = undefined;
      deps.changed();
    }
  }

  async function turnOn(
    { model, key, limit }: Extract<AssistantWish, { enabled: true }>,
    signal: AbortSignal,
    answer: (a: AssistantAnswer) => void,
  ): Promise<void> {
    const used = key ?? deps.key();
    const said = used === undefined ? "refused" : await deps.checkKey(used);
    signal.throwIfAborted();
    if (said !== "ok") return answer(said);
    if (key !== undefined)
      try {
        deps.storeKey(key);
      } catch (e) {
        logged("the key was not stored")(e);
        failed = "not-stored";
        return answer("not-stored");
      }
    try {
      await deps.program.ensure((done, total) => {
        const before = progress;
        progress = { done, total };
        answer("ok");
        // A page shows whole megabytes, and a chunk is far smaller.
        if (
          before === undefined ||
          Math.trunc(before.done / 1e6) !== Math.trunc(done / 1e6)
        )
          deps.changed();
      }, signal);
      signal.throwIfAborted();
      const was = deps.settings().assistant;
      deps.save({
        enabled: true,
        model,
        ...(was === undefined
          ? { newLimit: limit }
          : was.newLimit !== undefined && { newLimit: was.newLimit }),
      });
      due = "on";
    } catch (e) {
      // A stop may look like any failure, so the signal says it.
      if (!signal.aborted) {
        logged("not turned on")(e);
        // Only the settings are written beside the program, and what stops that is a full disk.
        failed = e instanceof ProgramError ? e.at : "space";
      }
    }
    answer("ok");
  }

  async function set(asked: unknown): Promise<AssistantAnswer> {
    const wish = wishOf(asked);
    begins("off", "on", "failed");
    const was = deps.settings().assistant;
    if (!wish.enabled) {
      if (launched.kind !== "off" && was !== undefined) {
        deps.save({ ...was, enabled: false });
        due = "off";
      }
      deps.changed();
      return "ok";
    }
    if (was === undefined && wish.limit === undefined) return "no-limit-given";
    // Answered before a download has ended.
    return new Promise((resolve, reject) => {
      changing((signal) => turnOn(wish, signal, resolve)).catch(() =>
        reject(new StepError("refused")),
      );
    });
  }

  /** What a launch starts the assistant with, or undefined when it counts as off. */
  function wanted(key: string | undefined) {
    const { assistant } = deps.settings();
    return shown() &&
      assistant?.enabled &&
      key !== undefined &&
      deps.program.have()
      ? { ...assistant, key }
      : undefined;
  }

  /** Each step, and nothing after the one during which `signal` was aborted. */
  async function startWith(
    server: Server,
    { model, key, newLimit }: NonNullable<ReturnType<typeof wanted>>,
    signal: AbortSignal,
  ): Promise<typeof launched> {
    const next = async <T>(work: Promise<T>): Promise<T> => {
      const made = await work;
      signal.throwIfAborted();
      return made;
    };
    const program = await next(deps.program.check());
    await next(onDisk(() => deps.disk.open()));
    const port = await next(step("port", deps.port()));
    const dir = deps.disk.at;
    await next(
      server.start({
        ...assistantEnv({ program, dir, model, key, port }),
        ...deps.serverEnv,
      }),
    );
    // Before the window opens: a limit that is not there yet must not leave it on without one.
    if (newLimit !== undefined) {
      await next(step("limit", server.setLimit(newLimit)));
      deps.save({ enabled: true, model });
    }
    return { kind: "on", model, port };
  }

  /** Ends the disk that a killed app left, for a start that may never reach the server. */
  async function clearEarlier(): Promise<void> {
    if (deps.supported)
      await clear().catch(logged("an earlier disk was not cleared"));
  }

  /** Clears what an earlier launch left. Whether the assistant may start. */
  async function clearLeftover(): Promise<boolean> {
    try {
      await clear();
    } catch (e) {
      logged("an earlier disk was not cleared")(e);
      return false;
    }
    // Of an earlier version, or of a download that was cut off. Not under one that runs.
    if (!deps.program.have() && change === undefined)
      await limited("remove", CLEAR_MS, deps.program.remove()).catch(
        logged("an earlier program was not removed"),
      );
    return true;
  }

  /**
   * Starts `server`, with the assistant when it is on, and once more without it when that fails. False when a quit
   * stopped it. Rejects when the server does not start without the assistant either.
   */
  async function launch(server: Server): Promise<boolean> {
    const run = new AbortController();
    launching = run;
    launched = { kind: "off" };
    due = undefined;
    failed = undefined;
    try {
      const cleared = deps.supported && (await clearLeftover());
      const on = wanted(server.key);
      if (on !== undefined && !run.signal.aborted) {
        launched = { kind: "failed", model: on.model };
        if (cleared && (await attempt(server, on, run.signal))) return true;
      }
      if (run.signal.aborted) return false;
      await server.start({});
      return !run.signal.aborted;
    } catch (e) {
      if (run.signal.aborted) return false;
      throw e;
    } finally {
      launching = undefined;
      deps.changed();
    }
  }

  /** Whether it runs with the assistant. If not, its process is gone. */
  async function attempt(
    server: Server,
    on: NonNullable<ReturnType<typeof wanted>>,
    stopped: AbortSignal,
  ): Promise<boolean> {
    const given = new AbortController();
    trying = true;
    try {
      launched = await limited(
        "start",
        START_MS,
        startWith(server, on, AbortSignal.any([stopped, given.signal])),
      );
      return true;
    } catch (e) {
      given.abort();
      if (!stopped.aborted) logged("not started")(e);
      await server.stop();
      // Not waited for: the notes open meanwhile, and the next launch and a quit come after it.
      void clear().catch(logged("the disk was not cleared"));
      return false;
    } finally {
      trying = false;
    }
  }

  /** The server has gone, and the assistant with it. Its disk is cleared at the next start or at the quit. */
  function serverEnded(): void {
    if (launched.kind !== "on") return;
    launched = { kind: "failed", model: launched.model };
    deps.changed();
  }

  /** Ends a launch or a change under way, the server, and then the disk its assistant used: for a quit, an update and a restore. */
  async function stop(stopServer: () => Promise<void>): Promise<void> {
    // A launch may still be clearing an earlier disk, or making one.
    const used = launching !== undefined || launched.kind !== "off";
    launching?.abort();
    change?.stop.abort();
    try {
      await stopServer();
    } finally {
      serverEnded();
      if (used && deps.supported)
        await clear().catch(logged("the disk was not cleared"));
      if (change !== undefined)
        await limited("change", 5_000, change.done).catch(
          logged("a change did not stop"),
        );
    }
  }

  return {
    state,
    set,
    clearEarlier,
    launch,
    stop,
    serverEnded,
    /** Whether the server that runs is one that this may still start again without the assistant. */
    trying: () => trying,

    stopDownload(): void {
      if (progress !== undefined) change?.stop.abort();
    },
    forgetKey(): void {
      begins("off");
      deps.storeKey(undefined);
      deps.changed();
    },
    async removeProgram(): Promise<void> {
      begins("off");
      await changing(() =>
        deps.program.remove().catch((e) => {
          logged("the program was not removed")(e);
          failed = "not-removed";
        }),
      );
    },
    /** For a database that is another one: it has no limit, or not the one the person last chose. */
    forget(): void {
      if (deps.settings().assistant === undefined) return;
      try {
        deps.save(undefined);
      } catch (e) {
        logged("the settings were not saved")(e);
      }
    },
  };
}
