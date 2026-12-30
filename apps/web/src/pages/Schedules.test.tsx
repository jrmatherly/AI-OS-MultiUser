import type { Outcome, PausedBy, Reason } from "@aios/core";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ALL_SCHEDULES,
  ANSWER_HIDDEN,
  answersKept,
  CANCEL,
  CARD_HEADING,
  CARD_LINK,
  DELETE,
  DELETE_SCHEDULE,
  FOLDER_AGREE,
  FOLDER_TURN_OFF,
  NO_SCHEDULES,
  PAUSE,
  RESUME,
  RUN_FINISHES,
  RUN_NEW,
  RUN_NOW,
  RUN_OUTCOME,
  RUN_REASON,
  RUN_RUNNING,
  RUN_WAITS,
  SCHEDULE_PAUSED,
  SCHEDULE_REFUSALS,
  SCHEDULED_INTRO,
  SCHEDULED_INTRO_FOLDER,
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
    TURNS: "It needed more than the 20 steps a run may take.",
    EMPTY: "It gave no answer.",
    TOO_LONG: "The answer was too long to keep.",
    late: "It was too late to run, and the next run was near.",
    month: "You have reached your spending limit for this month.",
    background: "You have reached this month's limit for scheduled runs.",
    run: "This run cost more than one run is allowed.",
    restart: "The server restarted.",
    access: "Your access changed.",
    stopped: "An administrator stopped it.",
    locked: "Your personal space was locked before it finished.",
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

it("the page says whether runs read the Automation folder, and turns it off only where there is something to turn off", async () => {
  const seen: unknown[] = [];
  for (const state of ["unavailable", "off", "agree", "on"] as const)
    for (const empty of [true, false]) {
      const { text } = await open("/scheduled", {
        [LIST]: listing({ folder: { state, key: state !== "off", empty } }),
      });
      seen.push([
        state,
        ...[
          SCHEDULED_INTRO,
          SCHEDULED_INTRO_FOLDER,
          FOLDER_AGREE,
          FOLDER_TURN_OFF,
        ].map((s) => text().includes(s)),
      ]);
      document.body.replaceChildren();
    }
  const twice = (row: unknown[]) => [row, row];
  expect(seen).toEqual([
    ...twice(["unavailable", true, false, false, false]),
    ...twice(["off", true, false, false, false]),
    ...twice(["agree", true, false, true, true]),
    ...twice(["on", false, true, false, true]),
  ]);
});

it("the offer shows with one schedule and an empty folder, also with no personal space, and not with two, with a note, or in `unavailable`", async () => {
  const one = [schedule()];
  const offered = async (
    schedules: ReturnType<typeof schedule>[],
    folder: Omit<ReturnType<typeof listing>["folder"], "key">,
  ) => {
    const { container, text } = await open("/scheduled", {
      [LIST]: listing({
        schedules,
        folder: { ...folder, key: folder.state !== "off" },
      }),
    });
    const link = [...container.querySelectorAll("a")].find(
      (a) => a.textContent === CARD_LINK,
    );
    expect(text().includes(CARD_HEADING)).toBe(link !== undefined);
    document.body.replaceChildren();
    return link?.getAttribute("href");
  };
  const to = "/personal/automation/new?draft=card";
  // Someone with no personal space reads `off` and empty too.
  for (const state of ["off", "agree", "on"] as const) {
    expect(await offered(one, { state, empty: true })).toBe(to);
    expect(await offered(one, { state, empty: false })).toBeUndefined();
  }
  const on = { state: "on", empty: true } as const;
  expect(await offered([], on)).toBeUndefined();
  expect(await offered([...one, schedule({ id: "s2" })], on)).toBeUndefined();
  expect(
    await offered(one, { state: "unavailable", empty: true }),
  ).toBeUndefined();
});

