import {
  type Actor,
  type AssistantConfig,
  type Caller,
  type KeyBus,
  skillSet,
  skillsInUse,
  withUser,
} from "@aios/core";
import type { ServerDeps } from "../deps.js";
import { callerOf } from "../http/routes/personal.js";
import { type Approvals, createApprovals } from "./approval.js";
import {
  type Chat,
  ChatFullError,
  type ChatSummary,
  createChats,
  type Entry,
  MAX_CHAT_BYTES,
  type PersonChats,
} from "./chats.js";
import type { Meter } from "./meter.js";
import { createNetworkLog, LOG_DRAIN_MS } from "./network.js";
import { type Sandbox, SandboxError, type SandboxRuntime } from "./sandbox.js";
import { skillFiles, skillHash, type TurnSkills } from "./skills.js";
import { type AssistantEvent, type Ending, runTurn } from "./turn.js";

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
  /** Aborts that person's run. Their sandbox stays, unless it is still starting: then the start ends. */
  stopRun(userId: string): void;
  /** Drops that person's sandbox, and its run, if it is marked and one of its keys is gone. */
  checkKey(userId: string): void;
  /** Aborts the person's run and stops their sandbox. Resolves when it is stopped. */
  stopUser(userId: string): Promise<void>;
  /** Aborts a run that this session started, and ends every follower it started. The sandbox stays, unless it is still starting. */
  stopSession(sessionId: string): void;
  /**
   * Starts a turn in the chat, or in a new one, and returns at once: the turn
   * runs on with nobody reading. Throws SandboxError, BusyError, GoneError,
   * ChatFullError or FullError, and then adds nothing.
   */
  start(
    actor: Actor,
    input: { prompt: string; chat?: string; personal: boolean },
  ): { chat: string };
  /**
   * The person's chats, newest first. Empty for a session that may not read
   * them. `secure` false, a request not over HTTPS, reads as having no key.
   */
  list(actor: Actor, secure: boolean): ChatSummary[];
  /** The chat's entries after `after`, then each new one until its turn ends. Throws GoneError. */
  follow(
    actor: Actor,
    chat: string,
    after: number,
    signal: AbortSignal,
    secure: boolean,
  ): { head: number; entries: AsyncIterable<Entry> };
  /** Stops the chat's run if it is running and removes the chat. False when there is none to read. */
  end(actor: Actor, chat: string, secure: boolean): boolean;
  /** For a change of access: stops the run and removes the person's chats. The sandbox stays, unless it is still starting. */
  revoke(userId: string): void;
  /** Gives a waiting approval of that person's run its time again, once. */
  extend(userId: string, id: string): boolean;
  /** Stops every sandbox idle for cfg.idleSeconds, by deps.now, and every marked one whose key is gone. */
  sweep(): Promise<void>;
  /** Stops everything. A turn after it throws SandboxError. */
  stopAll(): Promise<void>;
  /**
   * For a skill stopped or moved to another version. Drops the sandbox of every person whose sandbox loaded
   * `name`, and aborts every other run that is reading the skills or was given `name`. The runs are aborted
   * before it returns, and the chats of each dropped person go. A run given `name` drops its person when it ends.
   */
  skillChanged(name: string): void;
};

type TurnInput = {
  prompt: string;
  conversation?: string;
  signal: AbortSignal;
  personal?: boolean;
};

type Run = {
  abort: AbortController;
  sessionId: string;
  approvals: Approvals;
  /** The chat a `start` drives this run in. */
  chat?: string;
  /** Set just before the read of the skills in use, cleared when it settles. */
  reading?: boolean;
  /** The names this run was given, set in the tick its read resolves. */
  placed?: Set<string>;
  /** skillChanged aborted it for a name in `placed`. */
  changed?: boolean;
};

/**
 * One per person, from the moment their sandbox starts starting until it is
 * dropped. Starting and running both hold `run`, so both count as busy and
 * neither can be stopped to make room. Idle holds no `run`. An `unstarted` one
 * has no sandbox and takes no place.
 */
type Person = {
  /** The orgRole and sorted teamIds of the actor that started the sandbox. */
  key: string;
  sandbox: Promise<Sandbox>;
  /** Their run was stopped while the sandbox started, so there is none. The record keeps the chats, and the next turn starts one. */
  unstarted?: boolean;
  /** The ids of the `done` events this sandbox yielded. */
  conversations: Set<string>;
  usedAt: number;
  run?: Run;
  /** The sessions whose key a personal tool used in this sandbox. Marked when not empty. */
  mark: Caller[];
  /** Go with the record: whatever removes it removes them in the same step. */
  chats: PersonChats;
  /** The skills a turn in this sandbox called, so its conversations may hold their text. */
  loaded: Set<string>;
  /** What the sandbox's log showed since the last network row. */
  net: ReturnType<typeof createNetworkLog>;
  /** Aborts the log's reader. */
  netStop: AbortController;
  /** Settles when the reader ends. */
  netRead: Promise<void>;
};

