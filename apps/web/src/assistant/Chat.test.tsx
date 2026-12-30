import { act } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { SIGNED_OUT } from "../api/client";
import {
  ANSWER_ENDED,
  LIMIT_REACHED,
  limitReached,
  NOTICE_AGREE,
  SEND,
  skillsHeld,
  skillsOffered,
  usageLine,
  words,
} from "../copy";
import { Chat } from "./Chat";
import { alone, renderInto } from "./test-render";

const BUDGET = {
  month: "2026-12",
  spent: 1_000_000,
  limit: 5_000_000,
  resetsAt: "2027-01-01T00:00:00.000Z",
};

const INFO = {
  available: true,
  personalNotes: false,
  told: false,
  notice: null,
  idleSeconds: 600,
  skills: [],
  budget: BUDGET,
};

const refused = (status: number, code: string) =>
  Response.json({ error: { code, message: "No" } }, { status });

/** A chat's event stream: each entry with its seq, or `ready` where the backlog ends. */
const stream = (...entries: (object | "ready")[]) =>
  new Response(
    entries
      .map((e, i) =>
        e === "ready"
          ? "event: ready\ndata: {}\n\n"
          : `id: ${i + 1}\nevent: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`,
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

/** Chat at `path`, with each request answered by `answer` from its path. */
function open(
  path: string,
  answer: (url: string, init?: RequestInit) => Response,
) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) =>
    answer(url, init),
  );
  vi.stubGlobal("fetch", fetch);
  const router = createMemoryRouter(
    [{ path: "/assistant/:chat?", element: <Chat /> }],
    { initialEntries: [path] },
  );
  return { ...renderInto(<RouterProvider router={router} />), fetch };
}

const alerts = (c: HTMLElement) =>
  [...c.querySelectorAll('[role="alert"]')].map((p) => p.textContent);

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("a follow refused as signed out says so and stops following", async () => {
  const { container, fetch, unmount } = open("/assistant/c1", (url) =>
    url.startsWith("/api/assistant/chats/c1/events")
      ? refused(401, "UNAUTHENTICATED")
      : url === "/api/assistant/chats"
        ? Response.json({ chats: [] })
        : Response.json(INFO),
  );
  await vi.waitFor(() => expect(alerts(container)).toContain(SIGNED_OUT));
  await new Promise((r) => setTimeout(r, 1500));
  const follows = fetch.mock.calls.filter(([u]) => u.includes("/events"));
  expect(follows).toHaveLength(1);
  unmount();
});

it("a failed read of the assistant shows why", async () => {
  const { container, unmount } = open("/assistant", (url) =>
    url === "/api/assistant/chats"
      ? Response.json({ chats: [] })
      : refused(401, "UNAUTHENTICATED"),
  );
  await vi.waitFor(() => expect(alerts(container)).toContain(SIGNED_OUT));
  unmount();
});

it("the assistant switched off is not found, with no alert", async () => {
  const { container, unmount } = open("/assistant", (url) =>
    url === "/api/assistant/chats"
      ? Response.json({ chats: [] })
      : refused(404, "NOT_FOUND"),
  );
  await vi.waitFor(() =>
    expect(container.querySelector("h1")?.textContent).toBe("Not found"),
  );
  expect(alerts(container)).toEqual([]);
  unmount();
});

it("under the box it names the skills offered and the ones held back", async () => {
  const skills = [
    { name: "onboard-organization", personal: false },
    { name: "grill-me", personal: true },
  ];
  const { container, unmount } = open("/assistant", (url) =>
    url === "/api/assistant/chats"
      ? Response.json({ chats: [] })
      : Response.json({ ...INFO, skills }),
  );
  await vi.waitFor(() =>
    expect(container.textContent).toContain(
      skillsOffered(["onboard-organization"]),
    ),
  );
  expect(container.textContent).toContain(skillsHeld(["grill-me"]));
  unmount();
});

