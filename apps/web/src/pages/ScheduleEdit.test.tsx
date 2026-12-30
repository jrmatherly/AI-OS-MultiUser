import { modernZone } from "@aios/core/renamed-zones";
import { act } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  EVERY_DAY,
  SAVE,
  SCHEDULE_MAIL,
  SCHEDULE_NO_PROMPT,
  SCHEDULE_PERSONAL,
  SCHEDULE_PERSONAL_HINT,
  SCHEDULE_REFUSALS,
  SCHEDULE_REFUSED,
  WEEKDAYS,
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const LIST = { "GET /api/schedules": listing() };
const CREATED = Response.json({ id: "s9" }, { status: 201 });

it("the form sends the zone and the days, and a refused field shows beside it", async () => {
  const zone = modernZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const answer = { now: CREATED };
  const { field, press, writes, router, container } = await open(
    "/scheduled/new",
    { ...LIST, "POST /api/schedules": () => answer.now.clone() },
  );
  field("name").value = "Brief";
  field<HTMLTextAreaElement>("prompt").value = "Sum up.";
  const refused = async (name: string, sentence: string) => {
    answer.now = refusal(400, { code: "INVALID_INPUT", field: name });
    await press(SAVE);
    const input = field(name);
    const described = (input.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(described).toContain(sentence);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
    expect(container.querySelectorAll('[aria-invalid="true"]')).toHaveLength(
      name === "days" ? 7 : 1,
    );
    expect(container.textContent).not.toContain("The server's words");
  };
  await refused("name", SCHEDULE_REFUSED.name);
  await refused("at", SCHEDULE_REFUSED.at);
  await refused("days", SCHEDULE_REFUSED.days);
  await refused("zone", SCHEDULE_REFUSED.zone);
  await refused("prompt", SCHEDULE_REFUSED.prompt);
  field<HTMLTextAreaElement>("prompt").value = " \n";
  await refused("prompt", SCHEDULE_NO_PROMPT);
  // What was typed is still there.
  expect(field("name").value).toBe("Brief");

  field<HTMLTextAreaElement>("prompt").value = "Sum up.";
  answer.now = CREATED;
  await press(SAVE);
  expect(writes().at(-1)).toEqual([
    "POST",
    "/api/schedules",
    {
      name: "Brief",
      prompt: "Sum up.",
      mail: true,
      personal: false,
      at: "07:00",
      days: [1, 2, 3, 4, 5],
      zone,
    },
  ]);
  expect(router.state.location.pathname).toBe("/scheduled");
});

it("the days follow their buttons and their boxes", async () => {
  const { press, writes, container } = await open("/scheduled/new", {
    ...LIST,
    "POST /api/schedules": refusal(400, {
      code: "INVALID_INPUT",
      field: "name",
    }),
  });
  const sent = async () => {
    await press(SAVE);
    return (writes().at(-1)?.[2] as { days: number[] } | undefined)?.days;
  };
  const box = (day: number) =>
    container.querySelector(
      `[name="days"][value="${day}"]`,
    ) as HTMLInputElement;
  await press(EVERY_DAY);
  expect(await sent()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  await press(WEEKDAYS);
  expect(await sent()).toEqual([1, 2, 3, 4, 5]);
  await act(async () => box(3).click());
  await act(async () => box(7).click());
  expect(await sent()).toEqual([1, 2, 4, 5, 7]);
});

it("a schedule in Asia/Kolkata opens in the form with its zone chosen", async () => {
  vi.spyOn(Intl, "supportedValuesOf").mockReturnValue([
    "Asia/Calcutta",
    "Europe/Kiev",
  ]);
  const { field, press, writes, container } = await open("/scheduled/s1", {
    "GET /api/schedules": listing({
      schedules: [
        schedule({ zone: "Asia/Kolkata", mail: false, personal: true }),
      ],
    }),
    "PUT /api/schedules/s1": NO_CONTENT,
  });
  const zone = field<HTMLSelectElement>("zone");
  expect(zone.value).toBe("Asia/Kolkata");
  const offered = [...zone.options].map((o) => o.value);
  expect(offered).toContain("UTC");
  expect(offered).toContain("Europe/Kyiv");
  expect(offered).not.toContain("Asia/Calcutta");
  expect(offered.filter((z) => z === "Asia/Kolkata")).toHaveLength(1);
  expect(container.querySelector("h1")?.textContent).toBe("Edit Morning brief");
  await press(SAVE);
  expect(writes()).toEqual([
    [
      "PUT",
      "/api/schedules/s1",
      {
        name: "Morning brief",
        prompt: "Sum up yesterday's notes.",
        mail: false,
        personal: true,
        at: "07:00",
        days: [1, 5],
        zone: "Asia/Kolkata",
      },
    ],
  ]);
});

it("a zone the browser does not list is offered when the schedule has it", async () => {
  vi.spyOn(Intl, "supportedValuesOf").mockReturnValue(["Asia/Calcutta"]);
  const { field } = await open("/scheduled/s1", {
    "GET /api/schedules": listing({
      schedules: [schedule({ zone: "America/Nuuk" })],
    }),
  });
  expect(field<HTMLSelectElement>("zone").value).toBe("America/Nuuk");
});

it("a sixth schedule is refused with its sentence and the text stays", async () => {
  const { field, press, container } = await open("/scheduled/new", {
    ...LIST,
    "POST /api/schedules": refusal(409, { code: "TOO_MANY_SCHEDULES" }),
  });
  field("name").value = "Brief";
  await press(SAVE);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    SCHEDULE_REFUSALS.TOO_MANY_SCHEDULES,
  );
  expect(field("name").value).toBe("Brief");
});

it("without mail on the server the box is not there, and the choice is kept", async () => {
  const { text, press, writes } = await open("/scheduled/s1", {
    "GET /api/schedules": listing({
      mail: false,
      schedules: [schedule({ mail: false })],
    }),
    "PUT /api/schedules/s1": NO_CONTENT,
  });
  expect(text()).not.toContain(SCHEDULE_MAIL);
  await press(SAVE);
  expect(writes()[0]?.[2]).toMatchObject({ mail: false });
});

it("a schedule that is not in the person's list is the not-found page", async () => {
  const { container } = await open("/scheduled/s2", LIST);
  expect(container.querySelector("h1")?.textContent).toBe("Not found");
});

const NOTES_ON = { state: "off", key: false, empty: true } as const;
const NOTES_OFF = { ...NOTES_ON, state: "unavailable" } as const;
/** The box as shown, or null, and what a save sends after `press`ing it. */
const boxSeen = async (
  personal: boolean | null,
  more: Partial<ReturnType<typeof listing>>,
  tick = false,
) => {
  const { field, press, writes, text } = await open(
    `/scheduled/${personal === null ? "new" : "s1"}`,
    {
      "GET /api/schedules": listing({
        schedules: [schedule({ personal: personal ?? false })],
        ...more,
      }),
      "POST /api/schedules": CREATED,
      "PUT /api/schedules/s1": NO_CONTENT,
    },
  );
  const box = field("personal") as HTMLInputElement | null;
  const shown = box?.checked ?? null;
  if (box !== null) {
    expect(box.closest("label")?.textContent).toBe(SCHEDULE_PERSONAL);
    const hint = box.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(hint)?.textContent).toBe(
      SCHEDULE_PERSONAL_HINT,
    );
  } else expect(text()).not.toContain(SCHEDULE_PERSONAL_HINT);
  if (tick) await act(async () => box?.click());
  await press(SAVE);
  const sent = writes().at(-1)?.[2] as { personal: boolean };
  return [shown, sent.personal];
};

