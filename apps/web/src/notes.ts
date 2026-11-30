import { useParams } from "react-router";
import type { Me } from "./pages/Shell";

/** A shared space. Personal joins this union with the personal UI. */
export type Scope = { scope: "org" } | { scope: "team"; teamId: string };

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

/** The space a `/org/…` or `/teams/:teamId/…` route names. */
export function useScope(): Scope {
  const { teamId } = useParams();
  return teamId === undefined ? { scope: "org" } : { scope: "team", teamId };
}

export const scopePath = (s: Scope) =>
  s.scope === "org" ? "/org" : `/teams/${s.teamId}`;

export const scopeQuery = (s: Scope) => new URLSearchParams(s).toString();

/** "Organization" or the team's name, or undefined for a team the user is not in. */
export const scopeName = (s: Scope, me: Me) =>
  s.scope === "org"
    ? "Organization"
    : me.teams.find((t) => t.id === s.teamId)?.name;

/** Whether to offer writing. The server decides; this only hides what it would refuse. */
export function canWrite(me: Me, s: { scope: string; teamId?: string }) {
  if (s.scope === "org") return me.orgRole !== "member";
  return s.scope === "team" && me.teams.some((t) => t.id === s.teamId);
}

export const noteScope = (n: { scope: string; teamId?: string }): Scope =>
  n.scope === "team" && n.teamId !== undefined
    ? { scope: "team", teamId: n.teamId }
    : { scope: "org" };
