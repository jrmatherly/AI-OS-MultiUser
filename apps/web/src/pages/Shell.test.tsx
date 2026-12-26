import { act } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { renderInto } from "../assistant/test-render";
import { USAGE } from "../copy";
import type { Note } from "../notes";
import type { Unsaved } from "../unsaved";
import { type Me, NotSaved, Shell } from "./Shell";

/** The shell for a person with `orgRole`, with the assistant on or off. */
async function open(
  orgRole: Me["orgRole"],
  assistant: boolean,
  newAnswers: number | null = null,
) {
  const me: Me = {
    user: { id: "u", email: "u@example.com", name: "U" },
    orgRole,
    teams: [],
    mustChangePassword: false,
    passkeysRemoved: false,
    isCustodian: false,
    escrowNotice: false,
    newAnswers,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/me") return Response.json(me);
      if (url === "/api/assistant") {
        return assistant
          ? Response.json({})
          : Response.json(
              { error: { code: "NOT_FOUND", message: "Not found" } },
              { status: 404 },
            );
      }
      return Response.json({});
    }),
  );
  const router = createMemoryRouter(
    [{ path: "/", element: <Shell />, children: [{ index: true }] }],
    { initialEntries: ["/"] },
  );
  const { container } = renderInto(<RouterProvider router={router} />);
  await act(async () => {});
  const links = [...container.querySelectorAll("nav a")];
  return {
    usage: links.some(
      (a) => a.textContent === USAGE && a.getAttribute("href") === "/usage",
    ),
    scheduled: links.find((a) => a.getAttribute("href") === "/scheduled")
      ?.textContent,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("the Usage link shows only for an administrator with the assistant on", async () => {
  const seen: [string, boolean, boolean][] = [];
  for (const role of ["owner", "admin", "editor", "member"] as const) {
    for (const on of [true, false]) {
      seen.push([role, on, (await open(role, on)).usage]);
      document.body.replaceChildren();
    }
  }
  expect(seen).toEqual([
    ["owner", true, true],
    ["owner", false, false],
    ["admin", true, true],
    ["admin", false, false],
    ["editor", true, false],
    ["editor", false, false],
    ["member", true, false],
    ["member", false, false],
  ]);
});

it("the Scheduled link counts the new answers, and is not there while scheduled runs are off", async () => {
  const seen: unknown[] = [];
  for (const n of [null, 0, 2]) {
    seen.push((await open("member", true, n)).scheduled);
    document.body.replaceChildren();
  }
  expect(seen).toEqual([undefined, "Scheduled", "Scheduled (2 new)"]);
});

it("a note that was not saved is named, unless it is personal or has no title", () => {
  const said = (title: string, of: unknown) => {
    const text = { title, of } as Unsaved;
    return renderInto(<NotSaved text={text} />).container;
  };
  const org = { scope: { scope: "org" } };
  // Set apart, so a character in it that turns text around ends with it.
  expect(said(" Vacation policy ", org).innerHTML).toBe(
    "Your note <bdi>Vacation policy</bdi> may not be saved. Your text is still here.",
  );
  expect(said(" ", org).textContent).toBe(
    "Your note may not be saved. Your text is still here.",
  );
  for (const of of [
    { scope: { scope: "personal" } },
    { note: { scope: "personal" } as Note },
  ])
    expect(said("My salary", of).textContent).toBe(
      "Your personal note may not be saved. Your text is still here.",
    );
});
