import { expect, it } from "vitest";
import { removeMember } from "../auth/membership.js";
import { toErrorBody } from "../http/errors.js";
import { forEachServerEngine, type Kit, newMember } from "../testing/kit.js";
import { toolCall } from "../testing/mcp.js";
import { mcpCalls } from "./mount.js";
import { SCOPES } from "./resource.js";

const claimsOf = (sub: string) => ({
  sub,
  client_id: "local",
  scope: SCOPES.join(" "),
});

const post = (kit: Kit, body: unknown) =>
  new Request(`${kit.deps.config.publicUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
  });

/** What the server would answer for a throw: the status and the body. */
const answered = async (p: Promise<Response>) => {
  try {
    const r = await p;
    return [r.status, await r.text()] as const;
  } catch (e) {
    return toErrorBody(e);
  }
};

forEachServerEngine("mcpCalls", (kit) => {
  it("mcpCalls with a member's claims reaches whoami", async () => {
    const { deps, users, teams } = kit();
    const r = await mcpCalls(deps)(
      post(kit(), toolCall(1, "whoami", {})),
      claimsOf(users.alice.id),
    );
    expect(r.status).toBe(200);
    const data = (await r.text()).match(/^data: (.*)$/m)?.[1] ?? "";
    expect(JSON.parse(data).result.structuredContent).toEqual({
      userId: users.alice.id,
      orgRole: "editor",
      teams: [{ id: teams.t1, name: "t1" }],
      scopes: [...SCOPES],
      client: "local",
    });
  });

  it("mcpCalls with a removed member's claims answers 403 NOT_A_MEMBER", async () => {
    const m = await newMember(kit(), "editor");
    await removeMember(kit().deps, kit().users.admin, m.id);
    expect(
      await answered(
        mcpCalls(kit().deps)(
          post(kit(), toolCall(1, "whoami", {})),
          claimsOf(m.id),
        ),
      ),
    ).toEqual([
      403,
      {
        error: {
          code: "NOT_A_MEMBER",
          message: "Your access to this organization has ended",
        },
      },
    ]);
  });

  it("mcpCalls refuses a batch", async () => {
    expect(
      await answered(
        mcpCalls(kit().deps)(
          post(kit(), [toolCall(1, "whoami", {}), toolCall(2, "whoami", {})]),
          claimsOf(kit().users.alice.id),
        ),
      ),
    ).toEqual([
      400,
      {
        error: {
          code: "BATCH_NOT_SUPPORTED",
          message: "Send one call per request",
        },
      },
    ]);
  });
});
