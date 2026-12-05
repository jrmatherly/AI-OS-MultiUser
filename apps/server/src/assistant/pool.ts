import type { Actor, AssistantConfig, Caller, KeyBus } from "@aios/core";
import type { ServerDeps } from "../deps.js";
import { callerOf } from "../http/routes/personal.js";
import { type Approvals, createApprovals } from "./approval.js";
import { type Sandbox, SandboxError, type SandboxRuntime } from "./sandbox.js";
import { type AssistantEvent, runTurn } from "./turn.js";

/** This person has a run in progress. */
export class BusyError extends Error {}
/** maxSandboxes are in use and none can be stopped. */
export class FullError extends Error {}
/** The conversation is not in this person's sandbox. */
export class GoneError extends Error {}

export type AssistantPool = {
  /** Throws BusyError, FullError, GoneError or SandboxError before yielding anything. */
  turn(actor: Actor, input: TurnInput): Promise<AsyncIterable<AssistantEvent>>;
  /** Settles a waiting approval of that person's run. False when there is none with that id. */
  answer(userId: string, id: string, allow: boolean): boolean;
  /** Aborts that person's run and leaves their sandbox. */
  stopRun(userId: string): void;
  /** Drops that person's sandbox, and its run, if it is marked and one of its keys is gone. */
  checkKey(userId: string): void;
  /** Aborts the person's run and stops their sandbox. Resolves when it is stopped. */
  stopUser(userId: string): Promise<void>;
  /** Aborts a run that this session started. The sandbox stays. */
  stopSession(sessionId: string): void;
  /** Stops every sandbox idle for cfg.idleSeconds, by deps.now, and every marked one whose key is gone. */
  sweep(): Promise<void>;
  /** Stops everything. A turn after it throws SandboxError. */
  stopAll(): Promise<void>;
};

type TurnInput = {
  prompt: string;
  conversation?: string;
  signal: AbortSignal;
  personal?: boolean;
};

type Run = { abort: AbortController; sessionId: string; approvals: Approvals };

/**
 * One per person, from the moment their sandbox starts starting until it is
 * stopped. Starting and running both hold `run`, so both count as busy and
 * neither can be stopped to make room. Idle holds no `run`.
 */
type Person = {
  /** The orgRole and sorted teamIds of the actor that started the sandbox. */
  key: string;
  sandbox: Promise<Sandbox>;
  /** The ids of the `done` events this sandbox yielded. */
  conversations: Set<string>;
  usedAt: number;
  run?: Run;
  /** The sessions whose key a personal tool used in this sandbox. Marked when not empty. */
  mark: Caller[];
};

type Outcome = "done" | Extract<AssistantEvent, { type: "error" }>["code"];

const SWEEP_MS = 30_000;

const keyOf = (actor: Actor) =>
  JSON.stringify([actor.orgRole, [...actor.teamIds].sort()]);

