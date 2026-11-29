import { createHash, randomBytes } from "node:crypto";
import { appendAudit, sql, withSystem } from "@aios/core";
import type { ServerDeps } from "../deps.js";

const TOKEN_TTL_MS = 60 * 60_000;

// The deploy-time variables carry only an email and a password.
const DEPLOY_NAMES = {
  name: "Administrator",
  organizationName: "Organization",
};

const MESSAGES = {
  DONE: "Bootstrap is already complete",
  BAD_TOKEN: "The bootstrap token is not valid",
  EXPIRED: "The bootstrap token has expired",
} as const;

export class BootstrapError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) {
    super(MESSAGES[code]);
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

/**
 * Runs at start-up. Returns a token for the caller to print once, or none when
 * bootstrap is complete or the deploy-time variables just completed it.
 */
export async function prepareBootstrap(
  deps: ServerDeps,
): Promise<{ token?: string }> {
  const state = await withSystem(deps.db, (trx) =>
    sql<{ done: boolean; claimed: boolean }>`
      select completed_at is not null as done, claimed_at is not null as claimed
      from app.bootstrap_state where id = 1`.execute(trx),
  );
  const row = state.rows[0];
  if (row === undefined) throw new Error("bootstrap: no state row");

  if (row.done) {
    if (deps.config.bootstrap !== undefined) {
      deps.log(
        "warning: bootstrap is complete; unset BOOTSTRAP_ADMIN_PASSWORD and BOOTSTRAP_ADMIN_EMAIL",
      );
    }
    return {};
  }

  if (row.claimed) {
    const users = await (await deps.auth.$context).adapter.count({
      model: "user",
    });
    if (users > 0) {
      deps.log(
        "warning: bootstrap was claimed and a user exists, but it never completed",
      );
      return {};
    }
    // A crash between claim and createUser left nothing behind but the claim.
    await withSystem(deps.db, (trx) =>
      sql`
        update app.bootstrap_state set claimed_at = null
        where id = 1 and completed_at is null`.execute(trx),
    );
    deps.log("warning: cleared an unfinished bootstrap claim");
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

  const deploy = deps.config.bootstrap;
  if (deploy === undefined) return { token };
  await complete(deps, token, { ...deploy, ...DEPLOY_NAMES }, true);
  return {};
}

export function completeWithToken(
  deps: ServerDeps,
  input: Admin & { token: string },
): Promise<void> {
  const { token, ...admin } = input;
  return complete(deps, token, admin, false);
}

/** Claim, act, complete: Better Auth cannot run inside an application transaction. */
async function complete(
  deps: ServerDeps,
  token: string,
  admin: Admin,
  mustChangePassword: boolean,
): Promise<void> {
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
  if (claimed.rows.length === 0) {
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

  const { api } = deps.auth;
  const { user } = await api.createUser({
    body: {
      email: admin.email,
      password: admin.password,
      name: admin.name,
      role: "admin",
      data: { mustChangePassword },
    },
  });
  const signedIn = await api.signInEmail({
    body: { email: admin.email, password: admin.password },
    returnHeaders: true,
  });
  const cookie = signedIn.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  // The session's creator becomes the organization's owner.
  await api.createOrganization({
    body: {
      name: admin.organizationName,
      slug: slugOf(admin.organizationName),
    },
    headers: new Headers({ cookie }),
  });

  let line: string | undefined;
  await withSystem(deps.db, async (trx) => {
    const done = await sql`
      update app.bootstrap_state set completed_at = now()
      where id = 1 and completed_at is null returning 1`.execute(trx);
    if (done.rows.length === 0) throw new BootstrapError("DONE");
    await appendAudit(
      trx,
      {
        type: "bootstrap.completed",
        subjectId: user.id,
        data: { method: mustChangePassword ? "deploy" : "token" },
      },
      (l) => {
        line = l;
      },
    );
  });
  // After commit, as the audit sink does.
  if (line !== undefined) deps.log(line);
}

function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "organization" : slug;
}
