import { createHash, randomBytes } from "node:crypto";
import { appendAudit, sql, withSystem } from "@aios/core";
import { z } from "zod";
import type { ServerDeps } from "../deps.js";
import {
  bootstrapDone,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from "./auth.js";

const TOKEN_TTL_MS = 60 * 60_000;

const DEFAULT_ORGANIZATION_NAME = "Organization";

// The deploy-time variables carry only an email and a password.
const DEPLOY_NAMES = {
  name: "Administrator",
  organizationName: DEFAULT_ORGANIZATION_NAME,
};
const DEPLOY_VARIABLES: Record<string, string> = {
  email: "BOOTSTRAP_ADMIN_EMAIL",
  password: "BOOTSTRAP_ADMIN_PASSWORD",
};

const MESSAGES = {
  DONE: "Bootstrap is already complete",
  BAD_TOKEN: "The bootstrap token is not valid",
  EXPIRED: "The bootstrap token has expired",
  INVALID: "Bootstrap input is not valid",
} as const;

export class BootstrapError extends Error {
  /** For `INVALID`, the field or variable that failed; never its value. */
  constructor(
    readonly code: keyof typeof MESSAGES,
    readonly field?: string,
  ) {
    super(field === undefined ? MESSAGES[code] : `${MESSAGES[code]}: ${field}`);
  }
}

type Admin = {
  email: string;
  password: string;
  name: string;
  organizationName: string;
};

const hashOf = (token: string) =>
  createHash("sha256").update(token).digest("hex");

/** The first field that fails, or undefined. */
function invalidField(admin: Admin): keyof Admin | undefined {
  if (!z.email().safeParse(admin.email.toLowerCase()).success) return "email";
  const { length } = admin.password;
  if (length < MIN_PASSWORD_LENGTH || length > MAX_PASSWORD_LENGTH) {
    return "password";
  }
  if (admin.name.trim() === "") return "name";
  if (admin.organizationName.trim() === "") return "organizationName";
  return undefined;
}

/**
 * Runs at start-up. Returns a token for the caller to print once, or none when
 * bootstrap is complete, was just finished, or cannot go on.
 */
export async function prepareBootstrap(
  deps: ServerDeps,
): Promise<{ token?: string }> {
  if (await bootstrapDone(deps.db)) {
    if (deps.config.bootstrap !== undefined) {
      deps.log(
        "warning: bootstrap is complete; unset BOOTSTRAP_ADMIN_PASSWORD and BOOTSTRAP_ADMIN_EMAIL",
      );
    }
    return {};
  }

  const state = await withSystem(deps.db, (trx) =>
    sql<{ claimed: boolean }>`
      select claimed_at is not null as claimed from app.bootstrap_state where id = 1`.execute(
      trx,
    ),
  );
  if (state.rows[0]?.claimed) {
    const users = await (await deps.auth.$context).adapter.count({
      model: "user",
    });
    if (users > 0) {
      await recover(deps);
      return {};
    }
    // shortcut: assumes one server process; two starting in the seconds between
    // claim and user creation could each bootstrap. Upgrade with a second replica.
    await withSystem(deps.db, (trx) =>
      sql`
        update app.bootstrap_state set claimed_at = null
        where id = 1 and completed_at is null`.execute(trx),
    );
    deps.log("warning: cleared an unfinished bootstrap claim");
  }

  const deploy =
    deps.config.bootstrap === undefined
      ? undefined
      : { ...deps.config.bootstrap, ...DEPLOY_NAMES };
  if (deploy !== undefined) {
    const field = invalidField(deploy);
    if (field !== undefined) {
      throw new BootstrapError("INVALID", DEPLOY_VARIABLES[field] ?? field);
    }
  }

  const token = randomBytes(32).toString("base64url");
  const issued = await withSystem(deps.db, (trx) =>
    sql`
      update app.bootstrap_state
      set token_hash = ${hashOf(token)},
        token_expires_at = ${new Date(deps.now() + TOKEN_TTL_MS)}
      where id = 1 and completed_at is null and claimed_at is null
      returning 1`.execute(trx),
  );
  if (issued.rows.length === 0) return {};
  if (deploy === undefined) return { token };

  await claim(deps, token);
  const userId = await act(deps, deploy, true);
  await finish(deps, userId, { method: "deploy" });
  return {};
}

/** Claim, act, finish: Better Auth cannot run inside an application transaction. */
export async function completeWithToken(
  deps: ServerDeps,
  input: Admin & { token: string },
): Promise<void> {
  const { token, ...admin } = input;
  // Before the claim, so a bad form does not use up the token.
  const field = invalidField(admin);
  if (field !== undefined) throw new BootstrapError("INVALID", field);
  await claim(deps, token);
  const userId = await act(deps, admin, false);
  await finish(deps, userId, { method: "token" });
}

async function claim(deps: ServerDeps, token: string): Promise<void> {
  const tokenHash = hashOf(token);
  const now = new Date(deps.now());
  // One atomic statement, so of two concurrent claims only one gets the row.
  const claimed = await withSystem(deps.db, (trx) =>
    sql`
      update app.bootstrap_state set claimed_at = now(), token_hash = null
      where id = 1 and completed_at is null and claimed_at is null
        and token_hash = ${tokenHash} and token_expires_at > ${now}
      returning 1`.execute(trx),
  );
  if (claimed.rows.length > 0) return;
  const r = await withSystem(deps.db, (trx) =>
    sql<{ done: boolean; expired: boolean }>`
      select completed_at is not null as done,
        coalesce(token_hash = ${tokenHash} and token_expires_at <= ${now}, false) as expired
      from app.bootstrap_state where id = 1`.execute(trx),
  );
  const row = r.rows[0];
  throw new BootstrapError(
    row?.done ? "DONE" : row?.expired ? "EXPIRED" : "BAD_TOKEN",
  );
}

/** Creates the administrator and the organization it owns. Returns the user's id. */
async function act(
  deps: ServerDeps,
  admin: Admin,
  mustChangePassword: boolean,
): Promise<string> {
  const { user } = await deps.auth.api.createUser({
    body: {
      email: admin.email,
      password: admin.password,
      name: admin.name,
      role: "admin",
      data: { mustChangePassword },
    },
  });
  await createOrganizationFor(deps, user.id, admin.organizationName);
  return user.id;
}

function createOrganizationFor(
  deps: ServerDeps,
  userId: string,
  name: string,
): Promise<unknown> {
  // With userId and no session, Better Auth skips allowUserToCreateOrganization
  // and makes that user the owner. Only bootstrap may call it so.
  return deps.auth.api.createOrganization({
    body: { name, slug: slugOf(name), userId },
  });
}

/** Sets completed_at and appends the audit row in one transaction, retried once. */
async function finish(
  deps: ServerDeps,
  userId: string,
  data: Record<string, unknown>,
): Promise<void> {
  const once = async () => {
    let line: string | undefined;
    await withSystem(deps.db, async (trx) => {
      const done = await sql`
        update app.bootstrap_state set completed_at = now()
        where id = 1 and completed_at is null returning 1`.execute(trx);
      if (done.rows.length === 0) throw new BootstrapError("DONE");
      await appendAudit(
        trx,
        { type: "bootstrap.completed", subjectId: userId, data },
        (l) => {
          line = l;
        },
      );
    });
    // After commit, as the audit sink does.
    if (line !== undefined) deps.log(line);
  };
  try {
    await once();
  } catch (e) {
    // The name only: a message could carry values. Start-up recovery covers a second failure.
    deps.log(
      `warning: finishing bootstrap failed (${e instanceof Error ? e.name : "unknown"}); retrying once`,
    );
    await once();
  }
}

/**
 * Claimed, not completed, and users exist: a crash after the user was created.
 * Finishes for the oldest global admin, creating no user and no token.
 */
async function recover(deps: ServerDeps): Promise<void> {
  const { adapter } = await deps.auth.$context;
  const users = await adapter.findMany<{ id: string; role: string | null }>({
    model: "user",
    sortBy: { field: "createdAt", direction: "asc" },
  });
  const admin = users.find((u) => (u.role ?? "").split(",").includes("admin"));
  if (admin === undefined) {
    deps.log(
      "warning: bootstrap was interrupted and no user has the admin role; it cannot be finished",
    );
    return;
  }

  const [org] = await adapter.findMany<{ id: string }>({
    model: "organization",
    sortBy: { field: "createdAt", direction: "asc" },
    limit: 1,
  });
  if (org === undefined) {
    await createOrganizationFor(deps, admin.id, DEFAULT_ORGANIZATION_NAME);
  } else {
    const members = await adapter.findMany<{ userId: string; role: string }>({
      model: "member",
      where: [{ field: "organizationId", value: org.id }],
    });
    const owners = members.filter((m) => m.role.split(",").includes("owner"));
    if (owners.length === 0 && !members.some((m) => m.userId === admin.id)) {
      await deps.auth.api.addMember({
        body: { userId: admin.id, role: "owner", organizationId: org.id },
      });
    } else if (
      owners.length === 0 ||
      owners.some((o) => o.userId !== admin.id)
    ) {
      // Someone else may hold the deployment's only organization: do not hand it over.
      deps.log(
        "warning: bootstrap was interrupted and the organization is not owned by the administrator alone; it cannot be finished",
      );
      return;
    }
  }

  await finish(deps, admin.id, { recovered: true });
  deps.log("warning: finished an interrupted bootstrap");
}

function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "organization" : slug;
}