const button = (c: HTMLElement, text: string) =>
  [...c.querySelectorAll("button")].find((b) => b.textContent === text);

/** Types `text` into the box and sends it. */
function ask(c: HTMLElement, text: string) {
  const box = c.querySelector("textarea") as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set?.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => button(c, SEND)?.click());
}

/** A chat c1 whose one turn ended with `code`. */
const endedWith = (code: string) =>
  open("/assistant/c1", (url) =>
    url.startsWith("/api/assistant/chats/c1/events")
      ? stream({ type: "prompt", text: "a" }, { type: "error", code }, "ready")
      : url === "/api/assistant/chats"
        ? Response.json({ chats: [] })
        : Response.json(INFO),
  );

it("an ending the page does not know reads as an answer that could not finish", async () => {
  const { container, unmount } = endedWith("NEW");
  await vi.waitFor(() =>
    expect(alerts(container)).toContain(ANSWER_ENDED.MODEL),
  );
  expect(alerts(container)).not.toContain("");
  unmount();
});

it("an answer stopped at the limit says so", async () => {
  const { container, unmount } = endedWith("LIMIT");
  await vi.waitFor(() =>
    expect(alerts(container)).toContain(ANSWER_ENDED.LIMIT),
  );
  unmount();
});

it("a refused key and an empty account are said to one person alone, and on a server read as an answer that could not finish", async () => {
  for (const code of ["KEY", "ACCOUNT"]) {
    const server = endedWith(code);
    await vi.waitFor(() =>
      expect(alerts(server.container)).toEqual([ANSWER_ENDED.MODEL]),
    );
    server.unmount();
    alone();
    const { container, unmount } = endedWith(code);
    await vi.waitFor(() =>
      expect(alerts(container)).toEqual([words().ANSWER_ENDED[code]]),
    );
    expect(alerts(container)).not.toEqual([ANSWER_ENDED.MODEL]);
    unmount();
    vi.unstubAllGlobals();
  }
});

it("a refusal for the limit names the day it starts again", async () => {
  const { container, unmount } = open("/assistant", (url) =>
    url === "/api/assistant/turns"
      ? refused(429, "ASSISTANT_LIMIT")
      : url === "/api/assistant/chats"
        ? Response.json({ chats: [] })
        : Response.json(INFO),
  );
  await vi.waitFor(() =>
    expect(container.textContent).toContain(usageLine(BUDGET)),
  );
  ask(container, "a");
  await vi.waitFor(() =>
    expect(alerts(container)).toContain(limitReached(BUDGET.resetsAt)),
  );
  unmount();
});

it("a refusal for the limit before the assistant was read says so without a day", async () => {
  const { container, unmount } = open("/assistant", (url) =>
    url === "/api/assistant/turns"
      ? refused(429, "ASSISTANT_LIMIT")
      : url === "/api/assistant/chats"
        ? Response.json({ chats: [] })
        : refused(500, "INTERNAL"),
  );
  await vi.waitFor(() => expect(alerts(container)).toHaveLength(1));
  ask(container, "a");
  await vi.waitFor(() => expect(alerts(container)).toContain(LIMIT_REACHED));
  unmount();
});

it("under the box it says what was used, of what, and what is left", async () => {
  const { container, unmount } = open("/assistant", (url) =>
    url === "/api/assistant/chats"
      ? Response.json({ chats: [] })
      : Response.json(INFO),
  );
  await vi.waitFor(() =>
    expect(container.textContent).toContain(
      "You have used $1.00 of your $5.00 for this month. $4.00 is left.",
    ),
  );
  unmount();
});

it("at the limit, under the box it names the day it starts again", async () => {
  const budget = { ...BUDGET, spent: 5_000_000 };
  const { container, unmount } = open("/assistant", (url) =>
    url === "/api/assistant/chats"
      ? Response.json({ chats: [] })
      : Response.json({ ...INFO, budget }),
  );
  await vi.waitFor(() =>
    expect(container.textContent).toContain(limitReached(BUDGET.resetsAt)),
  );
  unmount();
});

