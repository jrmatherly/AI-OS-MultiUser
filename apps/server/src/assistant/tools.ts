import {
  type Actor,
  createNote,
  FolderOffError,
  getNote,
  type HeldKey,
  LockedError,
  listNotes,
  lockPersonalSpace,
  NotFoundError,
  searchPersonal,
  serverFolderKey,
  type Target,
  type Tx,
  updateNote,
  withUser,
} from "@aios/core";
import {
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import type { CallToolResult as SdkCallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  MAX_LIST,
  MAX_READ_CHARS,
  type NoteTool,
  noteTool,
  page,
  READ_SCOPE,
  readInput,
  readTools,
  staleRefusal,
  UNTRUSTED_NOTE,
  updateInput,
  WRITE_SCOPE,
  writeTools,
  written,
} from "../connector/tools.js";
import type { ServerDeps } from "../deps.js";
import { text, title, UUID } from "../http/routes/notes.js";
import { callerOf } from "../http/routes/personal.js";

export type ToolKind =
  | "shared-read"
  | "personal-read"
  | "shared-write"
  | "personal-write";

export const TOOLS = {
  list_notes: "shared-read",
  read_note: "shared-read",
  search_notes: "shared-read",
  create_note: "shared-write",
  update_note: "shared-write",
  list_personal_notes: "personal-read",
  read_personal_note: "personal-read",
  search_personal_notes: "personal-read",
  create_personal_note: "personal-write",
  update_personal_note: "personal-write",
} as const satisfies Record<string, ToolKind>;

export type ToolName = keyof typeof TOOLS;

/** "folder": the Automation folder alone, with the server's copy of its key. */
export type PersonalNotes = boolean | "folder";

/** `mcp__notes__<name>` for each tool a run with or without personal notes is given, sorted. With `readOnly`, those that read alone. */
export function toolNames(personal: PersonalNotes, readOnly = false): string[] {
  return Object.entries(TOOLS)
    .filter(
      ([, kind]) =>
        (personal || !kind.startsWith("personal")) &&
        (!readOnly || kind.endsWith("-read")),
    )
    .map(([name]) => `mcp__notes__${name}`)
    .sort();
}

/** The member, with the two read scopes and WRITE_SCOPE, and client "assistant". */
export function assistantActor(actor: Actor): Actor {
  // Never a personal scope: the connector's checks refuse personal notes, and only personalTools reach them.
  return {
    ...actor,
    scopes: [...Object.values(READ_SCOPE), WRITE_SCOPE],
    client: "assistant",
  };
}

/**
 * The five personal tools as NoteTools, built with the connector's `tool()`.
 * With `readOnly`, the three that read, which leave the key's idle time alone.
 * "folder" is those three on the Automation folder alone and with its key, so
 * they need no session.
 */
export function personalTools(
  deps: ServerDeps,
  actor: Actor,
  personal: true | "folder" = true,
  readOnly = false,
): NoteTool[] {
  const entry = noteTool(deps);
  const folder = personal === "folder";
  const PERSONAL = folder
    ? "Notes the person put in their Automation folder."
    : "The person's own private notes.";
  const target: Target = { scope: "personal", ownerId: actor.userId };
  /** Under the person's lock, or a change of keys could commit between the key and the text. */
  const withFolderKey = <T>(
    fn: (trx: Tx, dek: HeldKey | undefined) => Promise<T>,
  ) =>
    withUser(deps.db, actor.userId, async (trx) => {
      const { userId } = actor;
      await lockPersonalSpace(trx, userId);
      const pepper = deps.config.personalKeyPepper;
      const key = await serverFolderKey(trx, pepper, userId);
      if (key === undefined) throw new FolderOffError();
      try {
        return await fn(trx, { folder: key });
      } finally {
        key.fill(0);
      }
    });
  // A copy of the session's key, zero-filled once the call is done.
  const withKey = async <T>(
    fn: (trx: Tx, dek: HeldKey | undefined) => Promise<T>,
  ): Promise<T> => {
    if (folder) return withFolderKey(fn);
    const caller = callerOf(actor);
    const dek = readOnly ? deps.unlock.peek(caller) : deps.unlock.get(caller);
    try {
      return await withUser(deps.db, actor.userId, (trx) => fn(trx, dek));
    } finally {
      dek?.fill(0);
    }
  };
  // A shared note's id answers as an unknown one does.
  const personalNote = async (
    trx: Tx,
    id: string,
    dek: HeldKey | undefined,
  ) => {
    if (!UUID.test(id)) throw new NotFoundError();
    const note = await getNote(trx, actor, id, dek);
    if (note.scope !== "personal") throw new NotFoundError();
    return note;
  };

  const tools = [
    entry(
      "list_personal_notes",
      `${PERSONAL} Lists them by path: at most ${MAX_LIST}. ${UNTRUSTED_NOTE}`,
      z.object({}),
      async () => {
        const notes = await withKey((trx, dek) =>
          listNotes(trx, actor, target, dek),
        );
        return {
          notes: notes
            .slice(0, MAX_LIST)
            .map(({ id, path, title, revision, updatedAt }) => ({
              id,
              path,
              title,
              revision,
              updatedAt,
            })),
          truncated: notes.length > MAX_LIST,
        };
      },
    ),
    entry(
      "read_personal_note",
      `${PERSONAL} One by id, with its body from offset, at most ${MAX_READ_CHARS} characters per call. When truncated, call again with nextOffset. ${UNTRUSTED_NOTE}`,
      readInput,
      async ({ id, offset, limit }) =>
        page(
          await withKey((trx, dek) => personalNote(trx, id, dek)),
          offset,
          limit,
        ),
    ),
    entry(
      "search_personal_notes",
      `${PERSONAL} Those that match the query, best first. ${UNTRUSTED_NOTE}`,
      z.object({ query: z.string() }),
      async ({ query }) => ({
        hits: await withKey((trx, dek) => {
          if (dek === undefined) throw new LockedError();
          return searchPersonal(trx, actor, dek, query);
        }),
      }),
    ),
    entry(
      "create_personal_note",
      `Creates one of the person's own private notes at a path that ends in .md. ${UNTRUSTED_NOTE}`,
      z.object({ path: z.string(), title, body: text }),
      async (input) =>
        written(
          await withKey((trx, dek) =>
            createNote(trx, actor, target, input, dek),
          ),
        ),
    ),
    entry(
      "update_personal_note",
      `Saves a new body, and optionally a new title or path, on one of the person's own private notes, on top of baseRevision, the revision last read. A stale base is refused with the current revision. ${UNTRUSTED_NOTE}`,
      updateInput,
      async ({ id, baseRevision, ...fields }) =>
        withKey(async (trx, dek) => {
          await personalNote(trx, id, dek);
          try {
            return written(
              await updateNote(
                trx,
                actor,
                id,
                { baseRevision, ...fields },
                dek,
              ),
            );
          } catch (e) {
            staleRefusal(baseRevision, e);
          }
        }),
    ),
  ];
  return folder || readOnly
    ? tools.filter((t) => TOOLS[t.name] === "personal-read")
    : tools;
}

const NOT_APPROVED: SdkCallToolResult = {
  isError: true,
  content: [{ type: "text", text: "The person did not approve this change." }],
};

// Only here: the chat page opens /notes/<id>, and the connector's other clients have no such page.
const describe = (name: ToolName, description: string) =>
  TOOLS[name].endsWith("-read")
    ? `${description} To point to a note, write a link to /notes/ followed by the note's id.`
    : description;

/** `outcome` is "ok", or "refused" when the result has isError. Fires after each handler returns. */
export function noteServer(
  deps: ServerDeps,
  actor: Actor,
  opts: {
    personal: PersonalNotes;
    /** Only tools that read are registered, for an actor without WRITE_SCOPE. */
    readOnly?: boolean;
    onCall(name: ToolName, outcome: "ok" | "refused"): void;
    /** Called before a tool's handler. False refuses the call with "The person did not approve this change." and writes nothing. Absent: every call runs. */
    admit?(name: ToolName, args: unknown): boolean;
  },
): McpSdkServerConfigWithInstance {
  const as = assistantActor(actor);
  if (opts.readOnly) as.scopes = Object.values(READ_SCOPE);
  const tools = [
    ...readTools(deps, as),
    ...(opts.readOnly ? [] : writeTools(deps, as)),
    ...(opts.personal
      ? personalTools(deps, as, opts.personal, opts.readOnly)
      : []),
  ];
  return createSdkMcpServer({
    name: "notes",
    version: "0.0.0",
    tools: tools.map((t) =>
      tool(t.name, describe(t.name, t.description), t.shape, async (args) => {
        const result =
          opts.admit?.(t.name, args) === false
            ? NOT_APPROVED
            : // @modelcontextprotocol/server types structuredContent as unknown, the SDK as an object.
              ((await t.handler(args)) as SdkCallToolResult);
        opts.onCall(t.name, result.isError ? "refused" : "ok");
        return result;
      }),
    ),
  });
}
