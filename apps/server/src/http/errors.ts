import {
  BudgetInputError,
  DecryptError,
  EscrowNotAllowedError,
  EscrowRequestClosedError,
  EscrowTooManyRequestsError,
  ExportTooLargeError,
  FolderOffError,
  ForbiddenError,
  ImportTooLargeError,
  InvalidArchiveError,
  InvalidPathError,
  LockedError,
  NotConfiguredError,
  NoteExistsError,
  type NoteView,
  NotFoundError,
  NotWaitingError,
  NoUserKeyError,
  PathTakenError,
  PersonalBusyError,
  PurgeNotAllowedError,
  RecoveryProofError,
  RecoveryUsedError,
  ScheduleBusyError,
  ScheduleInputError,
  SkillInputError,
  StaleRevisionError,
  StaleSettingsError,
  StillAMemberError,
  TooLargeError,
  TooManySchedulesError,
  VaultExistsError,
  VaultFullError,
  VaultMissingError,
  VaultStaleError,
  WrongKeyError,
} from "@aios/core";
import { isAPIError } from "better-auth/api";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import { BootstrapError } from "../auth/bootstrap.js";
import { InviteError } from "../auth/invites.js";
import { MembershipError } from "../auth/membership.js";
import { ProviderError } from "../auth/providers.js";

/** `current` is the note as it stands, on STALE_REVISION only, and a vault note's revision number alone. `committed` is how many files an import saved before it failed. `field` names the input that was refused, and `count` how many people a provider's removal would lock out. `state` says why no scheduled run may start. */
export type ErrorBody = {
  error: {
    code: string;
    message: string;
    field?: string;
    count?: number;
    state?: "stopped" | "no-limit";
  };
  current?: NoteView | { revision: number };
  committed?: number;
};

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

/** An import batch failed after earlier batches saved `committed` files. It answers as its cause does. */
export class PartialImportError extends Error {
  constructor(
    readonly cause: unknown,
    readonly committed: number,
  ) {
    super("An import stopped part way");
    this.name = cause instanceof Error ? cause.name : "Error";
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

const PROVIDER: Record<ProviderError["code"], [ContentfulStatusCode, string]> =
  {
    INVALID: [400, "The provider's settings are not valid"],
    ID_TAKEN: [409, "Another provider has this id"],
    // The same body as an unknown route's.
    NOT_FOUND: [404, "Not found"],
    IN_USE: [
      409,
      "People sign in through this provider, so its entity ID and sign-in URL cannot change",
    ],
    ONLY_WAY_IN: [
      409,
      "Owners or administrators sign in only through this provider",
    ],
  };

const BOOTSTRAP_STATUS: Record<BootstrapError["code"], ContentfulStatusCode> = {
  DONE: 409,
  BAD_TOKEN: 403,
  EXPIRED: 403,
  INVALID: 400,
};

// NOT_FOUND's body is the same as an unknown route's, so a hidden note looks like no note.
// DecryptError's message is fixed and carries nothing of the ciphertext or the key.
const NOTE_ERRORS: [
  abstract new (...args: never[]) => Error,
  ContentfulStatusCode,
  string,
][] = [
  [NotFoundError, 404, "NOT_FOUND"],
  [ForbiddenError, 403, "FORBIDDEN"],
  [StaleRevisionError, 409, "STALE_REVISION"],
  [TooLargeError, 413, "NOTE_TOO_LARGE"],
  [PathTakenError, 409, "PATH_TAKEN"],
  [InvalidPathError, 400, "INVALID_PATH"],
  [LockedError, 423, "PERSONAL_LOCKED"],
  [NotConfiguredError, 409, "PERSONAL_NOT_CONFIGURED"],
  [NoUserKeyError, 409, "PERSONAL_NOT_CONFIGURED"],
  [WrongKeyError, 401, "WRONG_KEY"],
  [PersonalBusyError, 409, "PERSONAL_BUSY"],
  [DecryptError, 500, "DECRYPT_FAILED"],
  [RecoveryProofError, 401, "RECOVERY_INVALID"],
  [RecoveryUsedError, 409, "RECOVERY_USED"],
  [PurgeNotAllowedError, 404, "NOT_FOUND"],
  [StillAMemberError, 409, "STILL_A_MEMBER"],
  [ImportTooLargeError, 413, "IMPORT_TOO_LARGE"],
  [InvalidArchiveError, 400, "INVALID_ARCHIVE"],
  [ExportTooLargeError, 413, "EXPORT_TOO_LARGE"],
  [EscrowTooManyRequestsError, 429, "TOO_MANY_REQUESTS"],
  [VaultExistsError, 409, "VAULT_EXISTS"],
  [VaultMissingError, 409, "VAULT_MISSING"],
  [VaultFullError, 409, "VAULT_FULL"],
  [FolderOffError, 409, "FOLDER_OFF"],
  [NoteExistsError, 409, "NOTE_EXISTS"],
  [VaultStaleError, 409, "STALE_REVISION"],
  [BudgetInputError, 400, "INVALID_INPUT"],
  [TooManySchedulesError, 409, "TOO_MANY_SCHEDULES"],
  [ScheduleBusyError, 409, "SCHEDULE_BUSY"],
  [NotWaitingError, 409, "NOT_WAITING"],
  [StaleSettingsError, 409, "SETTINGS_CHANGED"],
];

// Answered as an unknown route is, so a refusal says nothing of why.
const ESCROW_HIDDEN = [EscrowNotAllowedError, EscrowRequestClosedError];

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
  if (e instanceof PartialImportError) {
    const [status, b] = toErrorBody(e.cause);
    return [status, { ...b, committed: e.committed }];
  }
  if (e instanceof HttpError) return [e.status, body(e.code, e.message)];
  if (e instanceof InviteError) {
    return [INVITE_STATUS[e.code], body(e.code, e.message)];
  }
  if (e instanceof MembershipError) {
    const [status, message] = MEMBERSHIP[e.code];
    return [status, body(e.code, message)];
  }
  if (e instanceof ProviderError) {
    const [status, message] = PROVIDER[e.code];
    const { field, count } = e;
    return [
      status,
      {
        error: {
          ...body(e.code, message).error,
          ...(field !== undefined && { field }),
          ...(count !== undefined && { count }),
        },
      },
    ];
  }
  if (e instanceof SkillInputError) {
    return [
      400,
      { error: { ...body("SKILL_INVALID", e.message).error, field: e.field } },
    ];
  }
  if (e instanceof ScheduleInputError) {
    return [
      400,
      { error: { ...body("INVALID_INPUT", e.message).error, field: e.field } },
    ];
  }
  if (e instanceof BootstrapError) {
    return [BOOTSTRAP_STATUS[e.code], body(e.code, e.message)];
  }
  if (ESCROW_HIDDEN.some((type) => e instanceof type)) {
    return [404, body("NOT_FOUND", "Not found")];
  }
  // The note errors' messages are fixed in core and carry no database text.
  const note = NOTE_ERRORS.find(([type]) => e instanceof type);
  if (note !== undefined && e instanceof Error) {
    const [, status, code] = note;
    return [
      status,
      e instanceof StaleRevisionError
        ? { ...body(code, e.message), current: e.current }
        : e instanceof VaultStaleError
          ? { ...body(code, e.message), current: { revision: e.current } }
          : body(code, e.message),
    ];
  }
  if (isAPIError(e)) {
    const known = BETTER_AUTH[String(e.body?.code)];
    if (known !== undefined) return [known[0], body(known[1], known[2])];
  }
  return [500, INTERNAL];
}
