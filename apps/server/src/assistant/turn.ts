import { EventEmitter } from "node:events";
import type { Actor, AssistantConfig } from "@aios/core";
import {
  type CanUseTool,
  query,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type { NoteTool } from "../connector/tools.js";
import type { ServerDeps } from "../deps.js";
import type { Sandbox, SandboxProcess } from "./sandbox.js";
import { assistantActor, noteServer, TOOLS, toolNames } from "./tools.js";

export type AssistantEvent =
  | { type: "text"; text: string }
  | { type: "tool"; name: NoteTool["name"]; ok: boolean }
  | { type: "done"; conversation: string; turns: number }
  | { type: "error"; code: "MODEL" | "SANDBOX" | "STOPPED" | "TIMEOUT" };

type Ending = Extract<AssistantEvent, { type: "done" | "error" }>;

/**
 * The tools the model is offered: "DeferredToolPlaceholder" (Claude Code's
 * own, never callable) and the shared note tools. Their order moves between
 * runs, so compare sorted.
 */
export const OFFERED_TOOLS: readonly string[] = [
  "DeferredToolPlaceholder",
  ...toolNames(false),
];

// Writes wait for the approval gate, which does not exist yet.
const allowed = Object.entries(TOOLS)
  .filter(([, kind]) => kind === "shared-read")
  .map(([name]) => `mcp__notes__${name}`);

/** The gate every tool call passes: the three shared read tools, and nothing else. */
export const allowNoteTools: CanUseTool = async (name, toolInput) =>
  allowed.includes(name)
    ? { behavior: "allow", updatedInput: toolInput }
    : { behavior: "deny", message: "Only the note tools are allowed." };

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

/** One turn of `query` run in `sandbox`. Ends with exactly one `done` or `error`, and never throws. */
export async function* runTurn(
  deps: ServerDeps,
  cfg: AssistantConfig,
  sandbox: Sandbox,
  actor: Actor,
  input: { prompt: string; conversation?: string; signal: AbortSignal },
): AsyncIterable<AssistantEvent> {
  const queue: AssistantEvent[] = [];
  let wake = () => {};
  let ended = false;
  const push = (event: AssistantEvent) => {
    if (ended) return;
    queue.push(event);
    wake();
  };
  const end = (event: Ending) => {
    if (ended) return;
    push(event);
    ended = true;
    if (event.type === "error")
      deps.log(`assistant turn failed: ${event.code}`);
  };

  const abort = new AbortController();
  const stop = (code: "STOPPED" | "TIMEOUT") => {
    end({ type: "error", code });
    abort.abort();
  };
  const timer = setTimeout(() => stop("TIMEOUT"), cfg.turnSeconds * 1000);
  const onAbort = () => stop("STOPPED");
  if (input.signal.aborted) onAbort();
  else input.signal.addEventListener("abort", onAbort, { once: true });

  // The process gets only these: never the server's env, which holds its secrets.
  const env: Record<string, string> = {
    CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ...(cfg.modelBaseUrl !== undefined && {
      ANTHROPIC_BASE_URL: cfg.modelBaseUrl,
    }),
  };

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
                signal: options.signal,
              }),
            ),
          env: {},
          cwd: "/sandbox",
          model: cfg.model,
          settingSources: [],
          tools: [],
          mcpServers: {
            notes: noteServer(deps, assistantActor(actor), {
              personal: false,
              onCall: (name, outcome) =>
                push({ type: "tool", name, ok: outcome === "ok" }),
            }),
          },
          canUseTool: allowNoteTools,
          resume: input.conversation,
          abortController: abort,
          maxTurns: 20,
        },
      })) {
        if (m.type === "system" && m.subtype === "init") started = true;
        else if (m.type === "assistant" && m.error === undefined) {
          for (const block of m.message.content)
            if (block.type === "text") push({ type: "text", text: block.text });
        } else if (m.type === "result") {
          end(
            m.subtype === "success" && !m.is_error
              ? { type: "done", conversation: m.session_id, turns: m.num_turns }
              : { type: "error", code: "MODEL" },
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
    clearTimeout(timer);
    input.signal.removeEventListener("abort", onAbort);
    abort.abort();
  }
}
