import { createHash } from "node:crypto";
import { sql, type Tx } from "../db/tx.js";
import { ForbiddenError, NotFoundError } from "../notes/repo.js";
import type { Actor } from "../policy/actor.js";
import { decide, decideSkill } from "../policy/policy.js";

export type Audience = "everyone" | "org-writers";
export type SkillText = {
  name: string;
  description: string;
  body: string;
  personal: boolean;
  audience: Audience;
};
/** A skill a release ships. `kit` and `kitSha256` say what it was adapted from. */
export type Shipped = SkillText & { kit: string; kitSha256: string };
/** Version 0, with a null author and date, is the shipped text. */
export type SkillVersion = SkillText & {
  version: number;
  authorId: string | null;
  createdAt: Date | null;
};
/**
 * `state` is the row's, or "none" with no row. `inUse` is the version in use, 0 for
 * the shipped text, null for none. `shipped` says this release ships the name.
 * `waiting` counts the versions above the name's `decided`.
 */
export type SkillSummary = {
  name: string;
  state: "version" | "shipped" | "withdrawn" | "none";
  inUse: number | null;
  shipped: boolean;
  waiting: number;
  versions: { version: number; authorId: string; createdAt: Date }[];
};

export const SKILL_LIMITS = {
  name: 64,
  description: 1024,
  bodyBytes: 65_536,
  names: 50,
  waiting: 5,
} as const;

export class SkillInputError extends Error {
  constructor(
    readonly field: "name" | "description" | "body" | "names" | "waiting",
  ) {
    super(`The skill's ${field} is outside its limit`);
  }
}

// Distinct from every other advisory lock key in the repo.
const SKILL_LOCK = 7_301_017;
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// A line break of any kind could end the frontmatter line the description is written on.
const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** Throws SkillInputError for a name, a description or a body outside the limits. */
export function checkSkillText(input: SkillText): void {
  if (input.name.length > SKILL_LIMITS.name || !NAME.test(input.name)) {
    throw new SkillInputError("name");
  }
  const d = input.description;
  if (d.length === 0 || d.length > SKILL_LIMITS.description || BREAKS.test(d)) {
    throw new SkillInputError("description");
  }
  if (Buffer.byteLength(input.body, "utf8") > SKILL_LIMITS.bodyBytes) {
    throw new SkillInputError("body");
  }
}

type Row = {
  state: "version" | "shipped" | "withdrawn";
  version: number | null;
  decided: number;
};

const rowOf = (trx: Tx, name: string): Promise<Row | undefined> =>
  trx
    .selectFrom("app.skills")
    .select(["state", "version", "decided"])
    .where("name", "=", name)
    .executeTakeFirst();

const lockDecisions = (trx: Tx) =>
  sql`select pg_advisory_xact_lock(${SKILL_LOCK}, 0)`.execute(trx);

const shippedOf = (shipped: readonly Shipped[], name: string) =>
  shipped.find((s) => s.name === name);

const fromShipped = (s: Shipped): SkillVersion => ({
  name: s.name,
  description: s.description,
  body: s.body,
  personal: s.personal,
  audience: s.audience,
  version: 0,
  authorId: null,
  createdAt: null,
});

/** What a row, or no row, puts in use: a version, 0 for the shipped text, null for nothing. */
function inUseOf(
  row: Row | undefined,
  shipped: Shipped | undefined,
): number | null {
  if (row?.state === "version") return row.version;
  if (row?.state === "withdrawn") return null;
  return shipped === undefined ? null : 0;
}

