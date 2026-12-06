import { act } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { renderInto } from "../assistant/test-render";
import { USAGE } from "../copy";
import { type Me, Shell } from "./Shell";

/** The shell for a person with `orgRole`, with the assistant on or off. */
async function open(orgRole: Me["orgRole"], assistant: boolean) {
  const me: Me = {
    user: { id: "u", email: "u@example.com", name: "U" },
    orgRole,
    teams: [],
    mustChangePassword: false,
    passkeysRemoved: false,
    isCustodian: false,
    escrowNotice: false,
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
  return [...container.querySelectorAll("nav a")].some(
    (a) => a.textContent === USAGE && a.getAttribute("href") === "/usage",
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("the Usage link shows only for an administrator with the assistant on", async () => {
  const seen: [string, boolean, boolean][] = [];
  for (const role of ["owner", "admin", "editor", "member"] as const) {
    for (const on of [true, false]) {
      seen.push([role, on, await open(role, on)]);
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
