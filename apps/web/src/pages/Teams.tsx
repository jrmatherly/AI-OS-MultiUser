import { type FormEvent, useEffect, useState } from "react";
import { api, errorMessage, post } from "../api/client";
import {
  Alerts,
  type Person,
  type Team,
  useDirectory,
  useScreens,
} from "./Members";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";

type Screen =
  | { kind: "list"; notice?: string }
  | { kind: "remove"; team: Team; who: Person };

/** Creating teams and choosing their members. There is no deleting a team. */
export function Teams() {
  const { directory, missing, error: loadError, reload } = useDirectory();
  const { screen, shown, error, busy, go, act, refuse } = useScreens<Screen>({
    kind: "list",
  });
  if (missing) return <NotFound />;
  const alerts = <Alerts errors={[loadError, error]} />;

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get("name"));
    const same = (t: Team) =>
      t.name.trim().toLowerCase() === name.trim().toLowerCase();
    // Better Auth accepts a second team of the same name.
    if (directory?.teams.some(same)) {
      return refuse(`A team named ${name} already exists.`);
    }
    await act(async () => {
      await post("/api/auth/organization/create-team", { name });
      return { kind: "list", notice: `Created ${name}.` };
    }, reload);
  }

  const add = (team: Team) => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const userId = String(new FormData(e.currentTarget).get("userId"));
    const who = directory?.members.find((m) => m.id === userId);
    await act(async () => {
      await post("/api/auth/organization/add-team-member", {
        teamId: team.id,
        userId,
      });
      return {
        kind: "list",
        notice: `Added ${who?.name ?? "the member"} to ${team.name}.`,
      };
    }, reload);
  };

  if (screen.kind === "remove") {
    const { team, who } = screen;
    return (
      <main className="wide" key={shown}>
        <h1 tabIndex={-1} ref={focusOnMount}>
          Remove {who.name} from {team.name}?
        </h1>
        <p>They lose access to {team.name}'s notes at once.</p>
        {alerts}
        <p className="actions">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              act(async () => {
                await post("/api/auth/organization/remove-team-member", {
                  teamId: team.id,
                  userId: who.id,
                });
                return {
                  kind: "list",
                  notice: `Removed ${who.name} from ${team.name}.`,
                };
              }, reload)
            }
          >
            Remove from team
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => go({ kind: "list" })}
          >
            Cancel
          </button>
        </p>
      </main>
    );
  }

  return (
    <main className="wide" key={shown}>
      <h1 tabIndex={-1} ref={focusOnMount}>
        Teams
      </h1>
      {screen.notice !== undefined && <p role="status">{screen.notice}</p>}
      {alerts}
      <form onSubmit={create}>
        <label>
          Team name
          <input name="name" autoComplete="off" required />
        </label>
        {/* The duplicate check reads the loaded teams, so wait for them. */}
        <button type="submit" disabled={busy || directory === null}>
          Create team
        </button>
      </form>
      {directory?.teams.map((team) => {
        const inTeam = directory.members.filter((m) =>
          m.teamIds.includes(team.id),
        );
        const others = directory.members.filter(
          (m) => !m.teamIds.includes(team.id),
        );
        const id = `team-${team.id}`;
        return (
          <section key={team.id} aria-labelledby={id}>
            <h2 id={id}>{team.name}</h2>
            {inTeam.length === 0 ? (
              <p>No members yet.</p>
            ) : (
              <ul className="people" aria-label={`Members of ${team.name}`}>
                {inTeam.map((m) => (
                  <li key={m.id}>
                    <span className="name">{m.name}</span>
                    <span className="meta">{m.email}</span>
                    <span className="actions">
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => go({ kind: "remove", team, who: m })}
                      >
                        Remove from team
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {others.length > 0 && (
              <form onSubmit={add(team)}>
                <label>
                  Add a member to {team.name}
                  <select name="userId">
                    {others.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.email})
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit" disabled={busy}>
                  Add
                </button>
              </form>
            )}
          </section>
        );
      })}
    </main>
  );
}

/** As `/api/audit` answers. The server's policy decides which rows the caller sees. */
export type AuditRow = {
  seq: number;
  at: string;
  type: string;
  actorId: string | null;
  subjectId: string | null;
  data: Record<string, unknown>;
};

export const AUDIT_PAGE = 200;

export const auditPage = (after: number, limit = AUDIT_PAGE) =>
  api<{ rows: AuditRow[] }>(`/api/audit?after=${after}&limit=${limit}`);

const CHANGES: Record<string, string> = {
  "team.member-added": "added",
  "team.member-removed": "removed",
  // The actor is the person who joined; the subject is no person.
  "invite.accepted": "joined",
};

/** Who joined and left a team, newest first, for the team's own members. */
export function TeamActivity({ teamId }: { teamId: string }) {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [names, setNames] = useState(new Map<string, string>());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const seen: AuditRow[] = [];
      // shortcut: an administrator in the team reads the whole log here; filter by team on the server once logs grow.
      for (let after = 0; ; ) {
        const { rows: page } = await auditPage(after);
        seen.push(...page);
        const last = page.at(-1);
        if (page.length < AUDIT_PAGE || last === undefined) break;
        after = last.seq;
      }
      const { members } = await api<{
        members: { user: { id: string; name: string } }[];
      }>("/api/auth/organization/list-members");
      if (!live) return;
      setNames(new Map(members.map((m) => [m.user.id, m.user.name])));
      setRows(
        seen
          .filter(
            (r) => r.data.teamId === teamId && Object.hasOwn(CHANGES, r.type),
          )
          .reverse(),
      );
    })().catch((e: unknown) => {
      if (live) setError(errorMessage(e));
    });
    return () => {
      live = false;
    };
  }, [teamId]);

  const name = (id: string | null) =>
    (id !== null && names.get(id)) || "a former member";
  return (
    <section aria-labelledby="activity">
      <h2 id="activity">Membership activity</h2>
      <Alerts errors={[error]} />
      {rows !== null && rows.length === 0 && <p>No membership changes yet.</p>}
      {rows !== null && rows.length > 0 && (
        <ul className="activity" aria-label="Membership activity">
          {rows.map((r) => (
            <li key={r.seq}>
              {new Date(r.at).toLocaleString()}: {name(r.actorId)}{" "}
              {CHANGES[r.type]}
              {r.type !== "invite.accepted" && ` ${name(r.subjectId)}`}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
