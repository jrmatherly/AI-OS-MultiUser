import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  GetSkillResult,
  ListSkillsResult,
} from "@modelcontextprotocol/server/ext/skills";
import { expect, it } from "vitest";
import { removeMember } from "../auth/membership.js";
import {
  forEachServerEngine,
  type Kit,
  newMember,
  type TestUser,
} from "../testing/kit.js";
import { rpc } from "../testing/mcp.js";
import { connect, testClient } from "../testing/oauth.js";

// The authoring source, so a test fails when what is served drifts from what was written.
const SOURCE = join(import.meta.dirname, "../../../../.claude/skills");

type ReadResult = {
  contents: { uri: string; text?: string; blob?: string }[];
};

// No notes scope: skills are the kit's own text, not the organization's notes.
const tokenFor = async (kit: Kit, user: TestUser) =>
  (await connect(kit, testClient(kit), user, ["offline_access"])).accessToken;

forEachServerEngine("the connector's skills", (kit) => {
  it("skills/list over /mcp names the six", async () => {
    const token = await tokenFor(kit(), kit().users.bob);
    const r = await rpc<ListSkillsResult>(kit(), token, "skills/list");
    expect(r.status).toBe(200);
    expect(r.result?.skills.map((s) => s.frontmatter.name)).toEqual([
      "3d-brain",
      "audit",
      "grill-me",
      "level-up",
      "link",
      "onboard",
    ]);
  });

  it("skills/get for audit returns its SKILL.md text", async () => {
    const token = await tokenFor(kit(), kit().users.bob);
    const got = await rpc<GetSkillResult>(kit(), token, "skills/get", {
      uri: "skill://audit/SKILL.md",
    });
    expect(got.status).toBe(200);
    expect(got.result?.skill.frontmatter.name).toBe("audit");
    // skills/get answers the entry; the text is the resource at its uri.
    const read = await rpc<ReadResult>(kit(), token, "resources/read", {
      uri: got.result?.skill.uri,
    });
    expect(read.result?.contents[0]?.text).toBe(
      readFileSync(join(SOURCE, "audit/SKILL.md"), "utf8"),
    );
  });

  it("a file of the 3d-brain skill is readable through resources/read and its SHA-256 matches the manifest", async () => {
    const token = await tokenFor(kit(), kit().users.bob);
    const got = await rpc<GetSkillResult>(kit(), token, "skills/get", {
      uri: "skill://3d-brain/SKILL.md",
    });
    const resources = got.result?.skill.resources;
    if (!Array.isArray(resources)) throw new Error("no manifest");
    const uri = "skill://3d-brain/references/config.md";
    const entry = resources.find((r) => r.uri === uri);
    expect(entry).toBeDefined();
    const read = await rpc<ReadResult>(kit(), token, "resources/read", {
      uri,
    });
    const content = read.result?.contents[0];
    const bytes =
      content?.blob !== undefined
        ? Buffer.from(content.blob, "base64")
        : Buffer.from(content?.text ?? "", "utf8");
    expect(
      bytes.equals(readFileSync(join(SOURCE, "3d-brain/references/config.md"))),
    ).toBe(true);
    expect(`sha256:${createHash("sha256").update(bytes).digest("hex")}`).toBe(
      entry?.digest,
    );
  });

  it("skills need a token", async () => {
    const r = await rpc(kit(), null, "skills/list");
    expect(r.status).toBe(401);
    expect(r.result).toBeUndefined();
  });

  it("a removed member gets no skills", async () => {
    const m = await newMember(kit(), "member");
    const token = await tokenFor(kit(), m);
    expect((await rpc(kit(), token, "skills/list")).status).toBe(200);
    await removeMember(kit().deps, kit().users.admin, m.id);
    const r = await rpc(kit(), token, "skills/list");
    expect(r.status).toBe(403);
    expect(r.result).toBeUndefined();
    expect(r.body).toMatchObject({ error: { code: "NOT_A_MEMBER" } });
  });
});
