import { createHash } from "node:crypto";
import type { AssistantConfig } from "../config/assistant.js";
import { sql, type Tx } from "../db/tx.js";

/** Raise when the notice's words change, so everyone is told again. */
export const NOTICE_TEMPLATE = 1;

export type NoticeFacts = { host: string; operator: string; version: string };

/** What a person is told before the assistant reads their personal notes. Null with personal notes off. */
export function noticeFacts(cfg: AssistantConfig): NoticeFacts | null {
  if (!cfg.personalNotes) return null;
  const operator = cfg.modelOperator;
  if (operator === undefined) {
    throw new Error("personalNotes is on with no modelOperator");
  }
  const { host, pathname } = new URL(
    cfg.modelBaseUrl ?? "https://api.anthropic.com",
  );
  // One host can route two paths to two companies. No path adds nothing, so an agreement given before a path could be set still holds.
  const path = pathname.replace(/\/+$/, "");
  const version = createHash("sha256")
    .update(
      JSON.stringify([
        NOTICE_TEMPLATE,
        host,
        operator,
        ...(path ? [path] : []),
      ]),
    )
    .digest("hex");
  return { host, operator, version };
}

export async function wasTold(
  trx: Tx,
  userId: string,
  version: string,
): Promise<boolean> {
  const r = await sql`
    select 1 from app.assistant_notices
    where user_id = ${userId} and version = ${version}`.execute(trx);
  return r.rows.length > 0;
}

export async function recordTold(
  trx: Tx,
  userId: string,
  facts: NoticeFacts,
): Promise<void> {
  await trx
    .insertInto("app.assistant_notices")
    .values({
      user_id: userId,
      version: facts.version,
      host: facts.host,
      operator: facts.operator,
    })
    .onConflict((oc) =>
      oc.column("user_id").doUpdateSet({
        version: facts.version,
        host: facts.host,
        operator: facts.operator,
        told_at: sql`now()`,
      }),
    )
    .execute();
}
