import { hasEscrowNotice, unreadAnswers, withUser } from "@aios/core";
import { Hono } from "hono";
import type { ServerDeps } from "../../deps.js";
import { currentCustodians, namedPeople } from "../../escrow/state.js";
import { type AppEnv, requireMember } from "../session.js";

export function meRoutes(deps: ServerDeps) {
  return new Hono<AppEnv>().get("/api/me", requireMember(deps), async (c) => {
    const { teamIds, orgRole } = c.get("actor");
    const session = c.get("session");
    if (session === null) throw new Error("me: no session after requireMember");
    const { id, email, name, mustChangePassword } = session.user;
    const teams =
      teamIds.length === 0
        ? []
        : await (await deps.auth.$context).adapter.findMany<{
            id: string;
            name: string;
          }>({
            model: "team",
            where: [{ field: "id", value: teamIds, operator: "in" }],
          });
    // The row, not the session: the cookie cache would carry the flag for a minute.
    const row = await (await deps.auth.$context).internalAdapter.findUserById(
      id,
    );
    const people = await namedPeople(deps);
    const { isCustodian, escrowNotice, newAnswers } = await withUser(
      deps.db,
      id,
      async (trx) => ({
        isCustodian: (await currentCustodians(deps, trx, people)).some(
          (k) => k.userId === id,
        ),
        escrowNotice: await hasEscrowNotice(trx, id),
        // Null while background runs are off.
        newAnswers: deps.background
          ? await unreadAnswers(trx, id, teamIds, deps.now())
          : null,
      }),
    );
    return c.json({
      user: { id, email, name },
      orgRole,
      teams: teams.map((t) => ({ id: t.id, name: t.name })),
      mustChangePassword: mustChangePassword === true,
      passkeysRemoved:
        (row as { passkeysRemoved?: boolean } | null)?.passkeysRemoved === true,
      isCustodian,
      escrowNotice,
      newAnswers,
    });
  });
}
