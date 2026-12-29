import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  BAD_KEEP_DAYS,
  BAD_LIMIT,
  CANCEL,
  PERSON_PAUSED,
  RUN_REASON,
  SAVE,
  SCHEDULE_PAUSED,
  SCHEDULES_NO_LIMIT_ADMIN,
  SCHEDULES_STOPPED,
  SETTINGS_CHANGED,
  UNKNOWN_USER,
} from "../copy";
import type { Overview } from "./ScheduleAdmin";
import { NO_CONTENT, open, refusal } from "./test-schedules";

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
  // Far off, because a time that has passed is not shown.
  nextDueAt: "2100-01-18T07:00:00.000Z",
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
  const both = { runLimit: 500_000, keepDays: 7 };
  const first = { stopped: true, monthLimit: 4_200_000, ...both };
  let stored = settings;
  const { field, press, writes } = await open(
    "/scheduled/all",
    {
      ...answers(),
      "GET /api/admin/schedules": () =>
        Response.json({ settings: stored, schedules: [] }),
      "PUT /api/admin/schedules/settings": () => {
        stored = first;
        return NO_CONTENT();
      },
    },
    "admin",
  );
  expect(field("monthLimit").value).toBe("5");
  field("monthLimit").value = "4.2";
  field("runLimit").value = "0.5";
  field("keepDays").value = "7";
  await act(async () => field("stopped").click());
  await press(SAVE);
  // The kept days are fewer, so it asks.
  await press(SAVE);
  // An empty monthly limit is no limit set, so nothing runs. More kept days ask nothing.
  field("monthLimit").value = " ";
  field("keepDays").value = "8";
  await act(async () => field("stopped").click());
  await press(SAVE);
  const path = "/api/admin/schedules/settings";
  expect(writes()).toEqual([
    ["PUT", path, { ...first, was: settings }],
    [
      "PUT",
      path,
      {
        ...both,
        stopped: false,
        monthLimit: null,
        keepDays: 8,
        was: first,
      },
    ],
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

it("two quick presses of Save send one request", async () => {
  let finish = () => {};
  const { press, writes } = await open(
    "/scheduled/all",
    {
      ...answers(),
      "PUT /api/admin/schedules/settings": () =>
        new Promise<Response>((resolve) => {
          finish = () => resolve(NO_CONTENT());
        }),
    },
    "admin",
  );
  await press(SAVE);
  await press(SAVE);
  expect(writes()).toHaveLength(1);
  await act(async () => finish());
  await press(SAVE);
  expect(writes()).toHaveLength(2);
});

it("after a save the fields show what was stored, and the keyboard keeps its place", async () => {
  let stored = settings;
  let status = 500;
  const { field, press, container } = await open(
    "/scheduled/all",
    {
      ...answers(),
      "GET /api/admin/schedules": () =>
        Response.json({ settings: stored, schedules: [] }),
      "PUT /api/admin/schedules/settings": () => {
        if (status === 204) stored = { ...settings, runLimit: 0 };
        return new Response(null, { status });
      },
    },
    "admin",
  );
  const input = field("runLimit");
  input.value = "0.0000004";
  field("keepDays").value = "030";
  const save = container.querySelector('[type="submit"]') as HTMLElement;
  save.focus();
  await press(SAVE);
  // A save that failed says so, and leaves what was typed.
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(input.value).toBe("0.0000004");
  status = 204;
  save.focus();
  await press(SAVE);
  expect([input.value, field("keepDays").value]).toEqual(["0", "30"]);
  expect(field("runLimit")).toBe(input);
  expect(document.activeElement).toBe(save);
});

it("a save says so, and a later one that fails does not", async () => {
  let status = 204;
  const { press, container } = await open(
    "/scheduled/all",
    {
      ...answers(),
      "PUT /api/admin/schedules/settings": () => new Response(null, { status }),
    },
    "admin",
  );
  const said = () =>
    [...container.querySelectorAll('[role="status"]')].some(
      (e) => e.textContent === "Settings saved.",
    );
  expect(said()).toBe(false);
  await press(SAVE);
  expect(said()).toBe(true);
  status = 500;
  await press(SAVE);
  expect(said()).toBe(false);
});

it("fewer kept days ask first, and Cancel sends nothing", async () => {
  const { container, field, press, text, writes } = await open(
    "/scheduled/all",
    answers(),
    "admin",
  );
  const asks =
    "Saving deletes answers older than 1 day. This cannot be undone.";
  field("keepDays").value = "1";
  field("runLimit").value = "2";
  await press(SAVE);
  expect(text()).toContain(asks);
  expect(document.activeElement?.textContent).toBe(asks);
  expect(writes()).toEqual([]);
  await press(CANCEL);
  expect(text()).not.toContain(asks);
  expect(document.activeElement).toBe(field("keepDays"));
  expect([field("keepDays").value, field("runLimit").value]).toEqual([
    "1",
    "2",
  ]);
  expect(writes()).toEqual([]);

  await press(SAVE);
  await press(SAVE);
  expect(text()).not.toContain(asks);
  expect(document.activeElement).toBe(
    container.querySelector('[type="submit"]'),
  );
  expect(writes()).toMatchObject([
    ["PUT", expect.any(String), { keepDays: 1, runLimit: 2_000_000 }],
  ]);
});

it("after a save whose reload fails, the question goes by what was saved", async () => {
  let reads = 0;
  const { field, press, text, writes } = await open(
    "/scheduled/all",
    {
      ...answers(),
      "GET /api/admin/schedules": () =>
        reads++ === 0
          ? Response.json({ settings, schedules: [] })
          : new Response(null, { status: 500 }),
    },
    "admin",
  );
  field("keepDays").value = "7";
  await press(SAVE);
  await press(SAVE);
  field("keepDays").value = "20";
  await press(SAVE);
  expect(text()).not.toContain("Saving deletes answers");
  expect(writes()).toMatchObject([
    ["PUT", expect.any(String), { keepDays: 7 }],
    ["PUT", expect.any(String), { keepDays: 20 }],
  ]);
});

it("each save sends the settings the page last read", async () => {
  // The server rounds, so what it stored is not what was sent.
  const rounded = { ...settings, runLimit: 3_000_000 };
  let stored = settings;
  const { field, press, writes } = await open(
    "/scheduled/all",
    {
      ...answers(),
      "GET /api/admin/schedules": () =>
        Response.json({ settings: stored, schedules: [] }),
      "PUT /api/admin/schedules/settings": () => {
        stored = rounded;
        return NO_CONTENT();
      },
    },
    "admin",
  );
  field("runLimit").value = "2.5";
  await press(SAVE);
  await press(SAVE);
  expect(writes()).toMatchObject([
    ["PUT", expect.any(String), { runLimit: 2_500_000, was: settings }],
    ["PUT", expect.any(String), { was: rounded }],
  ]);
});

it("settings that changed meanwhile are shown, with a sentence, and nothing typed is sent again", async () => {
  let reads = 0;
  const { container, field, press, text, writes } = await open(
    "/scheduled/all",
    {
      ...answers(),
      "GET /api/admin/schedules": () =>
        Response.json({
          settings: { ...settings, keepDays: reads++ === 0 ? 7 : 30 },
          schedules: [],
        }),
      "PUT /api/admin/schedules/settings": refusal(409, {
        code: "SETTINGS_CHANGED",
      }),
    },
    "admin",
  );
  field("keepDays").value = "10";
  await press(SAVE);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    SETTINGS_CHANGED,
  );
  expect(field("keepDays").value).toBe("30");
  expect(text()).not.toContain("Settings saved.");
  expect(writes()).toHaveLength(1);
});

it("a refused save whose reload fails does not say that the settings below are in use", async () => {
  let reads = 0;
  const { container, press, writes } = await open(
    "/scheduled/all",
    {
      ...answers(),
      "GET /api/admin/schedules": () =>
        reads++ === 0
          ? Response.json({ settings, schedules: [] })
          : refusal(500, { code: "INTERNAL" }),
      "PUT /api/admin/schedules/settings": refusal(409, {
        code: "SETTINGS_CHANGED",
      }),
    },
    "admin",
  );
  await press(SAVE);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "The server's words",
  );
  expect(writes()).toHaveLength(1);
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

it("a next time that has passed is not in the list, and nothing stands in its place", async () => {
  const { container } = await open(
    "/scheduled/all",
    answers({
      settings: { ...settings, stopped: true },
      schedules: [
        row({ nextDueAt: "2026-01-05T07:00:00.000Z" }),
        row({ id: "s2" }),
      ],
    }),
    "admin",
  );
  const states = [...container.querySelectorAll("tbody tr")].map(
    (tr) => tr.querySelectorAll("th, td")[2]?.textContent,
  );
  expect(states).toEqual(["", expect.stringMatching(/^Next: /)]);
});

it("a run that a lock ended shows no reason", async () => {
  const { container } = await open(
    "/scheduled/all",
    answers({
      schedules: [
        row({
          lastOutcome: "interrupted",
          lastReason: "locked",
          lastEndedAt: "2027-01-11T07:02:00.000Z",
        }),
      ],
    }),
    "admin",
  );
  const last = container.querySelectorAll("tbody td")[2]?.textContent;
  expect(last).toMatch(/^Stopped · .*[AP]M$/);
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
        row({
          id: "s5",
          lastOutcome: "failed",
          lastReason: "NEWER",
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
  // One a newer server sends, which this page has no sentence for.
  expect(cells[6]?.[3]).toMatch(/^Failed · .*[AP]M$/);
  expect(container.querySelector("table")?.textContent).not.toMatch(
    /\byour?\b/i,
  );
});
