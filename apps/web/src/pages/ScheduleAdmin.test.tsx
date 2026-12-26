import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  BAD_KEEP_DAYS,
  BAD_LIMIT,
  PERSON_PAUSED,
  RUN_REASON,
  SAVE,
  SCHEDULE_PAUSED,
  SCHEDULES_NO_LIMIT_ADMIN,
  SCHEDULES_STOPPED,
  UNKNOWN_USER,
} from "../copy";
import type { Overview } from "./ScheduleAdmin";
import { NO_CONTENT, open } from "./test-schedules";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const row = (
  more: Partial<Overview["schedules"][number]> = {},
): Overview["schedules"][number] => ({
  id: "s1",
  userId: "alice",
  at: "07:00",
  days: [1],
  zone: "UTC",
  paused: null,
  nextDueAt: "2027-01-18T07:00:00.000Z",
  lastOutcome: null,
  lastReason: null,
  lastEndedAt: null,
  spent: 0,
  ...more,
});
const settings: Overview["settings"] = {
  stopped: false,
  monthLimit: 5_000_000,
  runLimit: 1_000_000,
  keepDays: 30,
};
const answers = (o: Partial<Overview> = {}) => ({
  "GET /api/admin/members": {
    members: [
      {
        id: "alice",
        name: "Alice",
        email: "alice@example.com",
        role: "member",
        teamIds: [],
        directory: false,
      },
    ],
    removed: [],
  },
  "GET /api/auth/organization/list-teams": [],
  "GET /api/admin/schedules": { settings, schedules: [], ...o },
  "PUT /api/admin/schedules/settings": NO_CONTENT,
});

it("the administrators' page sends micro-dollars, and someone else gets the not-found page", async () => {
  const { field, press, writes } = await open(
    "/scheduled/all",
    answers(),
    "admin",
  );
  expect(field("monthLimit").value).toBe("5");
  field("monthLimit").value = "4.2";
  field("runLimit").value = "0.5";
  field("keepDays").value = "7";
  await act(async () => field("stopped").click());
  await press(SAVE);
  // An empty monthly limit is no limit set, so nothing runs.
  field("monthLimit").value = " ";
  await act(async () => field("stopped").click());
  await press(SAVE);
  const path = "/api/admin/schedules/settings";
  const both = { runLimit: 500_000, keepDays: 7 };
  expect(writes()).toEqual([
    ["PUT", path, { stopped: true, monthLimit: 4_200_000, ...both }],
    ["PUT", path, { stopped: false, monthLimit: null, ...both }],
  ]);
  document.body.replaceChildren();

  for (const role of ["editor", "member"] as const) {
    const other = await open("/scheduled/all", answers(), role);
    expect(other.container.querySelector("h1")?.textContent).toBe("Not found");
    expect(other.asked()).toEqual([]);
    document.body.replaceChildren();
  }
});

it("with scheduled runs off the administrators' page is the not-found page", async () => {
  const { container } = await open(
    "/scheduled/all",
    {
      ...answers(),
      "GET /api/admin/schedules": new Response(null, { status: 404 }),
    },
    "owner",
  );
  expect(container.querySelector("h1")?.textContent).toBe("Not found");
});

it("a setting that does not fit shows its sentence beside it and sends nothing", async () => {
  const { field, press, writes } = await open(
    "/scheduled/all",
    answers(),
    "owner",
  );
  const bad = async (name: string, value: string, sentence: string) => {
    const input = field(name);
    const was = input.value;
    input.value = value;
    await press(SAVE);
    const id = input.getAttribute("aria-describedby") ?? "";
    expect([value, document.getElementById(id)?.textContent]).toEqual([
      value,
      sentence,
    ]);
    expect(document.activeElement).toBe(input);
    input.value = was;
  };
  for (const v of ["abc", "-1", "1000001", "1e3"])
    await bad("monthLimit", v, BAD_LIMIT);
  await bad("runLimit", "", BAD_LIMIT);
  for (const v of ["", "0", "31", "1.5", "x"])
    await bad("keepDays", v, BAD_KEEP_DAYS);
  expect(writes()).toEqual([]);
});

it("an unset limit shows its sentence above the list", async () => {
  const { container } = await open(
    "/scheduled/all",
    answers({
      settings: { ...settings, monthLimit: null },
      schedules: [row()],
    }),
    "admin",
  );
  const said = [...container.querySelectorAll("p")].find(
    (p) => p.textContent === SCHEDULES_NO_LIMIT_ADMIN,
  ) as Element;
  const table = container.querySelector("table") as Element;
  expect(
    said.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  document.body.replaceChildren();
  const set = await open("/scheduled/all", answers(), "admin");
  expect(set.text()).not.toContain(SCHEDULES_NO_LIMIT_ADMIN);
  document.body.replaceChildren();
  const stopped = await open(
    "/scheduled/all",
    answers({ settings: { ...settings, stopped: true } }),
    "admin",
  );
  expect(stopped.text()).toContain(SCHEDULES_STOPPED);
});

it("the list names each person, their times, state, last run and cost, and speaks of nobody as you", async () => {
  const ended = { lastEndedAt: "2027-01-11T07:02:00.000Z" };
  const { container } = await open(
    "/scheduled/all",
    answers({
      schedules: [
        row(),
        row({
          id: "s2",
          paused: "person",
          nextDueAt: null,
          lastOutcome: "done",
          ...ended,
          spent: 1_234_567,
        }),
        row({
          id: "s3",
          paused: "failures",
          nextDueAt: null,
          lastOutcome: "failed",
          lastReason: "SANDBOX",
          ...ended,
        }),
        ...["month", "background"].map((lastReason) =>
          row({ id: lastReason, lastOutcome: "skipped", lastReason, ...ended }),
        ),
        row({
          id: "s4",
          userId: "gone",
          lastOutcome: "interrupted",
          lastReason: "access",
          ...ended,
        }),
      ],
    }),
    "admin",
  );
  const cells = [...container.querySelectorAll("tbody tr")].map((tr) =>
    [...tr.querySelectorAll("th, td")].map((c) => c.textContent ?? ""),
  );
  const when = "07:00 on Monday · UTC";
  expect(cells[0]).toEqual([
    "Alice",
    when,
    expect.stringMatching(/^Next: /),
    "",
    "$0.00",
  ]);
  expect(cells[1]?.[2]).toBe(PERSON_PAUSED);
  expect(cells[1]?.[3]).toMatch(/^Done · /);
  expect(cells[1]?.[4]).toBe("$1.24");
  expect(cells[2]?.[2]).toBe(SCHEDULE_PAUSED.failures);
  expect(cells[2]?.[3]).toMatch(/^Failed · /);
  expect(cells[2]?.[3]).toContain(RUN_REASON.SANDBOX);
  expect(cells[3]?.[3]).toMatch(/^Skipped · /);
  expect(cells[4]?.[3]).toMatch(/^Skipped · /);
  expect(cells[5]?.[0]).toBe(UNKNOWN_USER);
  expect(cells[5]?.[3]).toMatch(/^Stopped · /);
  expect(container.querySelector("table")?.textContent).not.toMatch(
    /\byour?\b/i,
  );
});
