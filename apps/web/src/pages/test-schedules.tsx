import { act, type ReactNode } from "react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { vi } from "vitest";
import { renderInto } from "../assistant/test-render";
import { AutomationFolder } from "./AutomationFolder";
import { FolderNoteNew, NoteEdit, NoteNew } from "./NoteEdit";
import { NoteList } from "./NoteList";
import { NoteView } from "./NoteView";
import { PersonalNotes } from "./PersonalNotes";
import { PersonalSettings } from "./PersonalSettings";
import { ScheduleAdmin } from "./ScheduleAdmin";
import { ScheduleAnswer } from "./ScheduleAnswer";
import { ScheduleEdit } from "./ScheduleEdit";
import { type Listing, type Run, type Schedule, Schedules } from "./Schedules";
import type { Me } from "./Shell";

export const schedule = (more: Partial<Schedule> = {}): Schedule => ({
  id: "s1",
  name: "Morning brief",
  prompt: "Sum up yesterday's notes.",
  mail: true,
  personal: false,
  at: "07:00",
  days: [1, 5],
  zone: "UTC",
  paused: null,
  // Far off, because a time that has passed is not shown.
  nextDueAt: "2100-01-15T07:00:00.000Z",
  createdAt: "2027-01-01T00:00:00.000Z",
  ...more,
});
export const run = (more: Partial<Run> = {}): Run => ({
  id: "r1",
  scheduleId: "s1",
  kind: "due",
  dueAt: "2027-01-11T07:00:00.000Z",
  endedAt: "2027-01-11T07:02:00.000Z",
  outcome: "done",
  reason: null,
  opened: false,
  hidden: false,
  waits: false,
  ...more,
});
export const listing = (more: Partial<Listing> = {}): Listing => ({
  schedules: [schedule()],
  runs: [],
  state: "on",
  keepDays: 30,
  mail: true,
  folder: { state: "off", key: false, empty: true },
  space: "none",
  ...more,
});
export const refusal = (status: number, error: object) =>
  Response.json(
    { error: { message: "The server's words", ...error } },
    { status },
  );

/** What the unlock page reads, for a person whose custodians hold nothing. */
export const status = (unlocked: boolean) => ({
  configured: true,
  unlocked,
  recoveryCodesLeft: 8,
  idleSeconds: 600,
});
export const ESCROW = {
  mode: "codes",
  threshold: 0,
  active: false,
  custodians: [],
  keys: [],
  listHash: null,
  me: {
    decision: null,
    current: false,
    shares: 0,
    usable: 0,
    threshold: null,
    ended: null,
    rotationDue: false,
  },
  requests: [],
};

export const ME: Me = {
  user: { id: "me", email: "me@example.com", name: "Me" },
  orgRole: "member",
  teams: [{ id: "t1", name: "Team one" }],
  mustChangePassword: false,
  passkeysRemoved: false,
  isCustodian: false,
  escrowNotice: false,
  newAnswers: 0,
};

type Answer =
  | object
  | Response
  | ((body: unknown) => Response | Promise<Response>);

/** The schedule and personal pages at `path`. A request is answered by its "METHOD /path", and any other with 404. */
export async function open(
  path: string,
  answers: Record<string, Answer>,
  orgRole: Me["orgRole"] = "member",
  frame?: ReactNode,
) {
  const me = { ...ME, orgRole };
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const a = answers[`${init?.method ?? "GET"} ${url}`];
    if (a === undefined && url === "/api/me") return Response.json(me);
    if (a === undefined) return new Response(null, { status: 404 });
    if (typeof a === "function")
      return a(init?.body && JSON.parse(String(init.body)));
    return a instanceof Response ? a.clone() : Response.json(a);
  });
  vi.stubGlobal("fetch", fetch);
  const router = createMemoryRouter(
    [
      {
        element: frame ?? <Outlet context={me} />,
        children: [
          { path: "/org", element: <NoteList /> },
          { path: "/teams/:teamId", element: <NoteList /> },
          { path: "/notes/:id", element: <NoteView /> },
          { path: "/notes/:id/edit", element: <NoteEdit /> },
          {
            path: "/personal",
            element: <PersonalNotes />,
            children: [
              { index: true, element: <NoteList /> },
              { path: "new", element: <NoteNew /> },
              { path: "automation", element: <AutomationFolder /> },
              { path: "automation/new", element: <FolderNoteNew /> },
              { path: "notes/:id", element: <NoteView /> },
              { path: "notes/:id/edit", element: <NoteEdit /> },
              { path: "settings", element: <PersonalSettings /> },
            ],
          },
          { path: "/scheduled", element: <Schedules /> },
          { path: "/scheduled/new", element: <ScheduleEdit /> },
          { path: "/scheduled/all", element: <ScheduleAdmin /> },
          { path: "/scheduled/answers/:run", element: <ScheduleAnswer /> },
          { path: "/scheduled/:id", element: <ScheduleEdit /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  const { container } = renderInto(<RouterProvider router={router} />);
  await act(async () => {});
  return {
    container,
    router,
    fetch,
    text: () => container.textContent ?? "",
    /** Every write, with its body when it had one. */
    writes: () =>
      fetch.mock.calls
        .filter(([, init]) => (init?.method ?? "GET") !== "GET")
        .map(([url, init]) => [
          init?.method,
          url,
          ...(init?.body ? [JSON.parse(String(init.body))] : []),
        ]),
    asked: () => fetch.mock.calls.map(([url]) => url),
    async press(name: string, nth = 0) {
      const found = [...container.querySelectorAll("button")].filter(
        (b) => b.textContent === name,
      )[nth];
      if (found === undefined) throw new Error(`no button ${name}`);
      await act(async () => {
        // `click()` alone does not, and a real press does.
        found.focus();
        found.click();
      });
    },
    async follow(name: string) {
      const found = [...container.querySelectorAll("a")].find(
        (a) => a.textContent === name,
      );
      if (found === undefined) throw new Error(`no link ${name}`);
      await act(async () => found.click());
    },
    /** The field named `name`, as the browser finds it. */
    field: <T extends Element = HTMLInputElement>(name: string) =>
      container.querySelector(`[name="${name}"]`) as unknown as T,
  };
}
export const NO_CONTENT = () => new Response(null, { status: 204 });
