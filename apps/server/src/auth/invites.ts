import { type Actor, inviteRef } from "@aios/core";
import type { ServerDeps } from "../deps.js";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "./auth.js";

const MESSAGES = {
  INVALID: "The invitation is not valid",
  FORBIDDEN: "Not allowed",
  WEAK_PASSWORD: `The password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`,
  INVALID_INPUT: "Invitation input is not valid",
} as const;

export class InviteError extends Error {
  /** For `WEAK_PASSWORD` and `INVALID_INPUT`, the field that failed; never its value. */
  constructor(
    readonly code: keyof typeof MESSAGES,
    readonly field?: string,
  ) {
    super(field === undefined ? MESSAGES[code] : `${MESSAGES[code]}: ${field}`);
  }
}

const INVITE_ROLES = ["member", "editor", "admin"] as const;

const MAIL_ERROR = "The invitation email could not be sent";

type Invitation = {
  id: string;
  email: string;
  role: string;
  organizationId: string;
  status: string;
  expiresAt: Date;
  teamId?: string | null;
  mailed: boolean | null;
};

const adapterOf = async (deps: ServerDeps) =>
  (await deps.auth.$context).adapter;

/** Pending and unexpired, or null. */
async function pendingInvitation(
  deps: ServerDeps,
  id: string,
): Promise<Invitation | null> {
  const inv = await (await adapterOf(deps)).findOne<Invitation>({
    model: "invitation",
    where: [{ field: "id", value: id }],
  });
  // The real clock, as Better Auth's acceptInvitation uses.
  return inv?.status === "pending" && inv.expiresAt > new Date() ? inv : null;
}

/** No email: a row with `teamId` is read by that team, and keys are limited there. */
const auditData = (role: string, teamId?: string | null) =>
  teamId ? { teamId, role } : { role };

export async function createInvite(
  deps: ServerDeps,
  caller: { actor: Actor; headers: Headers },
  input: {
    email: string;
    role: (typeof INVITE_ROLES)[number];
    teamId?: string;
  },
): Promise<{ id: string; link: string; mailed: boolean; mailError?: string }> {
  const { orgRole } = caller.actor;
  if (orgRole !== "owner" && orgRole !== "admin") {
    throw new InviteError("FORBIDDEN");
  }
  if (!INVITE_ROLES.includes(input.role)) {
    throw new InviteError("INVALID_INPUT", "role");
  }
  // Better Auth checks the caller's permission again.
  const invitation = await deps.auth.api.createInvitation({
    body: {
      email: input.email,
      role: input.role,
      ...(input.teamId !== undefined && { teamId: input.teamId }),
    },
    headers: caller.headers,
  });
  const { id } = invitation;
  // Before the link leaves, so none goes out unaudited.
  await deps.audit({
    type: "invite.created",
    actorId: caller.actor.userId,
    subjectId: inviteRef(id),
    data: auditData(input.role, input.teamId),
  });
  const link = `${deps.config.publicUrl}/invite/${id}`;
  if (deps.mail === undefined) return { id, link, mailed: false };
  try {
    await deps.mail.send({
      to: invitation.email,
      subject: "You have been invited",
      text: `You have been invited to join. Open this link to choose a password:\n\n${link}\n\nIt expires in seven days.`,
    });
  } catch {
    return { id, link, mailed: false, mailError: MAIL_ERROR };
  }
  await (await adapterOf(deps)).update({
    model: "invitation",
    where: [{ field: "id", value: id }],
    update: { mailed: true },
  });
  return { id, link, mailed: true };
}

export async function readInvite(
  deps: ServerDeps,
  id: string,
): Promise<{ email: string; organizationName: string } | null> {
  const inv = await pendingInvitation(deps, id);
  if (inv === null) return null;
  const org = await (await adapterOf(deps)).findOne<{ name: string }>({
    model: "organization",
    where: [{ field: "id", value: inv.organizationId }],
  });
  return org === null ? null : { email: inv.email, organizationName: org.name };
}

/** One `set-cookie` per cookie name, later lists winning. */
function mergeSetCookies(...lists: Headers[]): Headers {
  const byName = new Map<string, string>();
  for (const h of lists) {
    for (const c of h.getSetCookie()) byName.set(c.slice(0, c.indexOf("=")), c);
  }
  const out = new Headers();
  for (const c of byName.values()) out.append("set-cookie", c);
  return out;
}

const requestCookie = (setCookies: Headers) =>
  new Headers({
    cookie: setCookies
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; "),
  });

/**
 * Creates the invited account, signs it in and accepts. Returns the session's
 * `set-cookie` headers. Refused input creates nothing and leaves the link usable.
 */
export async function acceptInviteWithPassword(
  deps: ServerDeps,
  input: { id: string; name: string; password: string },
): Promise<Headers> {
  // signInEmail is refused then; such people join through their identity provider.
  if (!deps.config.passwordLogin) throw new InviteError("FORBIDDEN");
  const { password } = input;
  if (
    password.length < MIN_PASSWORD_LENGTH ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    throw new InviteError("WEAK_PASSWORD", "password");
  }
  const name = input.name.trim();
  if (name === "") throw new InviteError("INVALID_INPUT", "name");

  const invitation = await pendingInvitation(deps, input.id);
  if (invitation === null) throw new InviteError("INVALID");
  const { email } = invitation;
  // The cleanup below deletes by the id createUser returns, so it can only ever
  // remove the account made here; an existing one is never touched.
  const adapter = await adapterOf(deps);
  const emailTaken = async () =>
    (await adapter.count({
      model: "user",
      where: [{ field: "email", value: email }],
    })) > 0;
  if (await emailTaken()) throw new InviteError("INVALID");

  let user: { id: string };
  try {
    ({ user } = await deps.auth.api.createUser({
      body: {
        email,
        password,
        name,
        data: { emailVerified: invitation.mailed === true },
      },
    }));
  } catch (e) {
    // A concurrent accept of the same link won; its error names the constraint.
    if (await emailTaken()) throw new InviteError("INVALID");
    throw e;
  }
  let accepted = false;
  try {
    const signedIn = await deps.auth.api.signInEmail({
      body: { email, password },
      returnHeaders: true,
    });
    const acceptedCall = await deps.auth.api.acceptInvitation({
      body: { invitationId: invitation.id },
      headers: requestCookie(signedIn.headers),
      returnHeaders: true,
    });
    accepted = true;
    await deps.audit({
      type: "invite.accepted",
      actorId: user.id,
      subjectId: inviteRef(invitation.id),
      data: auditData(invitation.role, invitation.teamId),
    });
    return mergeSetCookies(signedIn.headers, acceptedCall.headers);
  } catch (e) {
    // Its sessions, accounts, member and team rows go with it.
    await cleanUp(deps, async () =>
      (await deps.auth.$context).internalAdapter.deleteUser(user.id),
    );
    if (accepted) {
      await cleanUp(deps, () =>
        adapter.update({
          model: "invitation",
          where: [
            { field: "id", value: invitation.id },
            { field: "status", value: "accepted" },
          ],
          update: { status: "pending" },
        }),
      );
    }
    throw e;
  }
}

/** Runs one cleanup step; a failure is logged by name and never replaces the caller's error. */
async function cleanUp(
  deps: ServerDeps,
  step: () => Promise<unknown>,
): Promise<void> {
  try {
    await step();
  } catch (c) {
    deps.log(
      `warning: invitation cleanup failed: ${c instanceof Error ? c.name : "unknown error"}`,
    );
  }
}
