import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  type AssistantConfig,
  type BackgroundLimit,
  backgroundStanding,
  type Claimed,
  claimDue,
  claimNow,
  finishRun,
  getSchedule,
  interruptRuns,
  type Outcome,
  type Reason,
  scheduleSettings,
  startRun,
  sweepSchedules,
  type Tx,
  withSystem,
  withUser,
} from "@aios/core";
import { standingOf } from "../connector/standing.js";
import type { ServerDeps } from "../deps.js";
import { folderStateOf } from "../http/routes/folder.js";
import { kind, type Meter } from "./meter.js";
import { LOG_DRAIN_MS } from "./network.js";
import { recordNetwork } from "./network-record.js";
import type { Sandbox, SandboxRuntime } from "./sandbox.js";
import { type Ending, runTurn } from "./turn.js";

/** Every slot is taken, or the server is stopping. */
export class BackgroundFullError extends Error {}
/** No run may start: an administrator stopped them, or has set no monthly limit yet. */
export class BackgroundOffError extends Error {
  constructor(readonly state: "stopped" | "no-limit") {
    super(`Scheduled runs are off: ${state}`);
  }
}

export type Background = {
  /** Claims what is due into the free slots, and ends the runs of people whose access is gone. Called every 30 seconds, and by tests. Never rejects. */
  tick(): Promise<void>;
  /** Resolves with the run's id. Throws NotFoundError, ScheduleBusyError, BackgroundFullError, or BackgroundOffError with why. */
  runNow(userId: string, scheduleId: string): Promise<string>;
  /** A changed role or team: ends the run. */
  accessChanged(userId: string): void;
  /** The person's keys were dropped: ends the run when `standingOf` is null or cannot be read. Never rejects. */
  keysDropped(userId: string): Promise<void>;
  /** The administrator's switch. */
  stopRunning(): void;
  /** Its schedule was deleted: ends the run, which stores and sends nothing. Call it after the commit. */
  scheduleDeleted(scheduleId: string): void;
  /** Ends every run as interrupted and waits for the sandboxes to stop. */
  stopAll(): Promise<void>;
};

type Stop = "access" | "stopped" | "restart";
type End = Parameters<typeof finishRun>[4];

type Run = Claimed & {
  abort: AbortController;
  /** Why it was aborted: the first cause stays. */
  why?: Stop;
  /** The teams it reads as. */
  teamIds: string[];
  /** Set once its sandbox is up. */
  up?: { sandbox: Sandbox; net: ReturnType<typeof recordNetwork> };
  turns: number;
  tools: number;
  /** Settles when its slot is free. Never rejects. */
  done: Promise<void>;
};

const TICK_MS = 30_000;
const SWEEP_MS = 3_600_000;
const MAX_ANSWER_BYTES = 262_144;
/** This start of the server. A run with another one has nobody running it. */
const BOOT = randomUUID();

const failed = (reason: Reason): End => ({ outcome: "failed", reason });
const interrupted = (reason: Stop): End => ({ outcome: "interrupted", reason });
const AT_LIMIT: Record<BackgroundLimit, End> = {
  month: { outcome: "skipped", reason: "month" },
  background: { outcome: "skipped", reason: "background" },
  run: failed("run"),
  stopped: interrupted("stopped"),
};

/** By outcome, and for a failure that paused the schedule. The other outcomes send none. */
const MAILS: Partial<
  Record<Outcome | "paused", { subject: string; text(url: string): string }>
> = {
  done: {
    subject: "A scheduled run has finished",
    text: (url) =>
      `One of your scheduled runs on AIOS has finished. Read it at ${url}.`,
  },
  failed: {
    subject: "A scheduled run failed",
    text: (url) =>
      `One of your scheduled runs on AIOS failed. See why at ${url}.`,
  },
  paused: {
    subject: "A schedule was paused",
    text: (url) =>
      `One of your schedules on AIOS was paused. See why at ${url}.`,
  },
};

/** The line before the person's prompt, which the model alone reads. `folder`: the run may read their Automation folder. */
function preamble(now: number, zone: string, folder: boolean): string {
  const at = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { timeZone: zone, ...o }).format(now);
  const day = `${at({ weekday: "long" })}, ${at({ dateStyle: "long" })}`;
  const time = at({ timeStyle: "short", hourCycle: "h23" });
  const line = `It is ${day}, ${time} in ${zone}. This is a scheduled run. Nobody can answer a question. You can read notes and cannot change them. Give the finished answer in your last message.`;
  return folder
    ? `${line} You can also read the notes this person put in their Automation folder, with the personal note tools.`
    : line;
}

