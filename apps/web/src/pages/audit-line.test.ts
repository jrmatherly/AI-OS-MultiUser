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

  it("a budget row shows its label and whose it is, and no amount", () => {
    const lines = [
      auditLine(
        row({
          type: "budget.limit",
          subjectId: "u-bob",
          data: { before: 5_000_000, after: 7_000_000 },
        }),
        names,
      ),
      auditLine(
        row({
          type: "budget.default",
          data: { before: null, after: 3_000_000 },
        }),
        names,
      ),
      auditLine(
        row({
          type: "budget.reached",
          actorId: "u-bob",
          subjectId: "u-bob",
          data: { month: "2026-12", limit: 10_000_000, spent: 12_000_000 },
        }),
        names,
      ),
      auditLine(
        row({
          type: "budget.price",
          data: {
            model: "claude-sonnet-5-5",
            input: 2_000_000,
            output: 10_000_000,
            cacheRead: 100_000,
            cacheWrite5m: 2_500_000,
            cacheWrite1h: 4_000_000,
          },
        }),
        names,
      ),
    ];
    expect(lines[0]).toMatch(/Spending limit set · by admin · bob$/);
    expect(lines[1]).toMatch(/Default spending limit set · by admin$/);
    expect(lines[2]).toMatch(/Spending limit reached · by bob$/);
    expect(lines[3]).toMatch(/Model price set · by admin$/);
    for (const line of lines) {
      expect(line).not.toMatch(/000|2026-12 ·|sonnet/);
    }
  });

  it("names the Automation folder turned on and off", () => {
    const said = (type: string) =>
      auditLine(row({ type, actorId: "u-bob" }), names);
    expect(said("personal.folder-on")).toMatch(
      /Turned on their Automation folder · by bob$/,
    );
    expect(said("personal.folder-off")).toMatch(
      /Turned off their Automation folder · by bob$/,
    );
  });

  it("names what happened to a schedule", () => {
    const said = (type: string, data = {}) =>
      auditLine(row({ type, actorId: "u-bob", data }), names);
    const schedule = "11111111-1111-4111-8111-111111111111";
    expect(said("schedule.created", { schedule })).toMatch(
      /Schedule created · by bob$/,
    );
    expect(said("schedule.changed", { schedule })).toMatch(
      /Schedule changed · by bob$/,
    );
    expect(said("schedule.deleted", { schedule })).toMatch(
      /Schedule deleted · by bob$/,
    );
    expect(said("schedule.run")).toMatch(/Scheduled run ended · by bob$/);
    expect(said("schedule.settings")).toMatch(
      /Schedule settings changed · by bob$/,
    );
  });
});
