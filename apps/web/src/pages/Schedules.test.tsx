import type { Outcome, PausedBy, Reason } from "@aios/core";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ALL_SCHEDULES,
  ANSWER_HIDDEN,
  answersKept,
  CANCEL,
  DELETE,
  DELETE_SCHEDULE,
  NO_SCHEDULES,
  PAUSE,
  RESUME,
  RUN_NEW,
  RUN_NOW,
  RUN_OUTCOME,
  RUN_REASON,
  RUN_RUNNING,
  SCHEDULE_PAUSED,
  SCHEDULE_REFUSALS,
  SCHEDULES_NO_LIMIT,
  SCHEDULES_NO_LIMIT_ADMIN,
  SCHEDULES_STOPPED,
  scheduled,
} from "../copy";
import {
  listing,
  NO_CONTENT,
  open,
  refusal,
  run,
  schedule,
} from "./test-schedules";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const LIST = "GET /api/schedules";
/** The answers' lines, as read. */
const lines = (c: HTMLElement) =>
  [...c.querySelectorAll("ul.activity li")].map((li) => li.textContent ?? "");

it("each state, outcome and reason has its sentence", async () => {
  // Typed by core's unions both ways, so a new member or one that went fails the type check.
  const paused = {
    person: "You paused this.",
    failures: "Paused after three failures in a row.",
    unread: "Paused because no answer was opened for 30 days.",
    zone: "Paused because the time zone is not known.",
  } satisfies Record<PausedBy, string>;
  const outcomes = {
    done: "Done",
    failed: "Failed",
    skipped: "Skipped",
    interrupted: "Stopped",
  } satisfies Record<Outcome, string>;
  const reasons = {
    SANDBOX: "The assistant could not start.",
    MODEL: "The model did not answer.",
    TIMEOUT: "It took too long.",
    EMPTY: "It gave no answer.",
    TOO_LONG: "The answer was too long to keep.",
    late: "It was too late to run, and the next run was near.",
    month: "You have reached your spending limit for this month.",
    background: "You have reached this month's limit for scheduled runs.",
    run: "This run cost more than one run is allowed.",
    restart: "The server restarted.",
    access: "Your access changed.",
    stopped: "An administrator stopped it.",
  } satisfies Record<Reason, string>;
  expect(SCHEDULE_PAUSED).toEqual(paused);
  expect(RUN_OUTCOME).toEqual(outcomes);
  expect(RUN_REASON).toEqual(reasons);

  const causes = Object.keys(paused) as PausedBy[];
  const why = Object.keys(reasons) as Reason[];
  const { container } = await open("/scheduled", {
    [LIST]: listing({
      schedules: causes.map((p) =>
        schedule({ id: p, name: p, paused: p, nextDueAt: null }),
      ),
      runs: [
        run({ id: "new", scheduleId: "person" }),
        run({ id: "read", scheduleId: "person", opened: true }),
        run({ id: "go", scheduleId: "person", outcome: null, endedAt: null }),
        ...(["failed", "skipped", "interrupted"] as const).map((outcome) =>
          run({ id: outcome, scheduleId: "person", outcome, reason: "late" }),
        ),
        ...why.map((reason) =>
          run({ id: reason, scheduleId: "person", outcome: "failed", reason }),
        ),
      ],
    }),
  });
  for (const p of causes) {
    const section = container.querySelector(
      `[aria-labelledby="schedule-${p}"]`,
    );
    expect(section?.textContent).toContain(paused[p]);
  }
  const said = lines(container);
  expect(said[0]).toMatch(/^New · person · /);
  expect(said[1]).toMatch(/^Done · person · /);
  expect(said[2]).toMatch(/^Running · person · /);
  expect(said[3]).toMatch(/^Failed · /);
  expect(said[4]).toMatch(/^Skipped · /);
  expect(said[5]).toMatch(/^Stopped · /);
  why.forEach((r, i) => {
    expect(said[6 + i]).toContain(reasons[r]);
  });
});

it("a schedule shows its days, its zone and its next time in that zone", async () => {
  const { text, container } = await open("/scheduled", {
    [LIST]: listing({
      schedules: [
        // 07:00 in Kolkata is 01:30 by UTC.
        schedule({ zone: "Asia/Kolkata", nextDueAt: "2027-01-15T01:30:00Z" }),
        schedule({ id: "s2", days: [1, 2, 3, 4, 5, 6, 7] }),
        // A zone this browser does not know.
        schedule({ id: "s3", zone: "Mars/Base" }),
      ],
      runs: [run()],
      keepDays: 1,
    }),
  });
  expect(text()).toContain("07:00 on Monday and Friday · Asia/Kolkata");
  const next = container.querySelector('[role="status"]')?.textContent;
  expect(next).toMatch(/^Next: .*7:00/);
  expect(text()).toContain("07:00, every day · UTC");
  expect(text()).toMatch(/Next: [^:]*7:00[^:]*UTC/);
  expect(text()).toContain("Answers are deleted after 1 day.");
  expect(answersKept(30)).toBe("Answers are deleted after 30 days.");
  expect(container.querySelector("h1")?.textContent).toBe(scheduled(1));
  expect(scheduled(1)).toBe("Scheduled (1 new)");
});