/** Runs what is scheduled, each run in a sandbox of its own beside the person's chat. */
export function createBackground(
  deps: ServerDeps,
  cfg: AssistantConfig,
  runtime: SandboxRuntime,
  meter: Meter,
): Background {
  const slots = cfg.backgroundRuns ?? 0;
  const pepper = deps.config.personalKeyPepper;
  /**
   * Each holds a slot, from its claim until its sandbox has stopped. By run and
   * not by person: a person's next run may begin while their last one stops.
   */
  const runs = new Map<string, Run>();
  // Keys can drop inside Better Auth's open transaction, where a read would see
  // what is not committed or outlive it. So every run and read is outside of it.
  const clean = AsyncLocalStorage.snapshot();
  let closed = false;

  const stop = (run: Run, why: Stop) => {
    run.why ??= why;
    run.abort.abort();
  };
  const stopEach = (why: Stop, userId?: string) => {
    for (const run of runs.values())
      if (userId === undefined || run.userId === userId) stop(run, why);
  };

  /** Null when the person has none, and undefined, with a log line, when it cannot be read. */
  const standingNow = (userId: string) =>
    clean(standingOf, deps, userId).catch((e: unknown) => {
      deps.log(`assistant: a standing was not read: ${kind(e)}`);
      return undefined;
    });

  /** Runs the turn and resolves with how it ended. Rejects when anything before the turn fails. */
  const answer = async (run: Run): Promise<End> => {
    const { runId, scheduleId, userId } = run;
    const { signal } = run.abort;
    const standing = await standingOf(deps, userId);
    if (standing === null) return interrupted("access");
    run.teamIds = standing.teamIds;
    const reached = await withUser(deps.db, userId, (trx) =>
      backgroundStanding(trx, userId, runId, deps.now()),
    );
    if (reached !== null) return AT_LIMIT[reached];
    const { prompt, zone, folder } = await withUser(
      deps.db,
      userId,
      async (trx) => {
        await startRun(trx, userId, runId, standing.teamIds, deps.now());
        const { state, empty } = await folderStateOf(deps, trx, userId);
        const schedule = await getSchedule(trx, pepper, userId, scheduleId);
        return { ...schedule, folder: state === "on" && !empty };
      },
    );
    const asked = `${preamble(deps.now(), zone, folder)}\n\n${prompt}`;

    // For an aborted run, here and below: `carryOut` puts the real cause in its place.
    if (signal.aborted) return interrupted("stopped");
    // Its own id: with the person's, OpenShell would delete their chat's sandbox for this one.
    const sessionId = `schedule:${runId}`;
    const starting = runtime.start(sessionId, signal);
    const net = recordNetwork(deps, userId, starting);
    const sandbox = await starting;
    run.up = { sandbox, net };
    await sandbox.ready(signal);
    if (signal.aborted) return interrupted("stopped");

    let readFolder = false;
    let texts: string[] = [];
    let limit: BackgroundLimit = "stopped";
    let end: Ending | undefined;
    for await (const e of runTurn(
      deps,
      cfg,
      sandbox,
      { userId, sessionId, ...standing },
      {
        prompt: asked,
        signal,
        readOnly: true,
        personal: folder,
        onPersonal() {
          readFolder = true;
        },
        meter,
        background: {
          runId,
          onLimit(which) {
            limit = which;
          },
          onAnswer(after) {
            texts = after;
          },
        },
      },
    )) {
      if (e.type === "tool") run.tools += 1;
      else if (e.type === "done" || e.type === "error") end = e;
    }
    if (end?.type !== "done") {
      const code = end?.code ?? "MODEL";
      if (code === "LIMIT") return AT_LIMIT[limit];
      return code === "STOPPED" ? interrupted("stopped") : failed(code);
    }
    run.turns = end.turns;
    const text = texts.join("\n\n");
    if (text.trim() === "") return failed("EMPTY");
    if (Buffer.byteLength(text) > MAX_ANSWER_BYTES) return failed("TOO_LONG");
    return { outcome: "done", answer: text, readFolder };
  };

  /** Writes the audit row and sends the mail. Never rejects. */
  const tell = async (
    run: Run,
    end: End,
    { paused, mail }: { paused: boolean; mail: boolean },
  ) => {
    await deps
      .audit({
        type: "schedule.run",
        actorId: run.userId,
        subjectId: run.userId,
        data: {
          schedule: run.scheduleId,
          run: run.runId,
          outcome: end.outcome,
          reason: end.outcome === "done" ? null : end.reason,
          turns: run.turns,
          tools: run.tools,
        },
      })
      .catch(() => deps.log("assistant: audit row not written"));
    const message = MAILS[paused ? "paused" : end.outcome];
    if (!mail || !deps.mail || !message) return;
    try {
      const { internalAdapter } = await deps.auth.$context;
      const user = await internalAdapter.findUserById(run.userId);
      if (!user) return;
      await deps.mail.send({
        to: user.email,
        subject: message.subject,
        text: message.text(`${deps.config.publicUrl}/scheduled`),
      });
    } catch (e) {
      deps.log(
        `assistant: the mail of scheduled run ${run.runId} was not sent: ${kind(e)}`,
      );
    }
  };

  /** Writes the last network row and stops the sandbox. Never rejects. */
  const tearDown = async ({ up }: Run) => {
    if (up === undefined) return;
    await up.net.end(LOG_DRAIN_MS);
    await up.sandbox
      .stop()
      .catch(() => deps.log("assistant: a sandbox did not stop"));
  };

  /** One run, from its claim to its free slot. Never rejects. */
  const carryOut = async (run: Run) => {
    const { runId, userId } = run;
    try {
      let end = await answer(run).catch((e: unknown): End => {
        if (!run.abort.signal.aborted)
          deps.log(
            `assistant: scheduled run ${runId} did not start: ${kind(e)}`,
          );
        return failed("SANDBOX");
      });
      // Again: no answer is stored for someone whose access changed meanwhile.
      const now = await standingNow(userId);
      if (now === undefined) end = interrupted(run.why ?? "access");
      else if (
        now === null ||
        run.teamIds.some((t) => !now.teamIds.includes(t))
      )
        end = interrupted("access");
      else if (run.why) end = interrupted(run.why);
      const stored = await withUser(deps.db, userId, (trx) =>
        finishRun(trx, pepper, userId, runId, end, deps.now()),
      ).catch((e: unknown) => {
        deps.log(
          `assistant: the end of scheduled run ${runId} was not stored: ${kind(e)}`,
        );
      });
      await Promise.all([stored && tell(run, end, stored), tearDown(run)]);
    } finally {
      runs.delete(runId);
    }
  };

  const begin = (claimed: Claimed) => {
    const run: Run = {
      ...claimed,
      abort: new AbortController(),
      teamIds: [],
      turns: 0,
      tools: 0,
      done: Promise.resolve(),
    };
    // Before anything is awaited, so that every stop finds it.
    runs.set(run.runId, run);
    if (closed) stop(run, "restart");
    run.done = clean(carryOut, run);
  };

  let claims: Promise<unknown> = Promise.resolve();
  /** One claim after the other, so two never count the same free slot. */
  const claiming = <T>(claim: () => Promise<T>): Promise<T> => {
    const turn = claims.then(claim);
    claims = turn.catch(() => {});
    return turn;
  };

  const background: Background = {
    async tick() {
      const claim = claiming(async () => {
        const free = slots - runs.size;
        if (closed || free <= 0) return;
        const claimed = await withSystem(deps.db, (trx) =>
          claimDue(trx, deps.now(), BOOT, free),
        );
        claimed.forEach(begin);
      }).catch((e: unknown) =>
        deps.log(`assistant: schedules not claimed: ${kind(e)}`),
      );
      // For a change that nothing announced, or that was not committed when it was.
      const people = new Set([...runs.values()].map((r) => r.userId));
      await Promise.all([claim, ...[...people].map(background.keysDropped)]);
    },

    runNow: (userId, scheduleId) =>
      claiming(async () => {
        const claimed = await withUser(deps.db, userId, async (trx) => {
          const { stopped, monthLimit } = await scheduleSettings(trx);
          if (stopped) throw new BackgroundOffError("stopped");
          if (monthLimit === null) throw new BackgroundOffError("no-limit");
          const run = await claimNow(trx, userId, scheduleId, deps.now(), BOOT);
          // After the claim, which says more to someone whose own run is going. A throw undoes it.
          if (closed || runs.size >= slots) throw new BackgroundFullError();
          return run;
        });
        begin(claimed);
        return claimed.runId;
      }),

    accessChanged: (userId) => stopEach("access", userId),

    async keysDropped(userId) {
      if (![...runs.values()].some((r) => r.userId === userId)) return;
      if (!(await standingNow(userId))) stopEach("access", userId);
    },

    stopRunning: () => stopEach("stopped"),

    scheduleDeleted(scheduleId) {
      for (const run of runs.values())
        if (run.scheduleId === scheduleId) stop(run, "stopped");
    },

    async stopAll() {
      closed = true;
      stopEach("restart");
      // `begin` stops what a claim in flight brings.
      await claims;
      await Promise.all([...runs.values()].map((r) => r.done));
    },
  };
  return background;
}

/**
 * Ends what the last start of the server left going and sweeps, then sweeps every
 * hour, whether or not scheduled runs are on. With them on it ticks as well.
 * Never rejects. Resolves with what ends both timers.
 */
export async function startSchedules(
  deps: Pick<ServerDeps, "db" | "log" | "now" | "background">,
): Promise<() => void> {
  const attempt = async (what: string, fn: (trx: Tx) => Promise<unknown>) => {
    try {
      await withSystem(deps.db, fn);
    } catch (e) {
      deps.log(`schedules: ${what} failed: ${kind(e)}`);
    }
  };
  const sweep = () =>
    attempt("sweep", (trx) => sweepSchedules(trx, deps.now()));
  await attempt("interrupt", (trx) => interruptRuns(trx, deps.now(), BOOT));
  await sweep();
  const { background } = deps;
  const timers = [setInterval(sweep, SWEEP_MS)];
  if (background)
    timers.push(setInterval(() => void background.tick(), TICK_MS));
  for (const t of timers) t.unref();
  return () => timers.forEach(clearInterval);
}