export async function submitSkill(
  trx: Tx,
  actor: Actor,
  input: SkillText,
): Promise<{ name: string; version: number }> {
  checkSkillText(input);
  if (!decideSkill(actor, "submit")) throw new ForbiddenError();
  // The author lock serializes the limit of five, the name lock the next version number.
  await sql`select pg_advisory_xact_lock(${SKILL_LOCK}, hashtext(${actor.userId}))`.execute(
    trx,
  );
  await sql`select pg_advisory_xact_lock(${SKILL_LOCK}, hashtext(${input.name}))`.execute(
    trx,
  );
  const waiting = await trx
    .selectFrom("app.skill_versions as v")
    .leftJoin("app.skills as s", "s.name", "v.name")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("v.author_id", "=", actor.userId)
    .whereRef("v.version", ">", sql`coalesce(s.decided, 0)`)
    .executeTakeFirstOrThrow();
  if (Number(waiting.n) >= SKILL_LIMITS.waiting) {
    throw new SkillInputError("waiting");
  }
  const top = await trx
    .selectFrom("app.skill_versions")
    .select((eb) => eb.fn.max("version").as("v"))
    .where("name", "=", input.name)
    .executeTakeFirst();
  const version = (top?.v ?? 0) + 1;
  await trx
    .insertInto("app.skill_versions")
    .values({
      name: input.name,
      version,
      description: input.description,
      body: input.body,
      personal: input.personal,
      audience: input.audience,
      author_id: actor.userId,
    })
    .execute();
  return { name: input.name, version };
}

/** Writes the name's row in one insert-or-update. `decided` only rises. */
async function decideRow(
  trx: Tx,
  actor: Actor,
  name: string,
  set: { state: Row["state"]; version: number | null } | "keep",
  decided: number,
  insertState: Row["state"],
): Promise<void> {
  const keep = set === "keep";
  await trx
    .insertInto("app.skills")
    .values({
      name,
      state: keep ? insertState : set.state,
      version: keep ? null : set.version,
      decided,
      decided_by: actor.userId,
    })
    .onConflict((oc) =>
      oc.column("name").doUpdateSet({
        ...(keep ? {} : { state: set.state, version: set.version }),
        decided: sql`greatest(app.skills.decided, excluded.decided)`,
        decided_by: actor.userId,
        decided_at: sql`now()`,
      }),
    )
    .execute();
}

/** The number of names in use: rows in state `version` or `shipped`, and shipped names with no row. */
async function namesInUse(trx: Tx, shipped: readonly Shipped[]) {
  const rows = await trx
    .selectFrom("app.skills")
    .select(["name", "state"])
    .execute();
  const withRow = new Set(rows.map((r) => r.name));
  // A `shipped` row whose name this release no longer ships puts nothing in use.
  return (
    rows.filter(
      (r) =>
        r.state === "version" ||
        (r.state === "shipped" && shippedOf(shipped, r.name) !== undefined),
    ).length + shipped.filter((s) => !withRow.has(s.name)).length
  );
}

/**
 * Version 0 means the shipped text. Resolves with the version now in use, and with
 * what was in use before: a number, 0 for the shipped text, null for nothing.
 */
export async function approveSkill(
  trx: Tx,
  actor: Actor,
  shipped: readonly Shipped[],
  name: string,
  version: number,
): Promise<{ now: SkillVersion; before: number | null }> {
  if (!decideSkill(actor, "approve")) throw new ForbiddenError();
  const now = await getSkillVersion(trx, shipped, name, version);
  // One lock for every approval and stop, taken before the read, so two owners cannot both
  // take the 50th name and `before` is what the one committed just before this one left in use.
  await lockDecisions(trx);
  const before = inUseOf(await rowOf(trx, name), shippedOf(shipped, name));
  if (
    before === null &&
    (await namesInUse(trx, shipped)) >= SKILL_LIMITS.names
  ) {
    throw new SkillInputError("names");
  }
  await decideRow(
    trx,
    actor,
    name,
    version === 0
      ? { state: "shipped", version: null }
      : { state: "version", version },
    version,
    "version",
  );
  return { now, before };
}

/** Settles a waiting version and every earlier one of its name, and changes nothing in use. */
export async function refuseSkill(
  trx: Tx,
  actor: Actor,
  shipped: readonly Shipped[],
  name: string,
  version: number,
): Promise<SkillVersion> {
  if (!decideSkill(actor, "approve")) throw new ForbiddenError();
  if (version < 1) throw new NotFoundError();
  const v = await getSkillVersion(trx, shipped, name, version);
  const row = await rowOf(trx, name);
  if (version <= (row?.decided ?? 0)) throw new NotFoundError();
  const insertState = shippedOf(shipped, name) ? "shipped" : "withdrawn";
  await decideRow(trx, actor, name, "keep", version, insertState);
  return v;
}

