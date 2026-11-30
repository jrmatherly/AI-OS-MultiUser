export type Actor = {
  userId: string;
  sessionId: string;
  orgRole: "owner" | "admin" | "editor" | "member";
  teamIds: string[];
  /** The OAuth client a connector call came from. */
  client?: string;
  scopes?: readonly string[];
};
