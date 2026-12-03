import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "@aios/core";
import {
  expireInvitation,
  type Kit,
  makeKit,
  openMigrated,
  schemaConfig,
} from "@aios/server/testing";

export type Who = keyof Kit["users"];

export type SeedInfo = {
  users: Record<Who, { email: string; password: string }>;
  teams: { t1: string; t2: string };
  inviteLink: string;
  expiredInviteLink: string;
  usedInviteLink: string;
  /** Read-only for the tests: one org note and one t1 note, both by alice. */
  orgNoteId: string;
  t1NoteId: string;
  /** For the bootstrap server, which starts on an empty database. */
  bootstrapAdmin: { email: string; password: string };
  /** On the escrow server's seed only. */
  escrow?: EscrowSeed;
};

export type Custodian = "alice" | "bob" | "carol";

export type EscrowSeed = {
  /** Each custodian's id and the fixed code their key was derived from. */
  custodians: Record<Custodian, { id: string; code: string }>;
  /** RECOVERY_CUSTODIANS: `<userId>:<fingerprint>` of each key. */
  named: string[];
  /** Members whose personal space was set up before escrow, so they hold no shares. */
  unshared: { email: string; password: string; passphrase: string }[];
};

/** A pre-registered client the e2e servers start with disabled. */
export const RETIRED_CLIENT = "e2e-retired";

export const BOOTSTRAP_ADMIN = {
  email: "first-admin@example.com",
  password: "deploy-time-password-1",
};

async function note(kit: Kit, target: object, path: string): Promise<string> {
  const r = await kit.request(kit.users.alice, "POST", "/api/notes", {
    ...target,
    path,
    title: `Seeded ${path}`,
    body: `Seeded text for ${path}.`,
  });
  if (r.status !== 201) throw new Error(`seed: note failed: ${r.status}`);
  return ((await r.json()) as { id: string }).id;
}

async function invite(
  kit: Kit,
  email: string,
): Promise<{ id: string; link: string }> {
  const r = await kit.request(kit.users.admin, "POST", "/api/admin/invites", {
    email,
    role: "member",
  });
  if (r.status !== 201) throw new Error(`seed: invite failed: ${r.status}`);
  return (await r.json()) as { id: string; link: string };
}

/**
 * The kit's users, teams, two notes and three invitations, and `dir/seed.json`.
 * In `database` when given, else in a PGlite database at `dir/db`. `more` adds
 * to the seed, as `escrowSeed` in escrow-seed.ts does.
 */
export async function seed(
  dir: string,
  database?: Pick<
    Config,
    "engine" | "databaseUrl" | "authDatabaseUrl" | "migrateDatabaseUrl"
  >,
  more?: (kit: Kit) => Promise<Partial<SeedInfo>>,
): Promise<SeedInfo> {
  const ctx = await openMigrated({
    ...schemaConfig,
    ...(database ?? { pgliteDir: join(dir, "db") }),
  });
  const kit = await makeKit(ctx);
  try {
    // As an earlier AUTH_OAUTH_CLIENTS left it. The servers' list no longer
    // names it, so their start-up disables it.
    await (await kit.auth.$context).adapter.create({
      model: "oauthClient",
      data: {
        clientId: RETIRED_CLIENT,
        name: "Retired App",
        redirectUris: ["http://127.0.0.1/callback"],
        disabled: false,
        tokenEndpointAuthMethod: "none",
        applicationType: "native",
        requirePKCE: true,
        grantTypes: ["authorization_code", "refresh_token"],
        responseTypes: ["code"],
        scopes: ["notes:org:read"],
        metadata: { seeded: true },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    const valid = await invite(kit, "invitee@example.com");
    const expired = await invite(kit, "late@example.com");
    await expireInvitation(kit, expired.id);
    const used = await invite(kit, "early@example.com");
    const accepted = await kit.request(null, "POST", `/api/invite/${used.id}`, {
      name: "Early",
      password: "early-secret-12",
    });
    if (accepted.status !== 200) {
      throw new Error(`seed: accept failed: ${accepted.status}`);
    }

    const users = Object.fromEntries(
      Object.entries(kit.users).map(([who, u]) => [
        who,
        { email: u.email, password: u.password },
      ]),
    ) as SeedInfo["users"];
    const info: SeedInfo = {
      users,
      teams: kit.teams,
      inviteLink: valid.link,
      expiredInviteLink: expired.link,
      usedInviteLink: used.link,
      orgNoteId: await note(kit, { scope: "org" }, "seeded/org.md"),
      t1NoteId: await note(
        kit,
        { scope: "team", teamId: kit.teams.t1 },
        "seeded/t1.md",
      ),
      bootstrapAdmin: BOOTSTRAP_ADMIN,
      ...(await more?.(kit)),
    };
    await writeFile(join(dir, "seed.json"), JSON.stringify(info, null, 2));
    return info;
  } finally {
    kit.unlock.stop();
    await ctx.db.close();
  }
}
