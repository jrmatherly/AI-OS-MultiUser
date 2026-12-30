import { act } from "react";
import { Outlet } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import {
  AUTOMATION_FOLDER,
  CANCEL,
  CARD_DRAFT,
  FOLDER_AGREE,
  FOLDER_EMPTY,
  FOLDER_INTRO,
  FOLDER_NOTE_READ,
  FOLDER_NOTE_UNREAD,
  FOLDER_OFF,
  FOLDER_READ_CHANGE,
  FOLDER_REFUSED,
  FOLDER_SERVER_OPENS,
  FOLDER_STARTS_EMPTY,
  FOLDER_TURN_OFF,
  FOLDER_TURN_ON,
  FOLDER_TURNING_OFF,
  FOLDER_UNAVAILABLE,
  GO_TO_SCHEDULED,
  MOVE,
  MOVE_IN,
  MOVE_OUT,
  MOVING_IN,
  MOVING_OUT,
  moveInQuestion,
  moveOutQuestion,
  NOTES_ANSWER_WAITS,
  NOTICE_AGREE,
  NOTICE_CHANGED,
  NOTICE_HEADING,
  noticeHost,
  TRY_AGAIN,
} from "../copy";
import type { Note } from "../notes";
import type { Folder } from "../personal";
import { forgetUnsavedOfOthers } from "../unsaved";
import { Shell } from "./Shell";
import { listing, ME, NO_CONTENT, open, refusal, run } from "./test-schedules";

