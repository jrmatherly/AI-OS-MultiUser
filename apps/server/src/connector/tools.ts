import type { Actor } from "@aios/core";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { getCurrentAdapter } from "better-auth";
import type { ServerDeps } from "../deps.js";
import { toErrorBody } from "../http/errors.js";

/**
 * The SDK answers a thrown error with its message as the tool's text, so a
 * failure is answered with the fixed message `toErrorBody` gives it instead.
 */
const fixedErrors =
  (fn: () => Promise<CallToolResult>) => async (): Promise<CallToolResult> => {
    try {
      return await fn();
    } catch (e) {
      const [, body] = toErrorBody(e);
      return {
        isError: true,
        content: [{ type: "text", text: body.error.message }],
      };
    }
  };

const result = (value: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
});

export function registerTools(
  server: McpServer,
  deps: ServerDeps,
  actor: Actor,
): void {
  server.registerTool(
    "whoami",
    {
      description:
        "Who this connection acts as: the user, their organization role, their teams with ids, the granted scopes and the client.",
    },
    fixedErrors(async () => {
      const adapter = await getCurrentAdapter(
        (await deps.auth.$context).adapter,
      );
      const teams =
        actor.teamIds.length === 0
          ? []
          : await adapter.findMany<{ id: string; name: string }>({
              model: "team",
              where: [{ field: "id", operator: "in", value: actor.teamIds }],
            });
      return result({
        userId: actor.userId,
        orgRole: actor.orgRole,
        teams: teams.map(({ id, name }) => ({ id, name })),
        scopes: actor.scopes ?? [],
        client: actor.client,
      });
    }),
  );
}
