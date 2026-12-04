import {
  type AuditEvent,
  appendAudit,
  ConfigError,
  listCustodians,
  sql,
  sweepEscrow,
  withSystem,
} from "@aios/core";
import type { ServerDeps } from "../deps.js";
import { keyMatches, namedPeople } from "./state.js";

/** Makes the custodian rows match the settings, and ends escrow under codes. Run at start-up, before the server listens. */
export async function syncEscrow(deps: ServerDeps): Promise<void> {
  const { mode, modeSet, custodians: named } = deps.config.recovery;
  // Read before the transaction: on PGlite the auth adapter waits for the one connection.
  const { users } = await namedPeople(deps);
  const unknown = named.flatMap((n, i) =>
    users.some((u) => u.id === n.userId) ? [] : [i + 1],
  );
  // Under escrow the sweep deletes the shares of every key in use the settings
  // do not name, so a mistyped id would delete the real custodian's. Under
  // codes the sweep deletes every share anyway, and a kept list may name an
  // account deleted since.
  if (mode === "escrow" && unknown[0] !== undefined) {
    throw new ConfigError(
      `RECOVERY_CUSTODIANS entry ${unknown[0]} names no user. Correct its user id, or take the entry out if that person's account was deleted.`,
    );
  }
  const lines: string[] = [];
  const unmatched: number[] = [];
  await withSystem(deps.db, async (trx) => {
    // An absent RECOVERY_MODE reads as codes, and the sweep under codes deletes every share.
    if (!modeSet) {
      const r = await sql<{ held: boolean }>`
        select exists (select 1 from app.escrow_members where shares > 0) as held`.execute(
        trx,
      );
      if (r.rows[0]?.held === true) {
        throw new ConfigError(
          "RECOVERY_MODE is not set, and this database holds custodians' shares. Set it to escrow, or to codes to delete them.",
        );
      }
    }
    const rows = new Map((await listCustodians(trx)).map((c) => [c.userId, c]));
    const promote: string[] = [];
    const pinned: string[] = [];
    named.forEach(({ userId, fingerprint }, i) => {
      const row = rows.get(userId);
      if (keyMatches(row?.pendingKey, fingerprint)) {
        promote.push(userId);
        pinned.push(userId);
      } else if (keyMatches(row?.publicKey, fingerprint)) {
        pinned.push(userId);
      } else if (!unknown.includes(i + 1)) {
        unmatched.push(i + 1);
      }
    });
    const swept = await sweepEscrow(trx, {
      mode,
      named: named.map((n) => n.userId),
      promote,
      pinned,
    });
    const events: AuditEvent[] = [
      ...swept.removed.map(
        (id): AuditEvent => ({
          type: "escrow.custodian-removed",
          subjectId: id,
        }),
      ),
      ...swept.promoted.map(
        (id): AuditEvent => ({
          type: "escrow.custodian-enrolled",
          subjectId: id,
          data: { promoted: true },
        }),
      ),
      ...(swept.sharesEnded > 0
        ? [
            {
              type: "escrow.ended",
              data: { count: swept.sharesEnded },
            } satisfies AuditEvent,
          ]
        : []),
    ];
    for (const event of events) {
      await appendAudit(trx, event, (l) => lines.push(l));
    }
  });
  // After the commit, as the audit sink logs.
  for (const l of lines) deps.log(l);
  for (const n of unknown) {
    deps.log(
      `escrow: RECOVERY_CUSTODIANS entry ${n} names no user. Correct or remove it before you turn escrow on.`,
    );
  }
  for (const n of unmatched) {
    deps.log(
      `escrow: RECOVERY_CUSTODIANS entry ${n} matches no key. Correct its fingerprint, or have that person make a key, then restart.`,
    );
  }
}