it("an answer is a link, and a hidden one is its sentence", async () => {
  const { container } = await open("/scheduled", {
    [LIST]: listing({
      runs: [
        run(),
        run({ id: "r2", hidden: true }),
        run({ id: "r3", outcome: "failed", reason: "MODEL" }),
      ],
    }),
  });
  const [seen, hidden, failed] = [
    ...container.querySelectorAll("ul.activity li"),
  ];
  expect(seen?.querySelector("a")?.getAttribute("href")).toBe(
    "/scheduled/answers/r1",
  );
  expect(seen?.textContent).toContain(RUN_NEW);
  expect(hidden?.querySelector("a")).toBeNull();
  expect(hidden?.textContent).toContain(ANSWER_HIDDEN);
  expect(hidden?.textContent).not.toContain(RUN_NEW);
  expect(failed?.querySelector("a")).toBeNull();
  // A hidden answer is not counted as new.
  expect(container.querySelector("h1")?.textContent).toBe(scheduled(1));
});

it("the page says why nothing runs, to an administrator in their own words", async () => {
  const none = { schedules: [], runs: [] };
  const seen = async (
    state: "stopped" | "no-limit",
    role: "member" | "admin",
  ) => {
    const { text } = await open(
      "/scheduled",
      { [LIST]: listing({ ...none, state }) },
      role,
    );
    return text();
  };
  const member = await seen("no-limit", "member");
  expect(member).toContain(SCHEDULES_NO_LIMIT);
  expect(member).toContain(NO_SCHEDULES);
  expect(member).not.toContain(ALL_SCHEDULES);
  const admin = await seen("no-limit", "admin");
  expect(admin).toContain(SCHEDULES_NO_LIMIT_ADMIN);
  expect(admin).not.toContain(SCHEDULES_NO_LIMIT);
  expect(admin).toContain(ALL_SCHEDULES);
  expect(await seen("stopped", "member")).toContain(SCHEDULES_STOPPED);
});

it("Run now, Pause and Resume send their request and read the list again", async () => {
  let paused: "person" | null = null;
  let running = false;
  const { press, writes, container } = await open("/scheduled", {
    [LIST]: () =>
      Response.json(
        listing({
          schedules: [
            schedule({
              paused,
              nextDueAt: paused ? null : "2027-01-15T07:00:00Z",
            }),
          ],
          runs: running ? [run({ outcome: null, endedAt: null })] : [],
        }),
      ),
    "POST /api/schedules/s1/pause": () => {
      paused = "person";
      return NO_CONTENT();
    },
    "POST /api/schedules/s1/resume": () => {
      paused = null;
      return NO_CONTENT();
    },
    "POST /api/schedules/s1/run": () => {
      running = true;
      return Response.json({ run: "r1" }, { status: 202 });
    },
  });
  const status = () => container.querySelector('[role="status"]')?.textContent;
  await press(PAUSE);
  expect(status()).toBe(SCHEDULE_PAUSED.person);
  await press(RESUME);
  expect(status()).toMatch(/^Next: /);
  await press(RUN_NOW);
  expect(status()).toContain(RUN_RUNNING);
  expect(writes().map(([, url]) => url)).toEqual([
    "/api/schedules/s1/pause",
    "/api/schedules/s1/resume",
    "/api/schedules/s1/run",
  ]);
});

it("while a run goes the page reads the list again, and stops when it ends", async () => {
  vi.useFakeTimers();
  let ended = false;
  const { asked, container } = await open("/scheduled", {
    [LIST]: () =>
      Response.json(
        listing({
          runs: [ended ? run() : run({ outcome: null, endedAt: null })],
        }),
      ),
  });
  expect(lines(container)[0]).toMatch(/^Running/);
  ended = true;
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(lines(container)[0]).toMatch(/^New/);
  const reads = asked().length;
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(asked()).toHaveLength(reads);
});

it("a refused act shows its sentence", async () => {
  const cases = [
    [409, "SCHEDULE_BUSY"],
    [409, "SCHEDULES_OFF"],
    [503, "SCHEDULES_FULL"],
    [409, "TOO_MANY_SCHEDULES"],
  ] as const;
  for (const [status, code] of cases) {
    const { press, container } = await open("/scheduled", {
      [LIST]: listing(),
      "POST /api/schedules/s1/run": refusal(status, { code }),
    });
    await press(RUN_NOW);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      SCHEDULE_REFUSALS[code],
    );
    document.body.replaceChildren();
  }
});

it("deleting asks first", async () => {
  let there = true;
  const { press, writes, text } = await open("/scheduled", {
    [LIST]: () =>
      Response.json(listing({ schedules: there ? [schedule()] : [] })),
    "DELETE /api/schedules/s1": () => {
      there = false;
      return NO_CONTENT();
    },
  });
  await press(DELETE);
  expect(text()).toContain(DELETE_SCHEDULE);
  expect(text()).toContain("Morning brief");
  expect(writes()).toEqual([]);
  await press(CANCEL);
  expect(text()).not.toContain(DELETE_SCHEDULE);
  expect(writes()).toEqual([]);
  await press(DELETE);
  await press(DELETE);
  expect(writes()).toEqual([["DELETE", "/api/schedules/s1"]]);
  expect(text()).toContain(NO_SCHEDULES);
});

it("with scheduled runs off each page is the not-found page", async () => {
  for (const path of ["", "/new", "/s1", "/answers/r1", "/all"]) {
    const { container } = await open(`/scheduled${path}`, {}, "owner");
    expect([path, container.querySelector("h1")?.textContent]).toEqual([
      path,
      "Not found",
    ]);
    document.body.replaceChildren();
  }
});
