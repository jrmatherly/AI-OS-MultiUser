import { describe, expect, it } from "vitest";
import { auditLine, namesOf } from "./Audit";
import type { AuditRow } from "./Teams";

const names = namesOf({
  members: [
    {
      id: "u-admin",
      name: "admin",
      email: "a@example.com",
      role: "admin",
      teamIds: [],
      directory: false,
    },
    {
      id: "u-bob",
      name: "bob",
      email: "b@example.com",
      role: "member",
      teamIds: [],
      directory: true,
    },
  ],
  removed: [
    {
      id: "u-gone",
      name: "gone",
      email: "g@example.com",
      directory: false,
      byDirectory: false,
    },
  ],
  teams: [{ id: "t-1", name: "t1" }],
});

const row = (r: Partial<AuditRow>): AuditRow => ({
  seq: 7,
  at: "2026-11-29T10:00:00.000Z",
  type: "sign-in",
  actorId: "u-admin",
  subjectId: null,
  data: {},
  ...r,
});

describe("an audit line", () => {
  it("names people and teams and shows the listed fields", () => {
    const line = auditLine(
      row({
        type: "team.member-added",
        subjectId: "u-bob",
        data: { teamId: "t-1" },
      }),
      names,
    );
    expect(line).toMatch(
      /^#7 · .+ · Added a team member · by admin · bob · team t1$/,
    );
  });

  it("shows nothing of a personal event's data, not even a count", () => {
    const line = auditLine(
      row({
        type: "personal.purged",
        subjectId: "u-gone",
        data: { count: 3, index: 2, wrappedDek: "AAAA", proof: "BBBB" },
      }),
      names,
    );
    expect(line).toMatch(
      /Deleted a removed member's personal notes · by admin · gone$/,
    );
    const personalImport = auditLine(
      row({ type: "import", data: { scope: "personal", created: 4 } }),
      names,
    );
    expect(personalImport).toMatch(/Imported notes · by admin$/);
    const vault = auditLine(
      row({ type: "vault.deleted", data: { count: 3 } }),
      names,
    );
    expect(vault).toMatch(/Deleted their vault · by admin$/);
  });

  it("shows a field only by name, so an unknown key never shows", () => {
    const line = auditLine(
      row({ data: { method: "password", slot: 5, key: "c2VjcmV0" } }),
      names,
    );
    expect(line).toMatch(/Signed in · by admin · method password$/);
  });

  it("names a disconnected app, and counts connections rather than files", () => {
    const removal = auditLine(
      row({
        type: "connector.disconnected",
        subjectId: "u-bob",
        data: { by: "removal", count: 2 },
      }),
      names,
    );
    expect(removal).toMatch(
      /Disconnected an app · by admin · bob · connections 2$/,
    );
    const own = auditLine(
      row({
        type: "connector.disconnected",
        actorId: "u-bob",
        subjectId: "u-bob",
        data: { client: "https://client.example.com/c.json", by: "user" },
      }),
      names,
    );
    expect(own).toMatch(
      /Disconnected an app · by bob · app https:\/\/client\.example\.com\/c\.json$/,
    );
  });

  it("shows the request a recovery's row is about", () => {
    const id = "4b0c2f4e-9c1d-4e55-a6a3-2f0f5d0e7b11";
    const line = auditLine(
      row({
        type: "escrow.released",
        subjectId: "u-bob",
        data: { requestId: id },
      }),
      names,
    );
    expect(line).toMatch(
      new RegExp(
        `Released a share for a recovery · by admin · bob · request ${id}$`,
      ),
    );
  });

  it("never shows an invitation's id, the bearer part of its link", () => {
    const line = auditLine(
      row({
        type: "invite.created",
        subjectId: "invite-bearer-id",
        data: { role: "member" },
      }),
      names,
    );
    expect(line).not.toContain("invite-bearer-id");
    expect(line).toMatch(/Created an invitation · by admin · role member$/);
  });

  it("says the directory added a person, and with which role", () => {
    const line = auditLine(
      row({
        type: "directory.added",
        actorId: null,
        subjectId: "u-bob",
        data: { role: "editor", by: "directory" },
      }),
      names,
    );
    expect(line).toMatch(
      /^#7 · .+ · Added by the directory · bob · role editor · by directory$/,
    );
  });

  it("a skill row shows its name and version, and the notice's line is unchanged", () => {
    const sha256 = "ab".repeat(32);
    const skill = auditLine(
      row({
        type: "skill.approved",
        subjectId: "u-bob",
        data: { name: "grill-me", version: 3, sha256 },
      }),
      names,
    );
    expect(skill).toMatch(
      /Skill approved · by admin · bob · skill grill-me · version 3$/,
    );
    expect(skill).not.toContain(sha256);
    const notice = auditLine(
      row({ type: "assistant.notice", data: { version: "v-abc" } }),
      names,
    );
    expect(notice).toMatch(/Assistant notice agreed · by admin$/);
    const network = auditLine(
      row({
        type: "assistant.network",
        data: {
          destinations: [
            { host: "api.anthropic.com", port: 443, path: "/v1/messages" },
          ],
        },
      }),
      names,
    );
    expect(network).toMatch(/Assistant network record · by admin$/);
    expect(network).not.toContain("anthropic");
  });
});