type Outcome = "done" | Extract<AssistantEvent, { type: "error" }>["code"];

const SWEEP_MS = 30_000;

const keyOf = (actor: Actor) =>
  JSON.stringify([actor.orgRole, [...actor.teamIds].sort()]);

export function createPool(
  deps: ServerDeps,
  cfg: AssistantConfig,
  runtime: SandboxRuntime,
  meter: Meter,
): AssistantPool {
  const people = new Map<string, Person>();
  // A user's stops not yet settled. A runtime may name a sandbox by user id, so
  // a new start must not overlap an old stop or an old start's cleanup.
  const stopping = new Map<string, Promise<void>>();
  let closed = false;

  /** Writes what the log showed since the last row, if anything. Never rejects. */
  const writeNet = (userId: string, p: Person) => {
    const data = p.net.take();
    return data === undefined
      ? Promise.resolve()
      : deps
          .audit({ type: "assistant.network", actorId: userId, data })
          .catch(() => deps.log("assistant: network row not written"));
  };

  /**
   * Forgets the record, aborts its run, and once the sandbox is up waits for its log (call 33),
   * writes the last network row and stops it. Never rejects.
   */
  const drop = (userId: string, p: Person): Promise<void> => {
    // Read first: the run's end clears it.
    const ran = p.run !== undefined;
    if (people.get(userId) === p) people.delete(userId);
    p.chats.endAll();
    p.run?.abort.abort();
    const drain = ran
      ? LOG_DRAIN_MS
      : Math.max(0, p.usedAt + LOG_DRAIN_MS - deps.now());
    const stop = p.sandbox
      .then(
        async (s) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          if (drain > 0)
            await Promise.race([
              p.netRead,
              new Promise((r) => {
                timer = setTimeout(r, drain);
              }),
            ]);
          clearTimeout(timer);
          p.netStop.abort();
          // The log may still say that lines were lost.
          await Promise.race([p.netRead, new Promise((r) => setImmediate(r))]);
          await writeNet(userId, p);
          await s.stop();
        },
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
      await writeNet(actor.userId, p);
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
      let given: string[] = [];
      try {
        try {
          // Before the skills are read: this may wait, and a skill may change meanwhile.
          await sandbox.ready(signal);
        } catch {
          outcome = "SANDBOX";
          yield { type: "error", code: "SANDBOX" } as const;
          return;
        }
        run.reading = true;
        let inUse: Awaited<ReturnType<typeof skillsInUse>>;
        try {
          inUse = await withUser(deps.db, actor.userId, (trx) =>
            skillsInUse(trx, deps.skills),
          );
        } catch (e) {
          run.reading = false;
          deps.log(
            `assistant: skills not read: ${e instanceof Error ? e.name : typeof e}`,
          );
          outcome = "MODEL";
          yield { type: "error", code: "MODEL" } as const;
          return;
        }
        // No await between the read and these two lines, so skillChanged sees one or the other.
        const set = skillSet(inUse, actor, input.personal ?? false);
        run.placed = new Set(set.skills.map((s) => s.name));
        run.reading = false;
        let skills: TurnSkills | undefined;
        // A run aborted during the read places nothing: runTurn ends it STOPPED.
        if (set.skills.length > 0 && !signal.aborted) {
          try {
            skills = {
              // Placed at every turn, so nothing written between turns survives.
              dir: await sandbox.place(set.digest, skillFiles(set)),
              skills: Object.fromEntries(
                set.skills.map((s) => [
                  s.name,
                  { version: s.version, sha256: skillHash(s) },
                ]),
              ),
            };
            given = set.skills.map((s) => s.name);
          } catch (e) {
            deps.log(
              `assistant: skills not placed: ${e instanceof Error ? e.name : typeof e}`,
            );
            outcome = "SANDBOX";
            yield { type: "error", code: "SANDBOX" } as const;
            return;
          }
        }
        for await (const e of runTurn(deps, cfg, sandbox, actor, {
          ...input,
          signal,
          skills,
          approvals: run.approvals,
          meter,
          marked: p.mark.length > 0,
          onPersonal() {
            const c = callerOf(actor);
            if (!p.mark.some((m) => m.sessionId === c.sessionId))
              p.mark.push(c);
          },
          onSkill(names) {
            for (const n of names) p.loaded.add(n);
          },
        })) {
          if (e.type === "tool" || e.type === "skill") {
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
        // A run cut short may have loaded a skill before its call reached the server.
        if (outcome !== "done") for (const n of given) p.loaded.add(n);
        // The sandbox may be gone on the gateway: the next turn starts a fresh one.
        if (outcome === "SANDBOX" && people.get(actor.userId) === p) {
          p.chats.fail();
          void drop(actor.userId, p);
        }
        // Claude Code may have loaded the changed skill before onSkill recorded it.
        // `given` is empty, or the names in `placed`, the changed one among them.
        if (run.changed && given.length > 0 && people.get(actor.userId) === p)
          void drop(actor.userId, p);
        await finish({ ...counts, outcome });
      }
    })();
  };

  /**
   * The synchronous part of a turn: every refusal, then the record and the run.
   * `resolve`, when given, replaces the conversation check, after the drops and
   * the busy check and before the mark join and the cap.
   */
  const begin = (
    actor: Actor,
    input: { conversation?: string },
    resolve?: (p: Person | undefined) => string | undefined,
  ) => {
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
    let conversation = input.conversation;
    if (resolve) conversation = resolve(p);
    else if (conversation !== undefined && !p?.conversations.has(conversation))
      throw new GoneError();
    // The caller holds a key here: a marked sandbox drops when any key in it goes.
    const c = callerOf(actor);
    if (p?.mark.length && !p.mark.some((m) => m.sessionId === c.sessionId))
      p.mark.push(c);
    const run: Run = {
      abort: new AbortController(),
      sessionId: actor.sessionId,
      approvals: createApprovals(),
    };
    // From here to people.set nothing awaits, so a concurrent turn sees this one's slot.
    if (p === undefined || p.unstarted) {
      let room: Promise<void> | undefined;
      const up = [...people.values()].filter((o) => !o.unstarted).length;
      if (up >= cfg.maxSandboxes) {
        let victim: [string, Person] | undefined;
        for (const entry of people) {
          if (entry[1].run || entry[1].unstarted) continue;
          if (victim === undefined || entry[1].usedAt < victim[1].usedAt)
            victim = entry;
        }
        if (victim === undefined) throw new FullError();
        room = drop(...victim);
      }
      const wait = Promise.all([room, stopping.get(userId)]);
      const sandbox = wait.then(() => {
        // The wait may be a minute and a half, and the server may have begun to stop.
        if (closed) throw new SandboxError("The assistant is stopped");
        // The run that begins a start holds the person until it settles, so no other run waits for it.
        return runtime.start(userId, run.abort.signal);
      });
      const net = createNetworkLog();
      const netStop = new AbortController();
      const fresh = {
        sandbox,
        unstarted: false,
        net,
        netStop,
        // One reader for the sandbox's life, from when it is up.
        netRead: sandbox.then(
          async (s) => {
            let lost = false;
            let error: unknown;
            try {
              for await (const item of s.log(netStop.signal)) {
                net.add(item);
                lost = "lost" in item;
              }
            } catch (e) {
              lost = true;
              error = e;
              net.add({ lost: true });
            }
            // A log with nothing to read, the local sandbox's, ends at once and loses nothing.
            if (netStop.signal.aborted || !lost) return;
            net.end();
            deps.log(
              `assistant: network log ended${error instanceof Error ? `: ${error.name}` : ""}`,
            );
          },
          () => {},
        ),
      };
      // The same record, as the followers of its chats hold it.
      p = Object.assign(
        p ?? {
          key,
          conversations: new Set<string>(),
          usedAt: deps.now(),
          mark: [],
          chats: createChats(deps.now),
          loaded: new Set<string>(),
        },
        fresh,
      );
      people.set(userId, p);
    }
    p.run = run;
    return { p, run, conversation };
  };

  /** The rest of a turn: waits for the sandbox, then gives the turn's events. */
  const rest = async (
    actor: Actor,
    input: TurnInput,
    { p, run }: { p: Person; run: Run },
  ) => {
    let sandbox: Sandbox;
    try {
      sandbox = await p.sandbox;
    } catch (e) {
      if (people.get(actor.userId) === p) {
        if (run.abort.signal.aborted) {
          p.unstarted = true;
          release(p, run);
        } else {
          people.delete(actor.userId);
          p.chats.fail();
        }
      }
      throw e;
    }
    if (run.abort.signal.aborted) {
      release(p, run);
      throw new SandboxError("Stopped while starting");
    }
    return events(p, run, sandbox, actor, input);
  };

  /** Runs a started turn into its chat. Never rejects, and logs nothing of what it caught. */
  const drive = async (
    actor: Actor,
    b: ReturnType<typeof begin>,
    c: Chat,
    input: TurnInput,
  ) => {
    const { chats } = b.p;
    const stopped = new Promise<null>((resolve) =>
      input.signal.addEventListener("abort", () => resolve(null), {
        once: true,
      }),
    );
    const first = await Promise.race([
      rest(actor, input, b).then(
        (it) => ({ it }),
        () => undefined,
      ),
      stopped,
    ]);
    // Shown at once; the person stays busy until the start settles.
    if (first === null)
      return chats.finish(c, { type: "error", code: "STOPPED" });
    // The start failed, and rest has told every follower.
    if (first === undefined) return;
    let last: Ending | undefined;
    try {
      for await (const e of first.it) {
        if (e.type === "error" && e.code === "SANDBOX") continue;
        // Held until the events end, when the person is free and the row written.
        if (e.type === "done" || e.type === "error") last = e;
        else chats.append(c, e);
      }
    } catch {
      deps.log("assistant: a turn's events threw");
      last = { type: "error", code: "MODEL" };
    }
    if (last) chats.finish(c, last);
  };

  /** Whether this session may read the chats on `p`, the record they are on. */
  const readable = (actor: Actor, p: Person, secure: boolean) =>
    people.get(actor.userId) === p &&
    p.key === keyOf(actor) &&
    (p.mark.length === 0 || (secure && deps.unlock.has(callerOf(actor))));

  const chatOf = (actor: Actor, id: string, secure: boolean) => {
    const p = people.get(actor.userId);
    const c = p && readable(actor, p, secure) ? p.chats.get(id) : undefined;
    return p && c && { p, c };
  };

  const timer = setInterval(() => void pool.sweep(), SWEEP_MS);
  timer.unref();

  const pool: AssistantPool = {
    async turn(actor, input) {
      return rest(actor, input, begin(actor, input));
    },

    start(actor, { prompt, chat, personal }) {
      let c: Chat | undefined;
      const b = begin(actor, {}, (p) => {
        if (chat === undefined) return undefined;
        c = p?.chats.get(chat);
        if (c === undefined) throw new GoneError();
        if (c.running) throw new BusyError();
        if (c.bytes >= MAX_CHAT_BYTES) throw new ChatFullError();
        return c.session;
      });
      const opened = b.p.chats.open(c, prompt);
      b.run.chat = opened.id;
      void drive(actor, b, opened, {
        prompt,
        conversation: b.conversation,
        signal: b.run.abort.signal,
        personal,
      });
      return { chat: opened.id };
    },

    list(actor, secure) {
      const p = people.get(actor.userId);
      return p && readable(actor, p, secure) ? p.chats.list() : [];
    },

    follow(actor, id, after, signal, secure) {
      const found = chatOf(actor, id, secure);
      if (!found) throw new GoneError();
      const { p, c } = found;
      return p.chats.follow(c, actor.sessionId, after, signal, () =>
        readable(actor, p, secure),
      );
    },

    end(actor, id, secure) {
      const found = chatOf(actor, id, secure);
      if (!found) return false;
      const { p } = found;
      if (p.run?.chat === id) p.run.abort.abort();
      return p.chats.remove(id);
    },

    revoke(userId) {
      const p = people.get(userId);
      p?.run?.abort.abort();
      p?.chats.endAll();
    },

    extend(userId, id) {
      const run = people.get(userId)?.run;
      return run?.approvals.extend(id, cfg.approvalSeconds * 1000) ?? false;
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
      for (const p of people.values()) {
        if (p.run?.sessionId === sessionId) p.run.abort.abort();
        p.chats.endSession(sessionId);
      }
    },

    async sweep() {
      const cutoff = deps.now() - cfg.idleSeconds * 1000;
      await Promise.all(
        [...people]
          .filter(([, p]) => gone(p) || (!p.run && p.usedAt <= cutoff))
          .map(([id, p]) => drop(id, p)),
      );
    },

    skillChanged(name) {
      for (const [id, p] of people) {
        if (p.loaded.has(name)) void drop(id, p);
        else if (p.run?.placed?.has(name)) {
          p.run.changed = true;
          p.run.abort.abort();
        } else if (p.run?.reading) p.run.abort.abort();
      }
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

/** `onAccessChange` for createAuth: a user whose access changed loses the assistant's work. */
export const revokeAssistant =
  (pool: () => AssistantPool | undefined) => (userId: string) =>
    pool()?.revoke(userId);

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