afterEach(() => {
  forgetUnsavedOfOthers("nobody");
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const STATES = ["unavailable", "off", "agree", "on"] as const;
const note = (more: Partial<Note> = {}): Note => ({
  id: "n1",
  scope: "personal",
  path: "plan.md",
  title: "My plan",
  body: "The text of the plan.",
  revision: 1,
  updatedAt: "2027-01-11T07:00:00.000Z",
  ...more,
});
const inFolder = note({ id: "f1", title: "About me", automation: true });

/** The folder's side of the server, with the state and the notes a test can change. */
function server(state: Folder["state"], notes: Note[] = []) {
  const w = {
    state,
    /** Whether the server has a copy of the folder's key. */
    key: state !== "off",
    notes,
    version: "v1",
    unlocked: true,
    /** What the pages call, for `open`. */
    answers: {} as Parameters<typeof open>[1],
  };
  const of = (id: string) => w.notes.find((n) => n.id === id);
  const folder = () => ({
    state: w.state,
    key: w.key,
    empty: !w.notes.some((n) => n.automation),
    notice: {
      host: `${w.version}.example.com`,
      operator: "Ask first.",
      version: w.version,
    },
  });
  w.answers = {
    "GET /api/personal/status": () =>
      Response.json({
        configured: true,
        unlocked: w.unlocked,
        recoveryCodesLeft: 8,
        idleSeconds: 600,
      }),
    "GET /api/personal/automation": () => Response.json(folder()),
    "POST /api/personal/automation": (body) => {
      if ((body as { version: string }).version !== w.version)
        return refusal(409, { code: "NOTICE_CHANGED" });
      w.state = "on";
      w.key = true;
      return NO_CONTENT();
    },
    "DELETE /api/personal/automation": () => {
      if (w.state !== "unavailable") w.state = "off";
      w.key = false;
      return NO_CONTENT();
    },
    "GET /api/schedules": () => Response.json(listing({ folder: folder() })),
    "GET /api/notes?scope=personal": () => Response.json({ notes: w.notes }),
    "POST /api/notes": (body) => {
      const made = note({ ...(body as Partial<Note>), id: "made" });
      if (made.automation && w.state !== "on")
        return refusal(409, { code: "FOLDER_OFF" });
      w.notes = [...w.notes, made];
      return Response.json(made, { status: 201 });
    },
    ...Object.fromEntries(
      ["n1", "f1", "made"].flatMap((id) => [
        [`GET /api/notes/${id}`, () => Response.json(of(id))],
        [
          `GET /api/notes/${id}/revisions`,
          () => Response.json({ revisions: [] }),
        ],
        [
          `POST /api/notes/${id}/move`,
          (body: unknown) => {
            const into = (body as { to: string }).to === "automation";
            if (into && w.state !== "on")
              return refusal(409, { code: "FOLDER_OFF" });
            const { automation: _, ...rest } = of(id) as Note;
            const moved = into ? { ...rest, automation: true as const } : rest;
            w.notes = w.notes.map((n) => (n.id === id ? moved : n));
            return Response.json(moved);
          },
        ],
      ]),
    ),
  };
  return w;
}

const h1 = (c: HTMLElement) => c.querySelector("h1");
const buttons = (c: HTMLElement) =>
  [...c.querySelectorAll("main button")].map((b) => b.textContent);
const links = (c: HTMLElement) =>
  [...c.querySelectorAll("a")].map((a) => a.textContent);
const focused = () => document.activeElement?.textContent;
const FOLDER = "/personal/automation";

it("the personal notes page says that an answer waits, and a team's page does not", async () => {
  const w = server("off", [note()]);
  const at = async (
    path: string,
    schedules: object,
    newAnswers = 0 as 0 | null,
  ) => {
    const { container, text, asked } = await open(
      path,
      {
        ...w.answers,
        "GET /api/notes?scope=org": { notes: [] },
        "GET /api/notes?scope=team&teamId=t1": { notes: [] },
        "GET /api/schedules": schedules,
      },
      "member",
      <Outlet context={{ ...ME, newAnswers }} />,
    );
    const seen = {
      says: text().includes(NOTES_ANSWER_WAITS),
      to: [...container.querySelectorAll("a")]
        .find((a) => a.textContent === GO_TO_SCHEDULED)
        ?.getAttribute("href"),
      asks: asked().includes("/api/schedules"),
      alert: container.querySelector('[role="alert"]'),
      there: h1(container)?.textContent,
    };
    document.body.replaceChildren();
    return seen;
  };
  const waits = listing({ runs: [run(), run({ id: "r2", waits: true })] });
  expect(await at("/personal", waits)).toEqual({
    says: true,
    to: "/scheduled",
    asks: true,
    alert: null,
    there: "Personal",
  });
  const quiet = { says: false, to: undefined, alert: null };
  // Nothing waits, and a read that fails.
  for (const none of [
    listing({ runs: [run()] }),
    refusal(500, { code: "INTERNAL" }),
  ])
    expect(await at("/personal", none)).toEqual({
      ...quiet,
      asks: true,
      there: "Personal",
    });
  // With scheduled runs off the route is a 404, which the browser would log.
  expect(await at("/personal", waits, null)).toEqual({
    ...quiet,
    asks: false,
    there: "Personal",
  });
  for (const [path, there] of [
    ["/org", "Organization"],
    ["/teams/t1", "Team one"],
  ] as const)
    expect(await at(path, waits)).toMatchObject({
      says: false,
      asks: false,
      there,
    });
});

it("the folder is turned on after the notice, and off without a passphrase", async () => {
  const w = server("off");
  const { container, text, press, writes } = await open(FOLDER, w.answers);
  expect(h1(container)?.textContent).toBe(AUTOMATION_FOLDER);
  expect(text()).toContain(FOLDER_INTRO);
  expect(text()).toContain(NOTICE_HEADING);
  expect(text()).toContain(noticeHost("v1.example.com"));
  expect(text()).toContain(FOLDER_STARTS_EMPTY);
  expect(buttons(container)).toEqual([FOLDER_TURN_ON]);
  expect(links(container)).not.toContain("New note");
  expect(writes()).toEqual([]);

  // The notice changed after it was read: nothing is agreed to, and the new one shows.
  w.version = "v2";
  await press(FOLDER_TURN_ON);
  expect(text()).toContain(NOTICE_CHANGED);
  expect(text()).toContain(noticeHost("v2.example.com"));
  await press(FOLDER_TURN_ON);
  expect(writes()).toEqual([
    ["POST", "/api/personal/automation", { version: "v1" }],
    ["POST", "/api/personal/automation", { version: "v2" }],
  ]);
  expect(text()).not.toContain(NOTICE_HEADING);
  expect(links(container)).toContain("New note");
  expect(document.activeElement).toBe(h1(container));

  await press(FOLDER_TURN_OFF);
  expect(document.activeElement?.tagName).toBe("H2");
  expect(focused()).toBe(FOLDER_TURN_OFF);
  // The folder is empty: nothing in it for a backup to open.
  expect(text()).not.toContain(FOLDER_TURNING_OFF);
  await press(CANCEL);
  expect(document.activeElement?.tagName).toBe("BUTTON");
  expect(focused()).toBe(FOLDER_TURN_OFF);
  expect(writes()).toHaveLength(2);
  await press(FOLDER_TURN_OFF);
  await press(FOLDER_TURN_OFF);
  expect(writes().slice(2)).toEqual([["DELETE", "/api/personal/automation"]]);
  expect(buttons(container)).toEqual([FOLDER_TURN_ON]);
  expect(document.activeElement).toBe(h1(container));
});

it("a refused turn on or off says why, and changes nothing on the page", async () => {
  for (const [state, method, name] of [
    ["off", "POST", FOLDER_TURN_ON],
    ["on", "DELETE", FOLDER_TURN_OFF],
  ] as const) {
    const w = server(state);
    w.answers[`${method} /api/personal/automation`] = refusal(500, {
      code: "INTERNAL",
    });
    const { container, press } = await open(FOLDER, w.answers);
    await press(name);
    if (method === "DELETE") await press(name);
    expect(focused()).toBe("The server's words");
    expect(buttons(container)).toContain(name);
    document.body.replaceChildren();
  }
});

it("each state of the folder has its page, and a note in it says whether runs read it", async () => {
  const says = [
    FOLDER_OFF,
    FOLDER_UNAVAILABLE,
    FOLDER_AGREE,
    FOLDER_EMPTY,
    FOLDER_STARTS_EMPTY,
    NOTICE_HEADING,
  ];
  const seen: unknown[] = [];
  for (const state of STATES)
    for (const notes of [[], [inFolder]]) {
      const w = server(state, [note(), ...notes]);
      const { container, text } = await open(FOLDER, w.answers);
      seen.push([
        state,
        notes.length,
        h1(container)?.textContent,
        links(container).includes(AUTOMATION_FOLDER),
        links(container).includes("About me"),
        links(container).includes("New note"),
        says.filter((s) => text().includes(s)),
        buttons(container),
      ]);
      document.body.replaceChildren();
    }
  const A = AUTOMATION_FOLDER;
  expect(seen).toEqual([
    ["unavailable", 0, "Not found", false, false, false, [], []],
    [
      "unavailable",
      1,
      A,
      true,
      true,
      false,
      [FOLDER_UNAVAILABLE],
      [FOLDER_TURN_OFF],
    ],
    [
      "off",
      0,
      A,
      true,
      false,
      false,
      [FOLDER_STARTS_EMPTY, NOTICE_HEADING],
      [FOLDER_TURN_ON],
    ],
    [
      "off",
      1,
      A,
      true,
      true,
      false,
      [FOLDER_OFF, NOTICE_HEADING],
      [FOLDER_TURN_ON],
    ],
    [
      "agree",
      0,
      A,
      true,
      false,
      false,
      [FOLDER_AGREE, FOLDER_EMPTY, NOTICE_HEADING],
      [NOTICE_AGREE, FOLDER_TURN_OFF],
    ],
    [
      "agree",
      1,
      A,
      true,
      true,
      false,
      [FOLDER_AGREE, NOTICE_HEADING],
      [NOTICE_AGREE, FOLDER_TURN_OFF],
    ],
    ["on", 0, A, true, false, true, [FOLDER_EMPTY], [FOLDER_TURN_OFF]],
    ["on", 1, A, true, true, true, [], [FOLDER_TURN_OFF]],
  ]);

  for (const state of STATES)
    for (const page of ["", "/edit"]) {
      const w = server(state, [inFolder]);
      const { container } = await open(`/personal/notes/f1${page}`, w.answers);
      const mark = container.querySelector("main .notice");
      expect([state, page, mark?.textContent?.trim()]).toEqual([
        state,
        page,
        state === "on" ? FOLDER_NOTE_READ : FOLDER_NOTE_UNREAD,
      ]);
      expect(mark?.querySelector("svg")).not.toBeNull();
      document.body.replaceChildren();
    }
});

it("where the folder is not available, turning it off takes the button away and leaves the notes", async () => {
  const w = server("unavailable", [inFolder]);
  const { container, text, press } = await open(FOLDER, w.answers);
  await press(FOLDER_TURN_OFF);
  await press(FOLDER_TURN_OFF);
  expect(buttons(container)).toEqual([]);
  expect(document.activeElement).toBe(h1(container));
  expect(text()).toContain(FOLDER_UNAVAILABLE);
  expect(links(container)).toContain("About me");
});

it("when the first read of the folder fails, the page says why and reads it again when asked", async () => {
  const w = server("on", [note(), inFolder]);
  const works = w.answers["GET /api/personal/automation"];
  w.answers["GET /api/personal/automation"] = refusal(500, {
    code: "INTERNAL",
  });
  const { container, text, press } = await open(FOLDER, w.answers);
  expect(text()).toContain("The server's words");
  expect(text()).not.toContain("Automation");
  expect(buttons(container)).toEqual([TRY_AGAIN]);
  await press(TRY_AGAIN);
  expect(buttons(container)).toEqual([TRY_AGAIN]);
  w.answers["GET /api/personal/automation"] = works as object;
  await press(TRY_AGAIN);
  expect(text()).not.toContain("The server's words");
  expect(document.activeElement).toBe(h1(container));
  expect(links(container)).toContain("About me");
});

it("the settings say that the server can open folder notes while it has the folder's key", async () => {
  const seen: unknown[] = [];
  for (const mode of ["codes", "escrow"])
    for (const state of STATES)
      for (const key of state === "unavailable"
        ? [true, false]
        : [state !== "off"]) {
        const w = server(state, [inFolder]);
        w.key = key;
        w.answers["GET /api/personal/escrow"] = {
          mode,
          active: false,
          custodians: [],
          keys: [],
          requests: [],
          me: { decision: null, shares: 0, ended: null },
        };
        w.answers["POST /api/personal/escrow/seen"] = NO_CONTENT;
        const { text } = await open("/personal/settings", w.answers);
        expect(text()).toContain("Recovery activity");
        seen.push([mode, state, key, text().includes(FOLDER_SERVER_OPENS)]);
        document.body.replaceChildren();
      }
  expect(seen).toEqual(
    ["codes", "escrow"].flatMap((mode) => [
      [mode, "unavailable", true, true],
      [mode, "unavailable", false, false],
      [mode, "off", false, false],
      [mode, "agree", true, true],
      [mode, "on", true, true],
    ]),
  );
});

it("the new-note address of a folder that is not there is the not-found page", async () => {
  const { container } = await open(
    `${FOLDER}/new?draft=card`,
    server("unavailable").answers,
  );
  expect(h1(container)?.textContent).toBe("Not found");
});

it("a changed notice shows on the folder's page and on Scheduled, and agreeing opens the folder again", async () => {
  const w = server("agree", [inFolder]);
  const { container, text, press, follow, writes } = await open(
    "/scheduled",
    w.answers,
  );
  expect(text()).toContain(FOLDER_AGREE);
  await follow(FOLDER_READ_CHANGE);
  expect(h1(container)?.textContent).toBe(AUTOMATION_FOLDER);
  expect(text().indexOf(FOLDER_AGREE)).toBeLessThan(
    text().indexOf(NOTICE_HEADING),
  );
  await press(NOTICE_AGREE);
  expect(writes()).toEqual([
    ["POST", "/api/personal/automation", { version: "v1" }],
  ]);
  expect(text()).not.toContain(FOLDER_AGREE);
  expect(buttons(container)).toEqual([FOLDER_TURN_OFF]);
});

it("moving asks first, names who can read the note, and Cancel sends nothing", async () => {
  const w = server("on", [note()]);
  const { container, text, press, writes } = await open(
    "/personal/notes/n1",
    w.answers,
  );
  for (const [act, question, means, to, after] of [
    [MOVE_IN, moveInQuestion("My plan"), MOVING_IN, "automation", MOVE_OUT],
    [MOVE_OUT, moveOutQuestion("My plan"), MOVING_OUT, "standard", MOVE_IN],
  ] as const) {
    const sent = writes().length;
    await press(act);
    expect(focused()).toBe(question);
    expect(document.activeElement?.tagName).toBe("H2");
    expect(text()).toContain(means);
    await press(CANCEL);
    expect(text()).not.toContain(question);
    expect(focused()).toBe(act);
    expect(writes()).toHaveLength(sent);
    await press(act);
    await press(MOVE);
    expect(writes().slice(sent)).toEqual([
      ["POST", "/api/notes/n1/move", { to }],
    ]);
    expect(buttons(container)).toEqual([after]);
    expect(container.querySelector("main .notice") !== null).toBe(
      to === "automation",
    );
    expect(document.activeElement).toBe(h1(container));
  }
});

it("a note moves in only while the folder is on, and out always", async () => {
  const seen: unknown[] = [];
  for (const state of STATES)
    for (const id of ["n1", "f1"]) {
      const w = server(state, [note(), inFolder]);
      const { container } = await open(`/personal/notes/${id}`, w.answers);
      seen.push([state, id, ...buttons(container)]);
      document.body.replaceChildren();
    }
  expect(seen).toEqual([
    ["unavailable", "n1"],
    ["unavailable", "f1", MOVE_OUT],
    ["off", "n1"],
    ["off", "f1", MOVE_OUT],
    ["agree", "n1"],
    ["agree", "f1", MOVE_OUT],
    ["on", "n1", MOVE_IN],
    ["on", "f1", MOVE_OUT],
  ]);
});

it("when the last note leaves a folder that is not available, nothing of the folder is left", async () => {
  const w = server("unavailable", [inFolder]);
  const { container, text, press } = await open(
    "/personal/notes/f1",
    w.answers,
  );
  expect(links(container)).toContain(AUTOMATION_FOLDER);
  await press(MOVE_OUT);
  await press(MOVE);
  expect(text()).not.toContain("Automation");
});

it("a move refused because another tab closed the folder says how it is now", async () => {
  for (const [state, sentence] of [
    ["off", FOLDER_REFUSED],
    ["agree", FOLDER_AGREE],
  ] as const) {
    const w = server("on", [note()]);
    const { container, press } = await open("/personal/notes/n1", w.answers);
    w.state = state;
    await press(MOVE_IN);
    await press(MOVE);
    expect(focused()).toBe(sentence);
    expect(buttons(container)).toEqual([]);
    document.body.replaceChildren();
  }
});

it("a move whose answer was lost shows where the note is now", async () => {
  for (const [id, act_, after, marked] of [
    ["n1", MOVE_IN, MOVE_OUT, true],
    ["f1", MOVE_OUT, MOVE_IN, false],
  ] as const) {
    const w = server("on", [note(), inFolder]);
    const route = `POST /api/notes/${id}/move`;
    const moves = w.answers[route] as (body: unknown) => Response;
    w.answers[route] = (body) => {
      moves(body);
      return Promise.reject(new TypeError("Failed to fetch"));
    };
    const { container, press } = await open(`/personal/notes/${id}`, w.answers);
    await press(act_);
    await press(MOVE);
    expect(buttons(container)).toEqual([after]);
    expect(container.querySelector("main .notice") !== null).toBe(marked);
    expect(container.querySelector("main [role=alert]")).toBeNull();
    document.body.replaceChildren();
  }
});

it("a move that failed says so, and the note stays as it was", async () => {
  const w = server("on", [note()]);
  w.answers["POST /api/notes/n1/move"] = refusal(500, { code: "INTERNAL" });
  const { container, press } = await open("/personal/notes/n1", w.answers);
  await press(MOVE_IN);
  await press(MOVE);
  expect(focused()).toBe("The server's words");
  expect(buttons(container)).toEqual([MOVE_IN]);
});

it("Cancel does nothing once a move is sent, and its late answer does not replace another note", async () => {
  const w = server("on", [note(), inFolder]);
  const route = "POST /api/notes/n1/move";
  const moves = w.answers[route] as (body: unknown) => Response;
  let arrive = () => {};
  w.answers[route] = (body) =>
    new Promise<Response>((resolve) => {
      arrive = () => resolve(moves(body));
    });
  const { container, press, router } = await open(
    "/personal/notes/n1",
    w.answers,
  );
  await press(MOVE_IN);
  await press(MOVE);
  await press(CANCEL);
  expect(buttons(container)).toEqual([MOVE, CANCEL]);
  await act(() => router.navigate("/personal/notes/f1"));
  expect(h1(container)?.textContent).toBe("About me");
  await act(async () => arrive());
  expect(h1(container)?.textContent).toBe("About me");
});

it("an older read of the folder that answers late does not hide why a newer one failed", async () => {
  const w = server("on", [note()]);
  const read = w.answers["GET /api/personal/automation"] as () => Response;
  let arrive = () => {};
  w.answers["GET /api/personal/automation"] = () =>
    new Promise<Response>((resolve) => {
      arrive = () => resolve(read());
    });
  const { container, text, router } = await open("/personal", w.answers);
  w.answers["GET /api/personal/automation"] = refusal(500, {
    code: "INTERNAL",
  });
  await act(() => router.navigate("/personal/settings"));
  expect(buttons(container)).toEqual([TRY_AGAIN]);
  await act(async () => arrive());
  expect(text()).toContain("The server's words");
  expect(buttons(container)).toEqual([TRY_AGAIN]);
});

it("a move in a space that locked meanwhile shows the unlock page", async () => {
  const w = server("on", [note()]);
  const { container, press } = await open("/personal/notes/n1", w.answers);
  w.unlocked = false;
  w.answers["POST /api/notes/n1/move"] = refusal(404, { code: "NOT_FOUND" });
  await press(MOVE_IN);
  await press(MOVE);
  expect(h1(container)?.textContent).toBe("Unlock your personal space");
  expect(container.innerHTML).not.toContain("My plan");
});

it("a folder note is marked in its page and its editor, and is on the folder's page and not in the personal list", async () => {
  const w = server("on", [note(), inFolder]);
  const at = async (path: string) => {
    document.body.replaceChildren();
    const { container } = await open(path, w.answers);
    return {
      mark: container.querySelector("main .notice")?.textContent?.trim(),
      notes: [...container.querySelectorAll("ul.notes a")].map((a) => [
        a.textContent,
        a.getAttribute("href"),
      ]),
      up: container.querySelector(".crumb a")?.getAttribute("href"),
    };
  };
  expect((await at("/personal/notes/f1")).mark).toBe(FOLDER_NOTE_READ);
  expect((await at("/personal/notes/f1")).up).toBe(FOLDER);
  expect((await at("/personal/notes/f1/edit")).mark).toBe(FOLDER_NOTE_READ);
  expect((await at(`${FOLDER}/new`)).mark).toBe(FOLDER_NOTE_READ);
  for (const path of ["notes/n1", "notes/n1/edit", "new"])
    expect((await at(`/personal/${path}`)).mark).toBeUndefined();
  expect((await at("/personal/notes/n1")).up).toBe("/personal");
  expect((await at(FOLDER)).notes).toEqual([
    ["About me", "/personal/notes/f1"],
  ]);
  expect((await at("/personal")).notes).toEqual([
    ["My plan", "/personal/notes/n1"],
  ]);
});

it("a folder note that a link names outside the personal pages opens in them, with its mark", async () => {
  for (const page of ["", "/edit"]) {
    const { container, router } = await open(
      `/notes/f1${page}`,
      server("off", [inFolder]).answers,
    );
    expect(router.state.location.pathname).toBe(`/personal/notes/f1${page}`);
    expect(container.querySelector("main .notice")?.textContent).toContain(
      FOLDER_NOTE_UNREAD,
    );
    document.body.replaceChildren();
  }
});

it("a person who left before that note arrived stays where they went", async () => {
  const w = server("off", [inFolder]);
  let arrive = () => {};
  w.answers["GET /api/notes/f1"] = () =>
    new Promise<Response>((resolve) => {
      arrive = () => resolve(Response.json(inFolder));
    });
  const { router } = await open("/notes/f1", w.answers);
  await act(() => router.navigate("/scheduled"));
  await act(async () => arrive());
  expect(router.state.location.pathname).toBe("/scheduled");
});

it("a new folder note refused because the folder is gone stops saying that runs read it", async () => {
  const w = server("on");
  const { text, press, field } = await open(
    `${FOLDER}/new?draft=card`,
    w.answers,
  );
  expect(text()).toContain(FOLDER_NOTE_READ);
  w.state = "unavailable";
  w.answers["POST /api/notes"] = refusal(404, { code: "NOT_FOUND" });
  await press("Save");
  expect(text()).toContain("The server's words");
  expect(text()).not.toContain("Automation");
  expect(field("body").value).toBe(CARD_DRAFT.body);
});

/** Types into a field as React hears it. */
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(el),
      "value",
    )?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("the draft card can be changed and is saved in the folder", async () => {
  const w = server("off");
  const { press, field, writes, router } = await open(
    `${FOLDER}/new?draft=card`,
    w.answers,
  );
  // The folder comes first, and then the card at the same address.
  await press(FOLDER_TURN_ON);
  expect(document.activeElement?.tagName).toBe("H1");
  expect(field("path").value).toBe("about-me.md");
  expect(field("title").value).toBe("About me and my priorities");
  expect(field("body").value).toBe(CARD_DRAFT.body);
  await type(field("body"), "I run the bakery.");
  await press("Save");
  expect(writes().at(-1)).toEqual([
    "POST",
    "/api/notes",
    {
      scope: "personal",
      automation: true,
      path: "about-me.md",
      title: "About me and my priorities",
      body: "I run the bakery.",
    },
  ]);
  expect(router.state.location.pathname).toBe("/personal/notes/made");
  document.body.replaceChildren();

  const blank = await open(`${FOLDER}/new`, server("on").answers);
  expect(blank.field("path").value).toBe("");
});

it("a card whose save failed after the person left is saved in the folder when they return, and another text is not", async () => {
  for (const [at, more] of [
    [`${FOLDER}/new?draft=card`, { automation: true }],
    ["/personal/new", {}],
  ] as const) {
    const w = server("on");
    const save = w.answers["POST /api/notes"];
    let fail = () => {};
    w.answers["POST /api/notes"] = () =>
      new Promise<Response>((resolve) => {
        fail = () => resolve(refusal(500, { code: "INTERNAL" }));
      });
    const { press, follow, field, writes, container } = await open(
      at,
      w.answers,
      "member",
      <Shell />,
    );
    await type(field("path"), "mine.md");
    await type(field("title"), "Mine");
    await type(field("body"), "I run the bakery.");
    await press("Save");
    await follow("Notes");
    await act(async () => fail());
    w.answers["POST /api/notes"] = save as object;
    // Off by now: the text comes first, and the folder does not hide it.
    w.state = "off";
    await follow("Notes");
    await follow("Go back to your text");
    expect(field("body").value).toBe("I run the bakery.");
    if ("automation" in more) {
      expect(container.textContent).toContain(FOLDER_REFUSED);
      await press(FOLDER_TURN_ON);
      expect(container.textContent).not.toContain(FOLDER_REFUSED);
    }
    expect(field("body").value).toBe("I run the bakery.");
    await press("Save");
    expect(writes().at(-1)?.[2]).toEqual({
      scope: "personal",
      ...more,
      path: "mine.md",
      title: "Mine",
      body: "I run the bakery.",
    });
    expect(w.notes.map((n) => n.automation)).toEqual([
      "automation" in more ? true : undefined,
    ]);
    document.body.replaceChildren();
  }
});

it("a folder that another tab closed keeps what was typed, says how it is now and can be opened there", async () => {
  for (const [state, sentence, name] of [
    ["off", FOLDER_REFUSED, FOLDER_TURN_ON],
    ["agree", FOLDER_AGREE, NOTICE_AGREE],
  ] as const) {
    const w = server("on");
    const { container, text, press, field } = await open(
      `${FOLDER}/new?draft=card`,
      w.answers,
    );
    await type(field("body"), "I run the bakery.");
    w.state = state;
    await press("Save");
    expect(text()).toContain(sentence);
    // It is not in the folder, so it does not say that it is.
    expect(text()).not.toContain(FOLDER_NOTE_READ);
    expect(text()).not.toContain(FOLDER_NOTE_UNREAD);
    expect(field("body").value).toBe("I run the bakery.");
    await press(name);
    expect(text()).not.toContain(sentence);
    expect(document.activeElement).toBe(h1(container));
    await press("Save");
    expect(w.notes).toMatchObject([
      { automation: true, body: "I run the bakery." },
    ]);
    document.body.replaceChildren();
  }
});

it("a space that locks before the folder opens again asks for the passphrase over the text", async () => {
  const w = server("on");
  const { text, press, field } = await open(
    `${FOLDER}/new?draft=card`,
    w.answers,
  );
  await type(field("body"), "I run the bakery.");
  w.state = "off";
  await press("Save");
  w.unlocked = false;
  w.answers["POST /api/personal/automation"] = refusal(423, {
    code: "PERSONAL_LOCKED",
  });
  await press(FOLDER_TURN_ON);
  expect(text()).toContain("Unlock to save");
  expect(field("body").value).toBe("I run the bakery.");
});

it("the folder is turned off from Scheduled", async () => {
  for (const state of ["on", "agree"] as const) {
    const w = server(state, [inFolder]);
    const { container, text, press, writes, asked } = await open(
      "/scheduled",
      w.answers,
    );
    await press(FOLDER_TURN_OFF);
    expect(focused()).toBe(FOLDER_TURN_OFF);
    expect(text()).toContain(FOLDER_TURNING_OFF);
    await press(CANCEL);
    expect(document.activeElement?.tagName).toBe("BUTTON");
    expect(writes()).toEqual([]);
    await press(FOLDER_TURN_OFF);
    await press(FOLDER_TURN_OFF);
    expect(writes()).toEqual([["DELETE", "/api/personal/automation"]]);
    expect(buttons(container)).not.toContain(FOLDER_TURN_OFF);
    expect(text()).not.toContain(FOLDER_AGREE);
    expect(document.activeElement).toBe(h1(container));
    expect(asked().some((u) => u.includes("unlock"))).toBe(false);
    document.body.replaceChildren();
  }
});
