import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { SIGNED_OUT } from "../api/client";
import { skillsHeld, skillsOffered } from "../copy";
import { Chat } from "./Chat";
import { renderInto } from "./test-render";

const INFO = {
  available: true,
  personalNotes: false,
  told: false,
  notice: null,
  idleSeconds: 600,
  skills: [],
};

const refused = (status: number, code: string) =>
  Response.json({ error: { code, message: "No" } }, { status });

/** Chat at `path`, with each request answered by `answer` from its path. */
function open(path: string, answer: (url: string) => Response) {
  const fetch = vi.fn(async (url: string) => answer(url));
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
