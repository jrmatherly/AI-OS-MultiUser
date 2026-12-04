import type { Actor } from "@aios/core";
import {
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import type { CallToolResult as SdkCallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { type NoteTool, READ_SCOPE, readTools } from "../connector/tools.js";
import type { ServerDeps } from "../deps.js";

export const NOTE_TOOLS = [
  "mcp__notes__list_notes",
  "mcp__notes__read_note",
  "mcp__notes__search_notes",
] as const;

/** The actor a run acts as: the member, with exactly the organization and team read scopes, and client "assistant". */
export function assistantActor(actor: Actor): Actor {
  // A run never holds a write or personal scope, so a planted instruction cannot move a private note.
  return {
    ...actor,
    scopes: Object.values(READ_SCOPE),
    client: "assistant",
  };
}

/** `outcome` is "ok", or "refused" when the result has isError. Fires after each handler returns. */
export function noteServer(
  deps: ServerDeps,
  actor: Actor,
  onCall: (name: NoteTool["name"], outcome: "ok" | "refused") => void,
): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: "notes",
    version: "0.0.0",
    tools: readTools(deps, assistantActor(actor)).map((t) =>
      tool(t.name, t.description, t.shape, async (args) => {
        const result = await t.handler(args);
        onCall(t.name, result.isError ? "refused" : "ok");
        // @modelcontextprotocol/server types structuredContent as unknown, the SDK as an object.
        return result as SdkCallToolResult;
      }),
    ),
  });
}