// One form in each case, so that each has a time limit of its own. A new
// schedule is null, and `seen` is the box as shown and what a save sends.
it.each(
  (["locked", "unlocked"] as const).flatMap((space) => [
    { space, saved: null, tick: false, seen: [false, false] },
    { space, saved: null, tick: true, seen: [false, true] },
    { space, saved: true, tick: false, seen: [true, true] },
    { space, saved: true, tick: true, seen: [true, false] },
    { space, saved: false, tick: false, seen: [false, false] },
  ]),
)(
  "the box is off on a new schedule, and keeps what was saved: $space, $saved, pressed $tick",
  async ({ space, saved, tick, seen }) => {
    expect(await boxSeen(saved, { space, folder: NOTES_ON }, tick)).toEqual(
      seen,
    );
  },
);

it.each(
  (
    [
      { space: "none", folder: NOTES_ON },
      { space: "unlocked", folder: NOTES_OFF },
    ] as const
  ).flatMap((not) => [
    { ...not, saved: null, sent: false },
    { ...not, saved: true, sent: true },
    { ...not, saved: false, sent: false },
  ]),
)(
  "the box is not shown without a personal space or with personal notes off, and keeps what was saved: $space, $folder.state, $saved",
  async ({ space, folder, saved, sent }) => {
    expect(await boxSeen(saved, { space, folder })).toEqual([null, sent]);
  },
);

it("the form reads the list once, also while a run goes", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { asked } = await open("/scheduled/s1", {
    "GET /api/schedules": listing({
      runs: [run({ outcome: null, endedAt: null })],
    }),
  });
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(asked()).toEqual(["/api/schedules"]);
});
