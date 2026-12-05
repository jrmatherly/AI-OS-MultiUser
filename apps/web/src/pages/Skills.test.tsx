import { act } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { renderInto } from "../assistant/test-render";
import {
  SKILL_PERSONAL_OFF,
  SKILL_REFUSED,
  SKILL_SEND,
  skillSent,
  skillVersionHeading,
} from "../copy";
import { Skills } from "./Skills";

const SKILL = {
  name: "grill-me",
  state: "none",
  inUse: 0,
  shipped: true,
  waiting: 0,
  versions: [{ version: 1, authorId: "u", createdAt: "", authorName: "A" }],
  description: "Interview <b>me</b>",
  personal: true,
  audience: "everyone",
};

/** The Skills page, with GET answered with one skill and POST by `sent`. */
async function open(sent: () => Response, personalNotes = true) {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST"
      ? sent()
      : Response.json({ skills: [SKILL], mayApprove: false, personalNotes }),
  );
  vi.stubGlobal("fetch", fetch);
  const router = createMemoryRouter(
    [{ path: "/skills", element: <Skills /> }],
    {
      initialEntries: ["/skills"],
    },
  );
  const r = renderInto(<RouterProvider router={router} />);
  await act(async () => {});
  return { ...r, fetch };
}

async function submit(c: HTMLElement) {
  const field = (name: string) =>
    c.querySelector(`[name="${name}"]`) as HTMLInputElement;
  field("name").value = "x";
  field("description").value = "d";
  field("body").value = "b";
  const button = [...c.querySelectorAll("button")].find(
    (b) => b.textContent === SKILL_SEND,
  );
  await act(async () => button?.click());
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("lists a skill's versions, the shipped one included, and says when personal notes are off", async () => {
  const { container } = await open(
    () => new Response(null, { status: 204 }),
    false,
  );
  const links = [...container.querySelectorAll("a")].map((a) => [
    a.textContent,
    a.getAttribute("href"),
  ]);
  expect(links).toEqual([
    [skillVersionHeading(0, "grill-me"), "/skills/grill-me/0"],
    [skillVersionHeading(1, "grill-me"), "/skills/grill-me/1"],
  ]);
  expect(container.querySelector("b")).toBeNull();
  expect(container.textContent).toContain("Interview <b>me</b>");
  expect(container.textContent).toContain(SKILL_PERSONAL_OFF);
});

it("a refusal shows its field's sentence", async () => {
  const { container } = await open(() =>
    Response.json(
      { error: { code: "SKILL_INVALID", message: "No", field: "waiting" } },
      { status: 400 },
    ),
  );
  await submit(container);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    SKILL_REFUSED.waiting,
  );
});

it("a version sent says it waits and reads the list again", async () => {
  const { container, fetch } = await open(() =>
    Response.json({ name: "x", version: 1 }, { status: 201 }),
  );
  await submit(container);
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    skillSent(1, "x"),
  );
  expect(fetch.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual([
    "GET",
    "POST",
    "GET",
  ]);
});
