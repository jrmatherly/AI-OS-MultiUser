export type Actor = {
  userId: string;
  sessionId: string;
  orgRole: "owner" | "admin" | "editor" | "member";
  teamIds: string[];
};