/** Resolves with the version that was in use, 0 for the shipped text. */
export async function withdrawSkill(
  trx: Tx,
  actor: Actor,
  shipped: readonly Shipped[],
  name: string,
): Promise<{ version: number }> {
  if (!decideSkill(actor, "approve")) throw new ForbiddenError();
  await lockDecisions(trx);
  const was = inUseOf(await rowOf(trx, name), shippedOf(shipped, name));
  if (was === null) throw new NotFoundError();
  await decideRow(
    trx,
    actor,
    name,
    { state: "withdrawn", version: null },
    0,
    "withdrawn",
  );
  return { version: was };
}

export async function listSkills(
  trx: Tx,
  shipped: readonly Shipped[],
): Promise<SkillSummary[]> {
  const rows = await trx
    .selectFrom("app.skills")
    .select(["name", "state", "version", "decided"])
    .execute();
  const versions = await trx
    .selectFrom("app.skill_versions")
    .select(["name", "version", "author_id", "created_at"])
    .orderBy("version")
    .execute();
  const byName = new Map(rows.map((r) => [r.name, r]));
  const names = new Set([
    ...shipped.map((s) => s.name),
    ...rows.map((r) => r.name),
    ...versions.map((v) => v.name),
  ]);
  return [...names].sort().map((name) => {
    const row = byName.get(name);
    const own = versions.filter((v) => v.name === name);
    return {
      name,
      state: row?.state ?? "none",
      inUse: inUseOf(row, shippedOf(shipped, name)),
      shipped: shippedOf(shipped, name) !== undefined,
      waiting: own.filter((v) => v.version > (row?.decided ?? 0)).length,
      versions: own.map((v) => ({
        version: v.version,
        authorId: v.author_id,
        createdAt: v.created_at,
      })),
    };
  });
}

export async function getSkillVersion(
  trx: Tx,
  shipped: readonly Shipped[],
  name: string,
  version: number,
): Promise<SkillVersion> {
  if (version === 0) {
    const s = shippedOf(shipped, name);
    if (s === undefined) throw new NotFoundError();
    return fromShipped(s);
  }
  const r = await trx
    .selectFrom("app.skill_versions")
    .selectAll()
    .where("name", "=", name)
    .where("version", "=", version)
    .executeTakeFirst();
  if (r === undefined) throw new NotFoundError();
  return {
    name: r.name,
    description: r.description,
    body: r.body,
    personal: r.personal,
    audience: r.audience,
    version: r.version,
    authorId: r.author_id,
    createdAt: r.created_at,
  };
}

/** The skills in use, by name. */
export async function skillsInUse(
  trx: Tx,
  shipped: readonly Shipped[],
): Promise<SkillVersion[]> {
  const rows = await trx
    .selectFrom("app.skills as s")
    .leftJoin("app.skill_versions as v", (j) =>
      j.onRef("v.name", "=", "s.name").onRef("v.version", "=", "s.version"),
    )
    .select([
      "s.name",
      "s.state",
      "v.version",
      "v.description",
      "v.body",
      "v.personal",
      "v.audience",
      "v.author_id",
      "v.created_at",
    ])
    .execute();
  const byName = new Map(rows.map((r) => [r.name, r]));
  const out: SkillVersion[] = [];
  for (const r of rows) {
    if (r.state !== "version") continue;
    out.push({
      name: r.name,
      // The foreign key holds each of these when the state is `version`.
      description: r.description as string,
      body: r.body as string,
      personal: r.personal as boolean,
      audience: r.audience as Audience,
      version: r.version as number,
      authorId: r.author_id,
      createdAt: r.created_at,
    });
  }
  for (const s of shipped) {
    const r = byName.get(s.name);
    if (r === undefined || r.state === "shipped") out.push(fromShipped(s));
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The skills one turn is given, and a digest of exactly those texts. */
export function skillSet(
  inUse: SkillVersion[],
  actor: Actor,
  personal: boolean,
): { digest: string; skills: SkillVersion[] } {
  const orgWriter = decide(actor, "write", { scope: "org" });
  const skills = inUse
    .filter(
      (s) =>
        (personal || !s.personal) && (s.audience === "everyone" || orgWriter),
    )
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const digest = createHash("sha256")
    .update(
      JSON.stringify(
        skills.map(({ name, version, description, body }) => ({
          name,
          version,
          description,
          body,
        })),
      ),
    )
    .digest("hex")
    .slice(0, 16);
  return { digest, skills };
}