it("a schedule shows its days, its zone and its next time in that zone", async () => {
  const { text, container } = await open("/scheduled", {
    [LIST]: listing({
      schedules: [
        // 07:00 in Kolkata is 01:30 by UTC.
        schedule({ zone: "Asia/Kolkata", nextDueAt: "2100-01-15T01:30:00Z" }),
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

it("a second part is named in the list, and one that was stopped by a lock says why and can be started again", async () => {
  const { container } = await open("/scheduled", {
    [LIST]: listing({
      runs: [
        run({
          id: "r3",
          kind: "finish",
          outcome: "interrupted",
          reason: "locked",
        }),
        run({ id: "r2", opened: true, waits: true }),
        run({ id: "r1", opened: true }),
        run({ id: "r0", kind: "finish", opened: true }),
      ],
    }),
  });
  const [stopped, first, plain, second] = lines(container);
  expect(stopped).toMatch(/^Stopped · Morning brief · /);
  expect(stopped).toContain(RUN_FINISHES);
  expect(stopped).toContain(RUN_REASON.locked);
  expect(first).toContain(RUN_WAITS);
  expect(first).not.toContain(RUN_FINISHES);
  expect(plain).not.toContain(RUN_WAITS);
  expect(plain).not.toContain(RUN_FINISHES);
  expect(second).toContain(RUN_FINISHES);
  // The way back to the click.
  const link = container.querySelectorAll("ul.activity li")[1];
  expect(link?.querySelector("a")?.getAttribute("href")).toBe(
    "/scheduled/answers/r2",
  );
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

it("a next time that has passed is not shown, and nothing stands in its place", async () => {
  const missed = "2026-01-02T07:00:00Z";
  const { container } = await open("/scheduled", {
    [LIST]: listing({
      schedules: [
        schedule({ nextDueAt: missed }),
        schedule({ id: "s2", nextDueAt: missed }),
        schedule({ id: "s3" }),
      ],
      runs: [run({ scheduleId: "s2", outcome: null, endedAt: null })],
      state: "stopped",
    }),
  });
  const said = [...container.querySelectorAll('[role="status"]')].map(
    (p) => p.textContent,
  );
  expect(said).toEqual(["", RUN_RUNNING, expect.stringMatching(/^Next: /)]);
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
              nextDueAt: paused ? null : "2100-01-15T07:00:00Z",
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

it("each answer's time names its zone, in the list and on its page", async () => {
  const answers = {
    "GET /api/schedules": listing({
      schedules: [schedule({ zone: "Asia/Kolkata" })],
      runs: [run()],
    }),
    "GET /api/schedules/runs/r1": { answer: "Two." },
  };
  const { container } = await open("/scheduled", answers);
  expect(lines(container)[0]).toMatch(/12:30.* · Asia\/Kolkata$/);
  document.body.replaceChildren();
  const page = await open("/scheduled/answers/r1", answers);
  expect(page.container.querySelector(".meta")?.textContent).toMatch(
    /12:30.* · Asia\/Kolkata$/,
  );
});

it("a background read that fails is quiet and is tried again, and a 404 ends it", async () => {
  vi.useFakeTimers();
  const going = () =>
    Response.json(listing({ runs: [run({ outcome: null, endedAt: null })] }));
  let answer: () => Response = going;
  const { asked, container, press } = await open("/scheduled", {
    "GET /api/schedules": () => answer(),
    "POST /api/schedules/s1/pause": NO_CONTENT,
  });
  const alert = () => container.querySelector('[role="alert"]');
  const wait = () => act(() => vi.advanceTimersByTimeAsync(5_000));
  const focused = document.activeElement;
  answer = () => refusal(500, { code: "INTERNAL" });
  await wait();
  await wait();
  expect(asked()).toHaveLength(3);
  expect(alert()).toBeNull();
  expect(document.activeElement).toBe(focused);

  // The person's own act, and then the read after it, which fails.
  await press(PAUSE);
  expect(alert()?.textContent).toBe("The server's words");

  answer = () => Response.json(listing({ runs: [run()] }));
  await wait();
  expect(lines(container)[0]).toMatch(/^New/);
  expect(alert()).toBeNull();
  document.body.replaceChildren();

  answer = going;
  const second = await open("/scheduled", {
    "GET /api/schedules": () => answer(),
  });
  answer = () => refusal(404, { code: "NOT_FOUND" });
  await wait();
  expect(second.container.querySelector("h1")?.textContent).toBe("Not found");
  const reads = second.asked().length;
  await wait();
  expect(second.asked()).toHaveLength(reads);
});

it("a first read that fails says so", async () => {
  const { container } = await open("/scheduled", {
    [LIST]: refusal(500, { code: "INTERNAL" }),
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "The server's words",
  );
});

it("the page reads no more once it is left, also when left during a read", async () => {
  vi.useFakeTimers();
  const going = () =>
    Response.json(listing({ runs: [run({ outcome: null, endedAt: null })] }));
  for (const during of [false, true]) {
    let answer: () => Response | Promise<Response> = going;
    let finish = () => {};
    const { asked, router } = await open("/scheduled", {
      [LIST]: () => answer(),
    });
    if (during) {
      answer = () =>
        new Promise<Response>((resolve) => {
          finish = () => resolve(going());
        });
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      answer = going;
    }
    await act(() => router.navigate("/scheduled/new"));
    await act(async () => finish());
    const reads = asked().length;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect([during, asked().length]).toEqual([during, reads]);
    document.body.replaceChildren();
  }
});

it("a second press while an act is under way sends nothing, and a Delete question opened meanwhile stays", async () => {
  let finish = () => {};
  const { press, writes, text } = await open("/scheduled", {
    [LIST]: listing(),
    "POST /api/schedules/s1/pause": () =>
      new Promise<Response>((resolve) => {
        finish = () => resolve(NO_CONTENT());
      }),
  });
  await press(PAUSE);
  await press(PAUSE);
  await press(RUN_NOW);
  expect(writes()).toHaveLength(1);
  await press(DELETE);
  expect(text()).toContain(DELETE_SCHEDULE);
  await act(async () => finish());
  expect(text()).toContain(DELETE_SCHEDULE);
  await press(CANCEL);
  await press(PAUSE);
  expect(writes()).toHaveLength(2);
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

it("a refused delete shows the error and keeps the schedule in the list", async () => {
  const { press, container } = await open("/scheduled", {
    [LIST]: listing(),
    "DELETE /api/schedules/s1": refusal(500, { code: "INTERNAL" }),
  });
  await press(DELETE);
  await press(DELETE);
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.querySelector("section h2")?.textContent).toBe(
    "Morning brief",
  );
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
