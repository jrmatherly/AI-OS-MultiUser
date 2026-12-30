import { EventEmitter } from "node:events";
import {
  type Actor,
  type AssistantConfig,
  type BackgroundLimit,
  decide,
  ForbiddenError,
  getNote,
  MAX_BODY_BYTES,
  NotFoundError,
  StaleRevisionError,
  TooLargeError,
  withUser,
} from "@aios/core";
import {
  type CanUseTool,
  type PermissionResult,
  query,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type { z } from "zod";
import {
  createInput,
  refusalOf,
  staleRefusal,
  ToolFailure,
  targetOf,
  updateInput,
} from "../connector/tools.js";
import type { ServerDeps } from "../deps.js";
import { UUID } from "../http/routes/notes.js";
import { callerOf } from "../http/routes/personal.js";
import {
  type ApprovalOutcome,
  type Approvals,
  createApprovals,
  createBudget,
  createTickets,
  LinksUnreadError,
  linksOf,
  needsApproval,
  showHidden,
} from "./approval.js";
import { type Meter, type Refusal, TURN_HEADER } from "./meter.js";
import type { Sandbox, SandboxProcess } from "./sandbox.js";
import { PLUGIN, type TurnSkills } from "./skills.js";
import {
  noteServer,
  type PersonalNotes,
  TOOLS,
  type ToolName,
  toolNames,
} from "./tools.js";

type Asking = "create_note" | "update_note" | "update_personal_note";

/** A tool call waiting on the person, as the turn asks it. */
export type ApprovalAsked = {
  type: "approval";
  /** The SDK's toolUseID. */
  id: string;
  tool: Asking;
  scope: "org" | "team" | "personal";
  teamId?: string;
  teamName?: string;
  /** The two update tools. */
  noteId?: string;
  path: string;
  title: string;
  /** null for a new note. */
  beforePath: string | null;
  beforeTitle: string | null;
  before: string | null;
  after: string;
  /** linksOf the raw new title, then of the raw new body, each once. */
  links: string[];
  /** A personal tool has returned ok in this sandbox, or this change is to a personal note. */
  personal: boolean;
  /** The note is in the person's Automation folder. */
  automation: boolean;
  seconds: number;
};

export type AssistantEvent =
  | { type: "text"; text: string }
  | { type: "tool"; name: ToolName; ok: boolean }
  /** `name` only when it is one of this turn's skills. */
  | { type: "skill"; name?: string; ok: boolean }
  | ApprovalAsked
  | { type: "settled"; id: string; outcome: ApprovalOutcome }
  | { type: "extended"; id: string; seconds: number }
  | { type: "done"; conversation: string; turns: number }
  | {
      type: "error";
      /** TURNS: it needed more than `maxTurns` steps. KEY and ACCOUNT: the model's side refused the key, or the account behind it. */
      code:
        | "LIMIT"
        | "MODEL"
        | "SANDBOX"
        | "STOPPED"
        | "TIMEOUT"
        | "TURNS"
        | Refusal;
    };

export type Ending = Extract<AssistantEvent, { type: "done" | "error" }>;

/**
 * The tools the model is offered: "DeferredToolPlaceholder" (Claude Code's
 * own, never callable), the note tools, and `Skill` in a turn with skills.
 * Their order moves between runs, so compare sorted.
 */
export function offeredTools(personal: boolean, skills = false): string[] {
  return [
    "DeferredToolPlaceholder",
    ...toolNames(personal),
    ...(skills ? ["Skill"] : []),
  ];
}

const asks = (name: ToolName): name is Asking => {
  const kind = TOOLS[name];
  return (
    kind.endsWith("-write") &&
    needsApproval({
      shared: kind.startsWith("shared"),
      update: name.startsWith("update_"),
    })
  );
};

/** A SandboxProcess in the shape the SDK drives. */
class SandboxedClaude extends EventEmitter implements SpawnedProcess {
  stdin: SandboxProcess["stdin"];
  stdout: SandboxProcess["stdout"];
  killed = false;
  exitCode: number | null = null;

  constructor(private proc: SandboxProcess) {
    super();
    this.stdin = proc.stdin;
    this.stdout = proc.stdout;
    void proc.exit.then((code) => {
      this.exitCode = code;
      this.emit("exit", code, null);
    });
  }

  kill(): boolean {
    this.killed = true;
    this.proc.kill();
    return true;
  }
}

/** One turn of `query` run in `sandbox`. Ends with exactly one `done` or `error`, and throws only for a `readOnly` that comes with `skills`. */
export async function* runTurn(
  deps: ServerDeps,
  cfg: AssistantConfig,
  sandbox: Sandbox,
  actor: Actor,
  input: {
    prompt: string;
    conversation?: string;
    signal: AbortSignal;
    personal?: PersonalNotes;
    /** Offers only tools that read, so it goes without `skills`. */
    readOnly?: boolean;
    approvals?: Approvals;
    /** The sandbox was marked before this turn. */
    marked?: boolean;
    /** Called each time a personal tool returns ok, and when a personal note is read for an approval. */
    onPersonal?(): void;
    /** The skills the server placed for this turn. Without it the turn has no `Skill` tool. */
    skills?: TurnSkills;
    /** Called at each `Skill` call, before its text can load, with every name it may load. */
    onSkill?(names: string[]): void;
    /** The meter this turn's model requests go through. */
    meter: Meter;
    /** A scheduled run. */
    background?: {
      /** The meter's run id. */
      runId: string;
      /** Which limit ends it, just before the `LIMIT`. */
      onLimit(which: BackgroundLimit): void;
      /** The texts after the last tool result, just before the `done`. */
      onAnswer(texts: string[]): void;
    };
  },
): AsyncIterable<AssistantEvent> {
  // Before the meter opens a token: a caller's mistake is no turn's ending.
  if (input.readOnly && input.skills)
    throw new Error("A read-only turn takes no skills");
  const metered = input.meter.open(
    actor.userId,
    (which) => {
      input.background?.onLimit(which);
      stop("LIMIT");
    },
    input.background,
    (why) => {
      refused = why;
      // claude asks again for minutes after a 429. A refused key may be so for one model alone, and the turn go on.
      if (why === "ACCOUNT") stop(why);
    },
  );
  /** Said in place of MODEL when the turn then fails. */
  let refused: Refusal | undefined;
  const queue: AssistantEvent[] = [];
  let wake = () => {};
  let ended = false;
  const push = (event: AssistantEvent) => {
    if (ended) return;
    queue.push(event);
    wake();
  };
  const abort = new AbortController();
  // The SDK's abort only closes stdin and waits about 2 s, and in that time
  // claude goes on and calls the model. A run that ends in an error ends its
  // process now. A `done` one is left to save its conversation.
  const kill = new AbortController();
  const end = (how: Ending) => {
    if (ended) return;
    const event: Ending =
      how.type === "error" && how.code === "MODEL" && refused !== undefined
        ? { type: "error", code: refused }
        : how;
    push(event);
    ended = true;
    if (event.type === "error") {
      // Now, not in `finally`: that runs only when a reader comes back.
      metered.close();
      kill.abort();
      if (event.code !== "STOPPED" && event.code !== "LIMIT")
        deps.log(`assistant turn failed: ${event.code}`);
    }
  };
  const stop = (code: "LIMIT" | "STOPPED" | "TIMEOUT" | "ACCOUNT") => {
    end({ type: "error", code });
    abort.abort();
  };
  const budget = createBudget(cfg.turnSeconds * 1000, () => stop("TIMEOUT"));
  const onAbort = () => stop("STOPPED");
  if (input.signal.aborted) onAbort();
  else input.signal.addEventListener("abort", onAbort, { once: true });

  // The process gets only these: never the server's env, which holds its secrets.
  const env: Record<string, string> = {
    CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_BASE_URL: cfg.meterUrl,
    ANTHROPIC_CUSTOM_HEADERS: `${TURN_HEADER}: ${metered.token}`,
  };

  const tickets = createTickets();
  const approvals = input.approvals ?? createApprovals();
  const offered = toolNames(input.personal ?? false, input.readOnly);
  let personal = input.marked ?? false;

  const readNote = async (id: string, withKey: boolean) => {
    const dek = withKey ? deps.unlock.get(callerOf(actor)) : undefined;
    try {
      return await withUser(deps.db, actor.userId, (trx) =>
        getNote(trx, actor, id, dek),
      );
    } finally {
      dek?.fill(0);
    }
  };

  const teamName = async (teamId: string) =>
    (
      await (
        await deps.auth.$context
      ).adapter.findOne<{ name: string }>({
        model: "team",
        where: [{ field: "id", value: teamId }],
      })
    )?.name;

  /** Throws NotFoundError, or a ToolFailure whose text the model may see. */
  const approvalOf = async (
    tool: Asking,
    change: z.output<typeof createInput> | z.output<typeof updateInput>,
    id: string,
  ): Promise<ApprovalAsked> => {
    // Measured as the repository does, so the person is never asked about a write it would refuse.
    if (Buffer.byteLength(change.body, "utf8") > MAX_BODY_BYTES)
      throw new TooLargeError();
    const updated = async (update: z.output<typeof updateInput>) => {
      // The column is a uuid, and the database would raise on a malformed one.
      if (!UUID.test(update.id)) throw new NotFoundError();
      const note = await readNote(update.id, tool === "update_personal_note");
      if ((note.scope === "personal") !== (tool === "update_personal_note"))
        throw new NotFoundError();
      // The person's note is now open in this run, so the approval below says so.
      if (tool === "update_personal_note") {
        personal = true;
        input.onPersonal?.();
      }
      if (update.baseRevision !== note.revision)
        staleRefusal(update.baseRevision, new StaleRevisionError(note));
      return {
        scope: note.scope,
        teamId: note.teamId,
        path: update.path ?? note.path,
        title: update.title ?? note.title,
        before: note,
      };
    };
    const { scope, teamId, path, title, before } =
      "id" in change
        ? await updated(change)
        : {
            scope: change.scope,
            teamId: change.scope === "team" ? change.teamId : undefined,
            path: change.path,
            title: change.title,
            before: null,
          };
    // The handler's own checks, so an approval is never shown for a write it would refuse.
    if (tool !== "update_personal_note") {
      const target = targetOf({ scope, teamId });
      if (!decide(actor, "read", target)) throw new NotFoundError();
      if (!decide(actor, "write", target)) throw new ForbiddenError();
    }
    // Only a team the person is in: the model chose the id.
    const name =
      teamId !== undefined && actor.teamIds.includes(teamId)
        ? await teamName(teamId)
        : undefined;
    // Apart: the page renders the body alone, and a title such as ``` would hide the body's links.
    const links = await Promise.all([linksOf(title), linksOf(change.body)]);
    return {
      type: "approval",
      id,
      tool,
      scope,
      ...(teamId !== undefined && { teamId }),
      ...(name !== undefined && { teamName: showHidden(name) }),
      ...(before !== null && { noteId: before.id }),
      path: showHidden(path),
      title: showHidden(title),
      beforePath: before && showHidden(before.path),
      beforeTitle: before && showHidden(before.title),
      before: before && showHidden(before.body),
      after: showHidden(change.body),
      links: [...new Set(links.flat())],
      personal,
      automation: before?.automation ?? false,
      seconds: cfg.approvalSeconds,
    };
  };

  const gate: CanUseTool = async (full, raw, { toolUseID, mcpServer }) => {
    const name = full.replace(/^mcp__notes__/, "") as ToolName;
    const refuse = (message: string): PermissionResult => {
      push({ type: "tool", name, ok: false });
      return { behavior: "deny", message };
    };
    if (
      !offered.includes(full) ||
      (mcpServer !== undefined && mcpServer.source !== "sdk")
    ) {
      const message = "Only the note tools are allowed.";
      return toolNames(true).includes(full)
        ? refuse(message)
        : { behavior: "deny", message };
    }
    if (!asks(name)) return { behavior: "allow", updatedInput: raw };
    const parsed = (
      name === "create_note" ? createInput : updateInput
    ).safeParse(raw);
    if (!parsed.success) return refuse("The change is not well formed.");
    let event: ApprovalAsked;
    try {
      event = await approvalOf(name, parsed.data, toolUseID);
    } catch (e) {
      if (e instanceof ToolFailure) return refuse(e.message);
      if (e instanceof LinksUnreadError) {
        deps.log(`assistant: approval links not read: ${e.reason}`);
        return refuse("The change is too complex to check.");
      }
      const known = refusalOf(e);
      if (known === undefined)
        deps.log(
          `assistant: approval read failed: ${e instanceof Error ? e.name : typeof e}`,
        );
      return refuse(known ?? "Not found.");
    }
    push(event);
    budget.pause();
    let outcome: ApprovalOutcome;
    try {
      outcome = await approvals.open(
        toolUseID,
        cfg.approvalSeconds * 1000,
        abort.signal,
        (ms) => push({ type: "extended", id: toolUseID, seconds: ms / 1000 }),
      );
      push({ type: "settled", id: toolUseID, outcome });
    } finally {
      budget.resume();
    }
    await deps
      .audit({
        type: "assistant.approval",
        actorId: actor.userId,
        data: {
          tool: name,
          scope: event.scope,
          outcome,
          personal: event.personal,
        },
      })
      .catch(() => deps.log("assistant: audit row not written"));
    if (outcome !== "allowed")
      return refuse("The person did not approve this change.");
    tickets.grant(name, parsed.data);
    return { behavior: "allow", updatedInput: parsed.data };
  };

  const placed = input.skills;
  /** The `Skill` calls waiting on their result, by id, with the name when it is one of this turn's. */
  const skillCalls = new Map<string, string | undefined>();
  const skillOf = (raw: unknown) => {
    const asked = (raw as { skill?: unknown } | undefined)?.skill;
    if (placed === undefined || typeof asked !== "string") return undefined;
    // Claude Code also loads `/aios:<name>`, `/<name>`, `<name>`, and any of them with spaces around.
    const bare = asked.trim().replace(/^\//, "");
    const name = bare.startsWith(`${PLUGIN}:`)
      ? bare.slice(PLUGIN.length + 1)
      : bare;
    // Own keys only: the model chose the text.
    return Object.hasOwn(placed.skills, name) ? name : undefined;
  };

  // A person's own "/name" can load a skill with no Skill call the server sees.
  if (placed && input.prompt.trimStart().startsWith("/"))
    input.onSkill?.(Object.keys(placed.skills));
  // Told by the results, since a call that is refused as malformed or unknown leaves no `tool` event.
  let answer: string[] = [];
  let silent: NodeJS.Timeout | undefined;
  void (async () => {
    let started = false;
    try {
      for await (const m of query({
        prompt: input.prompt,
        options: {
          // Set, so the SDK skips looking for a binary of the server's own
          // platform, which the arm64 image lacks. The sandbox runs its own.
          pathToClaudeCodeExecutable: "claude",
          // `command` is a path on the server and `env` is the server's.
          spawnClaudeCodeProcess: (options: SpawnOptions) =>
            new SandboxedClaude(
              sandbox.spawn(["claude", ...options.args], {
                env,
                signal: AbortSignal.any([options.signal, kill.signal]),
              }),
            ),
          env: {},
          cwd: "/sandbox",
          model: cfg.model,
          settingSources: [],
          tools: placed ? ["Skill"] : [],
          ...(placed && {
            plugins: [
              { type: "local", path: placed.dir, skipMcpDiscovery: true },
            ],
            // The list, not the folder, keeps any other skill from loading.
            skills: Object.keys(placed.skills).map((n) => `${PLUGIN}:${n}`),
          }),
          // A plugin folder is code: its hooks, shell lines and bundled skills stay off.
          settings: {
            disableBundledSkills: true,
            disableSkillShellExecution: true,
            disableAllHooks: true,
            // A plugin settings.json can name an agent that takes the main thread; "" keeps none.
            agent: "",
          },
          managedSettings: { allowManagedHooksOnly: true },
          mcpServers: {
            notes: {
              ...noteServer(deps, actor, {
                personal: input.personal ?? false,
                readOnly: input.readOnly,
                onCall: (name, outcome) => {
                  if (outcome === "ok" && TOOLS[name].startsWith("personal")) {
                    personal = true;
                    input.onPersonal?.();
                  }
                  push({ type: "tool", name, ok: outcome === "ok" });
                },
                admit: (name, args) => !asks(name) || tickets.take(name, args),
              }),
              tools: offered
                .map((full) => full.replace(/^mcp__notes__/, "") as ToolName)
                .filter(asks)
                .map((name) => ({
                  name,
                  permission_policy: "always_ask" as const,
                })),
            },
          },
          canUseTool: gate,
          resume: input.conversation,
          abortController: abort,
          // RUN_REASON.TURNS in apps/web/src/copy.ts says this number.
          maxTurns: 20,
        },
      })) {
        if (m.type === "system" && m.subtype === "init") {
          started = true;
          // claude retries an unreachable model for minutes, so a turn whose requests never arrive would wait out its whole deadline.
          silent = setTimeout(
            () => {
              if (ended || metered.seen() > 0) return;
              deps.log("assistant: no model request reached the meter");
              end({ type: "error", code: "MODEL" });
            },
            Math.min(30_000, Math.max(5_000, cfg.turnSeconds * 500)),
          );
        } else if (m.type === "assistant") {
          for (const block of m.message.content)
            if (block.type === "text") {
              if (m.error === undefined) {
                push({ type: "text", text: block.text });
                answer.push(block.text);
              }
            } else if (block.type === "tool_use" && block.name === "Skill") {
              const name = skillOf(block.input);
              skillCalls.set(block.id, name);
              // A call the server cannot read may load any of the turn's skills.
              if (placed)
                input.onSkill?.(name ? [name] : Object.keys(placed.skills));
            }
        } else if (m.type === "user" && Array.isArray(m.message.content)) {
          for (const block of m.message.content) {
            if (block.type === "tool_result") answer = [];
            if (
              block.type !== "tool_result" ||
              !skillCalls.has(block.tool_use_id)
            )
              continue;
            const name = skillCalls.get(block.tool_use_id);
            skillCalls.delete(block.tool_use_id);
            const ok = block.is_error !== true;
            push({ type: "skill", ...(name !== undefined && { name }), ok });
            const run = ok && name !== undefined && placed?.skills[name];
            if (run)
              await deps
                .audit({
                  type: "skill.run",
                  actorId: actor.userId,
                  data: { name, version: run.version, sha256: run.sha256 },
                })
                .catch(() => deps.log("assistant: audit row not written"));
          }
        } else if (m.type === "result") {
          const ok = m.subtype === "success" && !m.is_error;
          if (ok) input.background?.onAnswer(answer);
          // Out of the sandbox, so only a name goes to the log, never a text.
          else
            deps.log(
              `assistant: a turn's result was ${/^[a-z_]{1,40}$/.test(m.subtype) ? m.subtype : "unknown"}`,
            );
          end(
            ok
              ? { type: "done", conversation: m.session_id, turns: m.num_turns }
              : {
                  type: "error",
                  code: m.subtype === "error_max_turns" ? "TURNS" : "MODEL",
                },
          );
        }
      }
    } catch {
      // The error may quote the prompt or the upstream body: never look at it.
    }
    end({ type: "error", code: started ? "MODEL" : "SANDBOX" });
  })();

  try {
    for (;;) {
      const event = queue.shift();
      if (event === undefined) {
        if (ended) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      yield event;
    }
  } finally {
    budget.stop();
    clearTimeout(silent);
    input.signal.removeEventListener("abort", onAbort);
    // The caller left before the end: nobody reads what the process does next.
    if (!ended) stop("STOPPED");
    abort.abort();
    metered.close();
  }
}
