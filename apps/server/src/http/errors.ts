import { isAPIError } from "better-auth/api";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import { BootstrapError } from "../auth/bootstrap.js";
import { InviteError } from "../auth/invites.js";
import { MembershipError } from "../auth/membership.js";

export type ErrorBody = { error: { code: string; message: string } };

/** An error whose code and message are fixed, so they may reach the client. */
export class HttpError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The JSON body, or 400 naming the fields that failed, never their values. */
export async function readBody<T>(
  c: { req: { json(): Promise<unknown> } },
  schema: z.ZodType<T>,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError(400, "INVALID_INPUT", "The body is not JSON");
  }
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const fields = [
    ...new Set(r.error.issues.map((i) => String(i.path[0] ?? "body"))),
  ];
  throw new HttpError(
    400,
    "INVALID_INPUT",
    `The input is not valid: ${fields.join(", ")}`,
  );
}

export const INTERNAL: ErrorBody = {
  error: { code: "INTERNAL", message: "Something went wrong" },
};

const INVITE_STATUS: Record<InviteError["code"], ContentfulStatusCode> = {
  INVALID: 404,
  FORBIDDEN: 403,
  WEAK_PASSWORD: 400,
  INVALID_INPUT: 400,
};

const MEMBERSHIP: Record<
  MembershipError["code"],
  [ContentfulStatusCode, string]
> = {
  FORBIDDEN: [403, "Not allowed"],
  NOT_FOUND: [404, "No such member"],
  LAST_OWNER: [409, "The last owner cannot be removed"],
};

const BOOTSTRAP_STATUS: Record<BootstrapError["code"], ContentfulStatusCode> = {
  DONE: 409,
  BAD_TOKEN: 403,
  EXPIRED: 403,
  INVALID: 400,
};

/** The Better Auth refusals a wrapper can pass on. Their messages are ours. */
const BETTER_AUTH: Record<string, [ContentfulStatusCode, string, string]> = {
  // Also what a retry answers when createInvite failed after Better Auth made the invitation.
  USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION: [
    409,
    "ALREADY_INVITED",
    "This address already has an invitation. Cancel it and invite again for a new link.",
  ],
  USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION: [
    409,
    "ALREADY_MEMBER",
    "This address already belongs to a member",
  ],
  TEAM_NOT_FOUND: [400, "TEAM_NOT_FOUND", "No such team"],
  YOU_ARE_NOT_ALLOWED_TO_INVITE_USER_WITH_THIS_ROLE: [
    403,
    "ROLE_NOT_ALLOWED",
    "You may not invite someone with this role",
  ],
};

/**
 * Only known errors pass their code and message on. Anything else, a database
 * error from acceptInviteWithPassword included, is INTERNAL with a fixed message.
 */
export function toErrorBody(e: unknown): [ContentfulStatusCode, ErrorBody] {
  const body = (code: string, message: string): ErrorBody => ({
    error: { code, message },
  });
  if (e instanceof HttpError) return [e.status, body(e.code, e.message)];
  if (e instanceof InviteError) {
    return [INVITE_STATUS[e.code], body(e.code, e.message)];
  }
  if (e instanceof MembershipError) {
    const [status, message] = MEMBERSHIP[e.code];
    return [status, body(e.code, message)];
  }
  if (e instanceof BootstrapError) {
    return [BOOTSTRAP_STATUS[e.code], body(e.code, e.message)];
  }
  if (isAPIError(e)) {
    const known = BETTER_AUTH[String(e.body?.code)];
    if (known !== undefined) return [known[0], body(known[1], known[2])];
  }
  return [500, INTERNAL];
}
