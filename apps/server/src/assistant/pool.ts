import type { Actor, AssistantConfig, KeyBus } from "@aios/core";
import type { ServerDeps } from "../deps.js";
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
  turn(
    actor: Actor,
    input: { prompt: string; conversation?: string; signal: AbortSignal },
  ): Promise<AsyncIterable<AssistantEvent>>;
  /** Aborts the person's run and stops their sandbox. Resolves when it is stopped. */
  stopUser(userId: string): Promise<void>;
  /** Aborts a run that this session started. The sandbox stays. */
  stopSession(sessionId: string): void;
  /** Stops every sandbox idle for cfg.idleSeconds, by deps.now. */
  sweep(): Promise<void>;
  /** Stops everything. A turn after it throws SandboxError. */
  stopAll(): Promise<void>;
};

type Run = { abort: AbortController; sessionId: string };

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
  let closed = false;

  /** Forgets the record, aborts its run and stops its sandbox once it is up. Never rejects. */
  const drop = (userId: string, p: Person): Promise<void> => {
    if (people.get(userId) === p) people.delete(userId);
    p.run?.abort.abort();
    return p.sandbox
      .then(
        (s) => s.stop(),
        () => {}, // it never started; the turn that awaited it reports that
      )
      .catch(() => deps.log("assistant: a sandbox did not stop"));
  };

  const release = (p: Person, run: Run) => {
    if (p.run !== run) return;
    p.run = undefined;
    p.usedAt = deps.now();
  };

  async function* events(
    p: Person,
    run: Run,
    sandbox: Sandbox,
    actor: Actor,
    input: { prompt: string; conversation?: string; signal: AbortSignal },
  ): AsyncIterable<AssistantEvent> {
    const counts = { turns: 0, tools: 0, refused: 0 };
    // Stays STOPPED when the caller abandons the iterable before the end.
    let outcome: Outcome = "STOPPED";
    try {
      for await (const e of runTurn(deps, cfg, sandbox, actor, {
        ...input,
        signal: AbortSignal.any([input.signal, run.abort.signal]),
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
      release(p, run);
      await deps
        .audit({
          type: "assistant.turn",
          actorId: actor.userId,
          data: { ...counts, outcome },
        })
        .catch(() => deps.log("assistant: audit row not written"));
    }
  }

  const timer = setInterval(() => void pool.sweep(), SWEEP_MS);
  timer.unref();

  const pool: AssistantPool = {
    async turn(actor, input) {
      if (closed) throw new SandboxError("The assistant is stopped");
      const { userId } = actor;
      const key = keyOf(actor);
      let p = people.get(userId);
      if (p?.run) throw new BusyError();
      let before: Promise<unknown> = Promise.resolve();
      if (p !== undefined && p.key !== key) {
        before = drop(userId, p);
        p = undefined;
      }
      if (
        input.conversation !== undefined &&
        !p?.conversations.has(input.conversation)
      ) {
        throw new GoneError();
      }
      // From here to people.set nothing awaits, so a concurrent turn sees this one's slot.
      if (p === undefined) {
        if (people.size >= cfg.maxSandboxes) {
          let victim: [string, Person] | undefined;
          for (const entry of people) {
            if (entry[1].run) continue;
            if (victim === undefined || entry[1].usedAt < victim[1].usedAt)
              victim = entry;
          }
          if (victim === undefined) throw new FullError();
          before = Promise.all([before, drop(...victim)]);
        }
        const wait = before;
        p = {
          key,
          sandbox: wait.then(() => runtime.start(userId)),
          conversations: new Set(),
          usedAt: deps.now(),
        };
        people.set(userId, p);
      }
      const run: Run = {
        abort: new AbortController(),
        sessionId: actor.sessionId,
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

    async stopUser(userId) {
      const p = people.get(userId);
      if (p !== undefined) await drop(userId, p);
    },

    stopSession(sessionId) {
      for (const p of people.values())
        if (p.run?.sessionId === sessionId) p.run.abort.abort();
    },

    async sweep() {
      const cutoff = deps.now() - cfg.idleSeconds * 1000;
      await Promise.all(
        [...people]
          .filter(([, p]) => !p.run && p.usedAt <= cutoff)
          .map(([id, p]) => drop(id, p)),
      );
    },

    async stopAll() {
      closed = true;
      clearInterval(timer);
      await Promise.all([...people].map(([id, p]) => drop(id, p)));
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
