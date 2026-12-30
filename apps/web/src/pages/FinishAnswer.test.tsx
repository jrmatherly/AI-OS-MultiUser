import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import {
  ANSWER_LOCKED,
  FINISH,
  FINISH_HINT,
  FINISH_LOCKED,
  NOTICE_AGREE,
  NOTICE_CHANGED,
  NOTICE_HEADING,
  NOTICE_NOT_NOW,
  noticeHost,
  RUN_REASON,
  RUN_RUNNING,
  SCHEDULE_REFUSALS,
  UNLOCK,
} from "../copy";
import * as personal from "../personal";
import type { Run } from "./Schedules";
import {
  ESCROW,
  listing,
  NO_CONTENT,
  open,
  refusal,
  run,
  status,
} from "./test-schedules";

beforeEach(() => {
  vi.spyOn(personal, "openWithPassphrase").mockImplementation(
    async () => new Uint8Array(32),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const FIRST = "/scheduled/answers/r1";
const CLICK = ["POST", "/api/schedules/runs/r1/finish"];

/** The server's side of an answer that waits, which a test can change. */
function server(over: { unlocked?: boolean; agreed?: string } = {}) {
  const w = {
    unlocked: over.unlocked ?? true,
    /** The notice of now, and the one the person has agreed to. */
    version: "v1",
    agreed: over.agreed ?? "v1",
    runs: [run({ opened: true, waits: true })] as Run[],
    answers: {} as Parameters<typeof open>[1],
    /** Ends the second part. */
    end(more: Partial<Run>) {
      w.runs = w.runs.map((r) => (r.id === "r2" ? { ...r, ...more } : r));
    },
  };
  const locked = () => refusal(423, { code: "PERSONAL_LOCKED" });
  w.answers = {
    "GET /api/schedules": () =>
      Response.json(
        listing({ runs: w.runs, space: w.unlocked ? "unlocked" : "locked" }),
      ),
    "GET /api/schedules/runs/r1": { answer: "Without your notes." },
    "GET /api/schedules/runs/r2": () =>
      w.unlocked ? Response.json({ answer: "With your notes." }) : locked(),
    "POST /api/schedules/runs/r1/finish": () => {
      if (!w.unlocked) return locked();
      if (w.agreed !== w.version)
        return refusal(409, { code: "NOTICE_CHANGED" });
      w.runs = [
        run({ id: "r2", kind: "finish", outcome: null, endedAt: null }),
        ...w.runs.map((r) => ({ ...r, waits: false })),
      ];
      return Response.json({ run: "r2" }, { status: 202 });
    },
    "GET /api/assistant": () =>
      Response.json({
        notice: {
          host: `${w.version}.example.com`,
          operator: "Ask first.",
          version: w.version,
        },
      }),
    "POST /api/assistant/notice": (body) => {
      const { version } = body as { version: string };
      if (version !== w.version)
        return refusal(409, { code: "NOTICE_CHANGED" });
      w.agreed = version;
      return NO_CONTENT();
    },
    "GET /api/personal/status": () => Response.json(status(w.unlocked)),
    "GET /api/personal/escrow": ESCROW,
    "POST /api/personal/unlock": () => {
      w.unlocked = true;
      return NO_CONTENT();
    },
  };
  return w;
}

const h1 = (c: HTMLElement) => c.querySelector("h1");
const alerts = (c: HTMLElement) =>
  [...c.querySelectorAll('[role="alert"]')].map((a) => a.textContent);

it("an answer that waits offers the unlock while locked and the click once unlocked", async () => {
  const w = server({ unlocked: false });
  const { container, text, press, field, writes } = await open(
    FIRST,
    w.answers,
  );
  expect(text()).toContain("Without your notes.");
  expect(text()).toContain(FINISH_LOCKED);
  expect(text()).not.toContain(FINISH);

  await press(UNLOCK);
  expect(h1(container)?.textContent).toBe("Unlock your personal space");
  expect(document.activeElement).toBe(h1(container));
  expect(container.querySelectorAll("main")).toHaveLength(1);
  // The first answer is not what is locked.
  expect(text()).not.toContain(ANSWER_LOCKED);

  field("passphrase").value = "a passphrase of mine";
  await press("Unlock");
  expect(text()).toContain("Without your notes.");
  expect(text()).not.toContain(FINISH_LOCKED);
  expect(text()).toContain(FINISH_HINT);
  expect(document.activeElement).toBe(h1(container));
  // Unlocking starts nothing by itself.
  expect(writes().map(([, url]) => url)).toEqual(["/api/personal/unlock"]);
  await press(FINISH);
  expect(writes().at(-1)?.slice(0, 2)).toEqual(CLICK);
});

it("an answer that does not wait offers nothing", async () => {
  const w = server();
  w.runs = [run({ opened: true })];
  const { text } = await open(FIRST, w.answers);
  expect(text()).toContain("Without your notes.");
  expect(text()).not.toContain(FINISH);
  expect(text()).not.toContain(FINISH_LOCKED);
});

it("the click goes to the new answer, which appears when the run ends", async () => {
  vi.useFakeTimers();
  const w = server();
  const { container, router, text, press } = await open(FIRST, w.answers);
  await press(FINISH);
  expect(router.state.location.pathname).toBe("/scheduled/answers/r2");
  expect(h1(container)?.textContent).toBe("Morning brief");
  expect(document.activeElement).toBe(h1(container));
  expect(text()).toContain(RUN_RUNNING);
  expect(text()).not.toContain("Without your notes.");
  w.end({ outcome: "done", endedAt: "2027-01-11T09:00:00.000Z" });
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(text()).toContain("With your notes.");
  expect(text()).not.toContain(RUN_RUNNING);
  expect(document.activeElement).toBe(h1(container));
});

it("a second part that a lock stopped says so on its page, and the first answer offers the click again", async () => {
  vi.useFakeTimers();
  const w = server();
  const { router, text, press } = await open(FIRST, w.answers);
  await press(FINISH);
  w.unlocked = false;
  w.end({ outcome: "interrupted", reason: "locked" });
  w.runs = w.runs.map((r) => (r.id === "r1" ? { ...r, waits: true } : r));
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(text()).toContain(RUN_REASON.locked);
  await act(() => router.navigate(FIRST));
  expect(text()).toContain("Without your notes.");
  expect(text()).toContain(FINISH_LOCKED);
});

it("a click whose answer comes after the person left does not bring them back", async () => {
  const w = server();
  let finish = () => {};
  w.answers["POST /api/schedules/runs/r1/finish"] = () =>
    new Promise<Response>((resolve) => {
      finish = () => resolve(Response.json({ run: "r2" }, { status: 202 }));
    });
  const { router, press, writes } = await open(FIRST, w.answers);
  await press(FINISH);
  await press(FINISH);
  expect(writes()).toHaveLength(1);
  await act(() => router.navigate("/scheduled"));
  await act(async () => finish());
  expect(router.state.location.pathname).toBe("/scheduled");
});

it("a notice that is not agreed to is shown, and agreeing finishes the answer", async () => {
  const w = server({ agreed: "v0" });
  const { container, router, text, press, writes } = await open(
    FIRST,
    w.answers,
  );
  await press(FINISH);
  expect(text()).toContain(noticeHost("v1.example.com"));
  // They may never have seen another one.
  expect(text()).not.toContain(NOTICE_CHANGED);
  expect(document.activeElement?.textContent).toBe(NOTICE_HEADING);

  // It changes while they read it.
  w.version = "v2";
  await press(NOTICE_AGREE);
  expect(alerts(container)).toEqual([NOTICE_CHANGED]);
  expect(text()).toContain(noticeHost("v2.example.com"));
  expect(router.state.location.pathname).toBe(FIRST);

  await press(NOTICE_AGREE);
  expect(router.state.location.pathname).toBe("/scheduled/answers/r2");
  expect(writes()).toEqual([
    [...CLICK, {}],
    ["POST", "/api/assistant/notice", { version: "v1" }],
    ["POST", "/api/assistant/notice", { version: "v2" }],
    [...CLICK, {}],
  ]);
});

it("Not now sends nothing", async () => {
  const w = server({ agreed: "v0" });
  const { router, text, press, writes } = await open(FIRST, w.answers);
  await press(FINISH);
  await press(NOTICE_NOT_NOW);
  expect(text()).not.toContain(NOTICE_HEADING);
  expect(document.activeElement?.textContent).toBe(FINISH);
  expect(writes()).toHaveLength(1);

  // Pressed too late: the agreement is on its way, and what follows it goes on.
  const works = w.answers["POST /api/assistant/notice"] as (
    body: unknown,
  ) => Response;
  let answer = () => {};
  w.answers["POST /api/assistant/notice"] = (body) =>
    new Promise<Response>((resolve) => {
      answer = () => resolve(works(body));
    });
  await press(FINISH);
  await press(NOTICE_AGREE);
  await press(NOTICE_NOT_NOW);
  expect(text()).toContain(NOTICE_HEADING);
  await act(async () => answer());
  expect(router.state.location.pathname).toBe("/scheduled/answers/r2");
});

it("a click on an answer that no longer waits says so and reads the list again", async () => {
  // Finished or replaced elsewhere, or personal notes were switched off.
  for (const [code, http] of [
    ["NOT_WAITING", 409],
    ["NOT_FOUND", 404],
  ] as const) {
    const w = server();
    w.answers["POST /api/schedules/runs/r1/finish"] = () => {
      w.runs = [run({ opened: true })];
      return refusal(http, { code });
    };
    const { container, text, press } = await open(FIRST, w.answers);
    await press(FINISH);
    expect(alerts(container)).toEqual([SCHEDULE_REFUSALS.NOT_WAITING]);
    expect(document.activeElement?.textContent).toBe(
      SCHEDULE_REFUSALS.NOT_WAITING,
    );
    expect(text()).not.toContain(FINISH);
    expect(text()).toContain("Without your notes.");
    document.body.replaceChildren();
  }
});

it("a click that is refused for now says why and can be pressed again", async () => {
  for (const [code, http, said] of [
    ["SCHEDULE_BUSY", 409, SCHEDULE_REFUSALS.SCHEDULE_BUSY],
    ["SCHEDULES_OFF", 409, SCHEDULE_REFUSALS.SCHEDULES_OFF],
    ["SCHEDULES_FULL", 503, SCHEDULE_REFUSALS.SCHEDULES_FULL],
    ["INTERNAL", 500, "The server's words"],
  ] as const) {
    const w = server();
    const works = w.answers["POST /api/schedules/runs/r1/finish"] as object;
    w.answers["POST /api/schedules/runs/r1/finish"] = refusal(http, { code });
    const { container, router, press, asked } = await open(FIRST, w.answers);
    const reads = () => asked().filter((u) => u === "/api/schedules").length;
    const before = reads();
    await press(FINISH);
    expect(alerts(container)).toEqual([said]);
    expect(reads()).toBe(before + 1);
    w.answers["POST /api/schedules/runs/r1/finish"] = works;
    await press(FINISH);
    expect(router.state.location.pathname).toBe("/scheduled/answers/r2");
    document.body.replaceChildren();
  }
});

it("a click after the space was locked leads to the unlock, and back to the click", async () => {
  const w = server();
  const { container, text, press, field } = await open(FIRST, w.answers);
  w.unlocked = false;
  await press(FINISH);
  expect(h1(container)?.textContent).toBe("Unlock your personal space");
  expect(alerts(container)).toEqual([]);
  field("passphrase").value = "a passphrase of mine";
  await press("Unlock");
  expect(text()).toContain(FINISH);
});

it("an unlock whose status cannot be read says why, and leaves the answer there", async () => {
  const w = server({ unlocked: false });
  w.answers["GET /api/personal/status"] = refusal(500, { code: "INTERNAL" });
  const { container, text, press } = await open(FIRST, w.answers);
  await press(UNLOCK);
  expect(alerts(container)).toEqual(["The server's words"]);
  expect(text()).toContain("Without your notes.");
  expect(text()).toContain(FINISH_LOCKED);
});

it("unlocking on a first answer that used no folder, and after a wrong recovery code, each lead to the click", async () => {
  const w = server({ unlocked: false });
  const { container, text, press, field, asked } = await open(FIRST, w.answers);
  await press(UNLOCK);
  // A wrong code reads the status again, since it may have been spent.
  vi.spyOn(personal, "newKek").mockResolvedValue({} as personal.NewKek);
  vi.spyOn(personal, "openWithCode").mockRejectedValue(
    new ApiError(400, "RECOVERY_INVALID", "no", null),
  );
  const lists = () => asked().filter((u) => u === "/api/schedules").length;
  const before = lists();
  field("code").value = "wrong";
  for (const name of ["passphrase", "again"])
    for (const f of container.querySelectorAll<HTMLInputElement>(
      `[name="${name}"][autocomplete="new-password"]`,
    ))
      f.value = "violet harbour lantern 42";
  await press("Unlock with a recovery code");
  expect(alerts(container)).toEqual([
    "That recovery code is not one of yours.",
  ]);
  expect(lists()).toBe(before);
  expect(h1(container)?.textContent).toBe("Unlock your personal space");

  field("passphrase").value = "a passphrase of mine";
  await press("Unlock");
  expect(text()).toContain("Without your notes.");
  expect(text()).toContain(FINISH);
});

it("a click after Not now shows the notice without saying that it changed", async () => {
  const w = server({ agreed: "v0" });
  const { container, text, press } = await open(FIRST, w.answers);
  await press(FINISH);
  w.version = "v2";
  await press(NOTICE_AGREE);
  expect(alerts(container)).toEqual([NOTICE_CHANGED]);
  await press(NOTICE_NOT_NOW);
  await press(FINISH);
  expect(text()).toContain(noticeHost("v2.example.com"));
  expect(alerts(container)).toEqual([]);
});

it("Unlock on a space that another tab unlocked gives the focus to the click", async () => {
  const w = server({ unlocked: false });
  const { press } = await open(FIRST, w.answers);
  w.unlocked = true;
  await press(UNLOCK);
  expect(document.activeElement?.textContent).toBe(FINISH);
});

it("unlocking to finish does not read the answer on the page again", async () => {
  const w = server({ unlocked: false });
  const { container, text, press, field, asked } = await open(FIRST, w.answers);
  const reads = () =>
    asked().filter((u) => u === "/api/schedules/runs/r1").length;
  const before = reads();
  await press(UNLOCK);
  w.answers["GET /api/schedules/runs/r1"] = refusal(500, { code: "INTERNAL" });
  field("passphrase").value = "a passphrase of mine";
  await press("Unlock");
  expect(text()).toContain("Without your notes.");
  expect(text()).toContain(FINISH);
  expect(alerts(container)).toEqual([]);
  expect(reads()).toBe(before);
});

it("a click that fails, and then the list too, says so once", async () => {
  const w = server();
  w.answers["POST /api/schedules/runs/r1/finish"] = () => {
    w.answers["GET /api/schedules"] = refusal(500, { code: "INTERNAL" });
    return refusal(500, { code: "INTERNAL" });
  };
  const { container, press } = await open(FIRST, w.answers);
  await press(FINISH);
  expect(alerts(container)).toEqual(["The server's words"]);
});

it("the sentence about a running schedule goes when the run ends, and another refusal's stays", async () => {
  vi.useFakeTimers();
  for (const [code, after] of [
    ["SCHEDULE_BUSY", []],
    ["SCHEDULES_OFF", [SCHEDULE_REFUSALS.SCHEDULES_OFF]],
  ] as const) {
    const w = server();
    w.answers["POST /api/schedules/runs/r1/finish"] = () => {
      w.runs = [run({ id: "r2", outcome: null, endedAt: null }), ...w.runs];
      return refusal(409, { code });
    };
    const { container, press } = await open(FIRST, w.answers);
    await press(FINISH);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(alerts(container)).toEqual([SCHEDULE_REFUSALS[code]]);
    w.end({ outcome: "done", endedAt: "2027-01-11T09:00:00.000Z" });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(alerts(container)).toEqual(after);
    // The sentence had the focus, and the click it speaks of takes it.
    expect(document.activeElement?.textContent).toBe(after[0] ?? FINISH);
    document.body.replaceChildren();
  }
});