it("with no limit it says what was used", async () => {
  const budget = { ...BUDGET, limit: null };
  const { container, unmount } = open("/assistant", (url) =>
    url === "/api/assistant/chats"
      ? Response.json({ chats: [] })
      : Response.json({ ...INFO, budget }),
  );
  await vi.waitFor(() =>
    expect(container.textContent).toContain("You have used $1.00 this month."),
  );
  unmount();
});

/** The server's side: what a turn spends, and whether the notice was agreed to. */
function server(info: typeof INFO) {
  let spent = BUDGET.spent;
  let told = info.told;
  return (url: string, init?: RequestInit) => {
    if (url === "/api/assistant/chats") return Response.json({ chats: [] });
    if (url === "/api/personal/status")
      return Response.json({
        configured: true,
        unlocked: true,
        recoveryCodesLeft: 10,
        idleSeconds: 600,
      });
    if (url === "/api/assistant/notice") {
      told = true;
      return new Response(null, { status: 204 });
    }
    if (url === "/api/assistant/turns") return Response.json({ chat: "c1" });
    if (url.startsWith("/api/assistant/chats/c1/events")) {
      spent += 2_000_000;
      return stream(
        "ready",
        { type: "prompt", text: "a" },
        { type: "done", conversation: "x", turns: 1 },
      );
    }
    if (url === "/api/assistant" && init?.method === undefined)
      return Response.json({ ...info, told, budget: { ...BUDGET, spent } });
    return refused(500, "UNEXPECTED");
  };
}

it("the line is read again when an answer ends", async () => {
  const { container, unmount } = open("/assistant", server(INFO));
  await vi.waitFor(() =>
    expect(container.textContent).toContain(usageLine(BUDGET)),
  );
  ask(container, "a");
  await vi.waitFor(() =>
    expect(container.textContent).toContain(
      usageLine({ ...BUDGET, spent: 3_000_000 }),
    ),
  );
  unmount();
});

it("after agreeing to the notice, the line is still read again when an answer ends", async () => {
  const info = {
    ...INFO,
    personalNotes: true,
    notice: { host: "h", operator: "o", version: "1" },
  } as unknown as typeof INFO;
  const { container, unmount } = open("/assistant", server(info));
  const box = () =>
    container.querySelector('input[type="checkbox"]') as HTMLInputElement;
  await vi.waitFor(() => expect(box()?.disabled).toBe(false));
  act(() => box().click());
  await vi.waitFor(() => expect(button(container, NOTICE_AGREE)).toBeDefined());
  act(() => button(container, NOTICE_AGREE)?.click());
  await vi.waitFor(() => expect(box().checked).toBe(true));
  ask(container, "a");
  await vi.waitFor(() =>
    expect(container.textContent).toContain(
      usageLine({ ...BUDGET, spent: 3_000_000 }),
    ),
  );
  unmount();
});

it("a failed re-read after an answer shows no alert, and the chat still works", async () => {
  const serve = server(INFO);
  let answered = 0;
  const { container, fetch, unmount } = open("/assistant", (url, init) => {
    if (url.startsWith("/api/assistant/chats/c1/events")) answered++;
    if (answered > 0 && url === "/api/assistant" && init?.method === undefined)
      return refused(500, "UNEXPECTED");
    return serve(url, init);
  });
  const reads = () =>
    fetch.mock.calls.filter(([u, i]) => u === "/api/assistant" && !i?.method)
      .length;
  await vi.waitFor(() =>
    expect(container.textContent).toContain(usageLine(BUDGET)),
  );
  ask(container, "a");
  await vi.waitFor(() => expect(reads()).toBe(2));
  await act(async () => {});
  expect(alerts(container)).toEqual([]);
  expect(container.textContent).toContain(usageLine(BUDGET));
  ask(container, "b");
  await vi.waitFor(() => expect(answered).toBe(2));
  expect(alerts(container)).toEqual([]);
  unmount();
});