export function createPool(
  deps: ServerDeps,
  cfg: AssistantConfig,
  runtime: SandboxRuntime,
): AssistantPool {
  const people = new Map<string, Person>();
  // A user's stops not yet settled. A runtime may name a sandbox by user id, so
  // a new start must not overlap an old stop or an old start's cleanup.
  const stopping = new Map<string, Promise<void>>();
  let closed = false;

  /** Forgets the record, aborts its run and stops its sandbox once it is up. Never rejects. */
  const drop = (userId: string, p: Person): Promise<void> => {
    if (people.get(userId) === p) people.delete(userId);
    p.run?.abort.abort();
    const stop = p.sandbox
      .then(
        (s) => s.stop(),
        () => {}, // it never started; the turn that awaited it reports that
      )
      .catch(() => deps.log("assistant: a sandbox did not stop"));
    const settled: Promise<void> = Promise.all([
      stopping.get(userId),
      stop,
    ]).then(() => {
      if (stopping.get(userId) === settled) stopping.delete(userId);
    });
    stopping.set(userId, settled);
    return settled;
  };

  const gone = (p: Person) => p.mark.some((c) => !deps.unlock.has(c));

  const release = (p: Person, run: Run) => {
    if (p.run !== run) return;
    p.run = undefined;
    p.usedAt = deps.now();
  };

  /** The turn's events. Its end, iterated or not, releases the person and writes one row. */
  const events = (
    p: Person,
    run: Run,
    sandbox: Sandbox,
    actor: Actor,
    input: TurnInput,
  ): AsyncIterable<AssistantEvent> => {
    const signal = AbortSignal.any([input.signal, run.abort.signal]);
    let ended = false;
    const disarm = () => {
      clearTimeout(deadline);
      signal.removeEventListener("abort", unstarted);
    };
    const finish = async (data: {
      turns: number;
      tools: number;
      refused: number;
      outcome: Outcome;
    }) => {
      if (ended) return;
      ended = true;
      disarm();
      release(p, run);
      await deps
        .audit({
          type: "assistant.turn",
          actorId: actor.userId,
          data: { ...data, personal: p.mark.length > 0 },
        })
        .catch(() => deps.log("assistant: audit row not written"));
    };
    // A generator's finally runs only once iterated, so a caller that never
    // iterates is ended here: by its signal, by stopSession, or at the deadline.
    const unstarted = () =>
      void finish({ turns: 0, tools: 0, refused: 0, outcome: "STOPPED" });
    const deadline = setTimeout(unstarted, cfg.turnSeconds * 1000);
    signal.addEventListener("abort", unstarted, { once: true });
    if (signal.aborted) unstarted();

    return (async function* () {
      if (ended) {
        yield { type: "error", code: "STOPPED" } as const;
        return;
      }
      disarm();
      const counts = { turns: 0, tools: 0, refused: 0 };
      // Stays STOPPED when the caller abandons the iterable before the end.
      let outcome: Outcome = "STOPPED";
      try {
        for await (const e of runTurn(deps, cfg, sandbox, actor, {
          ...input,
          signal,
          approvals: run.approvals,
          marked: p.mark.length > 0,
          onPersonal() {
            const c = callerOf(actor);
            if (!p.mark.some((m) => m.sessionId === c.sessionId))
              p.mark.push(c);
          },
        })) {
          if (e.type === "tool") {
            counts.tools += 1;
            if (!e.ok) counts.refused += 1;
          } else if (e.type === "done") {
            p.conversations.add(e.conversation);
            counts.turns = e.turns;
            outcome = "done";
          } else if (e.type === "error") outcome = e.code;
          yield e;
        }
      } finally {
        // The sandbox may be gone on the gateway: the next turn starts a fresh one.
        if (outcome === "SANDBOX" && people.get(actor.userId) === p)
          void drop(actor.userId, p);
        await finish({ ...counts, outcome });
      }
    })();
  };

  const timer = setInterval(() => void pool.sweep(), SWEEP_MS);
  timer.unref();

  const pool: AssistantPool = {
    async turn(actor, input) {
      if (closed) throw new SandboxError("The assistant is stopped");
      const { userId } = actor;
      const key = keyOf(actor);
      let p = people.get(userId);
      if (p !== undefined && gone(p)) {
        void drop(userId, p);
        p = undefined;
      }
      if (p?.run) throw new BusyError();
      // A marked sandbox may still hold personal text: a session without its own key starts afresh.
      if (
        p !== undefined &&
        (p.key !== key ||
          (p.mark.length > 0 && !deps.unlock.has(callerOf(actor))))
      ) {
        void drop(userId, p);
        p = undefined;
      }
      if (
        input.conversation !== undefined &&
        !p?.conversations.has(input.conversation)
      ) {
        throw new GoneError();
      }
      // The caller holds a key here: a marked sandbox drops when any key in it goes.
      const c = callerOf(actor);
      if (p?.mark.length && !p.mark.some((m) => m.sessionId === c.sessionId))
        p.mark.push(c);
      // From here to people.set nothing awaits, so a concurrent turn sees this one's slot.
      if (p === undefined) {
        let room: Promise<void> | undefined;
        if (people.size >= cfg.maxSandboxes) {
          let victim: [string, Person] | undefined;
          for (const entry of people) {
            if (entry[1].run) continue;
            if (victim === undefined || entry[1].usedAt < victim[1].usedAt)
              victim = entry;
          }
          if (victim === undefined) throw new FullError();
          room = drop(...victim);
        }
        const wait = Promise.all([room, stopping.get(userId)]);
        p = {
          key,
          sandbox: wait.then(() => runtime.start(userId)),
          conversations: new Set(),
          usedAt: deps.now(),
          mark: [],
        };
        people.set(userId, p);
      }
      const run: Run = {
        abort: new AbortController(),
        sessionId: actor.sessionId,
        approvals: createApprovals(),
      };
      p.run = run;
      let sandbox: Sandbox;
      try {
        sandbox = await p.sandbox;
      } catch (e) {
        if (people.get(userId) === p) people.delete(userId);
        throw e;
      }
      if (run.abort.signal.aborted) {
        release(p, run);
        throw new SandboxError("Stopped while starting");
      }
      return events(p, run, sandbox, actor, input);
    },

    answer(userId, id, allow) {
      return people.get(userId)?.run?.approvals.answer(id, allow) ?? false;
    },

    stopRun(userId) {
      people.get(userId)?.run?.abort.abort();
    },

    checkKey(userId) {
      const p = people.get(userId);
      if (p !== undefined && gone(p)) void drop(userId, p);
    },

    async stopUser(userId) {
      const p = people.get(userId);
      if (p !== undefined) void drop(userId, p);
      await stopping.get(userId);
    },

    stopSession(sessionId) {
      for (const p of people.values())
        if (p.run?.sessionId === sessionId) p.run.abort.abort();
    },

    async sweep() {
      const cutoff = deps.now() - cfg.idleSeconds * 1000;
      await Promise.all(
        [...people]
          .filter(([, p]) => gone(p) || (!p.run && p.usedAt <= cutoff))
          .map(([id, p]) => drop(id, p)),
      );
    },

    async stopAll() {
      closed = true;
      clearInterval(timer);
      for (const [id, p] of people) void drop(id, p);
      await Promise.all(stopping.values());
    },
  };
  return pool;
}

/**
 * A KeyBus that passes both calls to `bus`, and also stops the person's sandbox
 * on dropUser and their session's run on dropSession. `pool` is read at each
 * call, so the wrapper can be built before the pool is.
 */
export function withAssistant(
  bus: KeyBus,
  pool: () => AssistantPool | undefined,
): KeyBus {
  return {
    dropSession(sessionId) {
      bus.dropSession(sessionId);
      pool()?.stopSession(sessionId);
    },
    dropUser(userId) {
      bus.dropUser(userId);
      void pool()?.stopUser(userId);
    },
  };
}
