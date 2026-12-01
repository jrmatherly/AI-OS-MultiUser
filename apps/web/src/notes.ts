import { useMatch, useParams } from "react-router";
import type { Me } from "./pages/Shell";

/** A space a route names. Personal is always the signed-in user's own. */
export type Scope =
  | { scope: "org" }
  | { scope: "team"; teamId: string }
  | { scope: "personal" };

/** As `/api/notes/:id` answers. */
export type Note = {
  id: string;
  scope: "org" | "team" | "personal";
  teamId?: string;
  path: string;
  title: string;
  body: string;
  revision: number;
  updatedAt: string;
};

export type NoteSummary = Omit<Note, "body">;

/** As `/api/notes/:id/revisions` answers. `client` is the app a connector write came from. */
export type Revision = {
  revision: number;
  authorId: string;
  createdAt: string;
  client?: string;
};

/** The space a `/org/…`, `/teams/:teamId/…` or `/personal/…` route names. */
export function useScope(): Scope {
  const { teamId } = useParams();
  const personal = useMatch({ path: "/personal", end: false }) !== null;
  if (personal) return { scope: "personal" };
  return teamId === undefined ? { scope: "org" } : { scope: "team", teamId };
}

export const scopePath = (s: Scope) =>
  s.scope === "team" ? `/teams/${s.teamId}` : `/${s.scope}`;

export const scopeQuery = (s: Scope) => new URLSearchParams(s).toString();

/** "Organization", "Personal" or the team's name, or undefined for a team the user is not in. */
export const scopeName = (s: Scope, me: Me) =>
  s.scope === "team"
    ? me.teams.find((t) => t.id === s.teamId)?.name
    : { org: "Organization", personal: "Personal" }[s.scope];

/** Whether to offer writing. The server decides; this only hides what it would refuse. */
export function canWrite(me: Me, s: { scope: string; teamId?: string }) {
  if (s.scope === "org") return me.orgRole !== "member";
  if (s.scope === "personal") return true;
  return s.scope === "team" && me.teams.some((t) => t.id === s.teamId);
}

export const noteScope = (n: { scope: string; teamId?: string }): Scope =>
  n.scope === "team" && n.teamId !== undefined
    ? { scope: "team", teamId: n.teamId }
    : n.scope === "personal"
      ? { scope: "personal" }
      : { scope: "org" };

/** A personal note's pages sit inside the personal area, which unlocks them. */
export const notePath = (n: { id: string; scope: string }) =>
  `${n.scope === "personal" ? "/personal" : ""}/notes/${n.id}`;
