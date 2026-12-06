import { act } from "react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { renderInto } from "../assistant/test-render";
import {
  BAD_LIMIT,
  BAD_PRICE,
  estimatedAnswers,
  NO_LIMIT,
  noLongerMember,
  personLimitField,
  personLimitNow,
  personUsesDefault,
  SAVE,
  UNKNOWN_USER,
  USE_DEFAULT,
  unpricedModel,
} from "../copy";
import type { Me } from "./Shell";
import { Usage } from "./Usage";

const person = (id: string, name: string) => ({
  id,
  name,
  email: `${id}@example.com`,
  directory: false,
});
const MEMBERS = {
  members: ["alice", "bob", "carol"].map((n) => ({
    ...person(n, n[0]?.toUpperCase() + n.slice(1)),
    role: "member",
    teamIds: [],
  })),
  removed: [{ ...person("gone", "Gone"), byDirectory: false }],
};
const tokens = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
};
const row = (userId: string, spent: number, answers = 1, estimated = 0) => ({
  userId,
  spent,
  answers,
  estimated,
  tokens,
});
const USAGE = {
  month: "2026-12",
  defaultLimit: 2_000_000,
  people: [row("alice", 2), row("bob", 2), row("carol", 2)],
  limits: [{ userId: "alice", limit: 5_000_000 }],
  unpriced: [] as string[],
};
const ANY = {
  model: "",
  input: 10_000_000,
  output: 50_000_000,
  cacheRead: 1_000_000,
  cacheWrite5m: 12_500_000,
  cacheWrite1h: 20_000_000,
  shipped: true,
};
const PRICES = { checked: "2026-12-05", prices: [ANY] };

type Answers = {
  usage?: object | Response;
  orgRole?: Me["orgRole"];
};

/** The Usage page inside a shell whose `Me` has `orgRole`. Writes answer 204. */
async function open({ usage = USAGE, orgRole = "admin" }: Answers = {}) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== undefined && init.method !== "GET") {
      return new Response(null, { status: 204 });
    }
    if (url.startsWith("/api/admin/members")) return Response.json(MEMBERS);
    if (url.startsWith("/api/auth/organization/list-teams")) {
      return Response.json([]);
    }
    if (url.startsWith("/api/admin/usage")) {
      return usage instanceof Response ? usage : Response.json(usage);
    }
    if (url.startsWith("/api/admin/prices")) return Response.json(PRICES);
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  const me: Me = {
    user: { id: "admin", email: "a@example.com", name: "Admin" },
    orgRole,
    teams: [],
    mustChangePassword: false,
    passkeysRemoved: false,
    isCustodian: false,
    escrowNotice: false,
  };
  const router = createMemoryRouter(
    [
      {
        element: <Outlet context={me} />,
        children: [{ path: "/usage", element: <Usage /> }],
      },
    ],
    { initialEntries: ["/usage"] },
  );
  const r = renderInto(<RouterProvider router={router} />);
  await act(async () => {});
  return { ...r, fetch };
}

/** The usage table's rows, cell by cell. */
const cells = (c: HTMLElement) =>
  [...(c.querySelector("table")?.querySelectorAll("tbody tr") ?? [])].map(
    (tr) => [...tr.querySelectorAll("th, td")].map((td) => td.textContent),
  );

const button = (scope: Element, text: string) =>
  [...scope.querySelectorAll("button")].find((b) => b.textContent === text);

/** The form whose field is labelled `label`. */
const formOf = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll("form")].find((f) =>
    f.querySelector("label")?.textContent?.startsWith(label),
  ) as HTMLFormElement;

const writes = (fetch: ReturnType<typeof vi.fn>) =>
  fetch.mock.calls
    .filter(([, init]) => init?.method !== undefined && init.method !== "GET")
    .map(([url, init]) => [init?.method, url, JSON.parse(String(init?.body))]);

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("it lists each member with what they used and their limit, the default or their own", async () => {
  const { container } = await open();
  expect(cells(container)).toEqual([
    ["Alice", "$0.01", "$5.00, their own", "1"],
    ["Bob", "$0.01", "$2.00, the default", "1"],
    ["Carol", "$0.01", "$2.00, the default", "1"],
  ]);
  // Summed in micro-dollars and rounded once: three rows of $0.01 are $0.01 in all.
  expect(container.textContent).toContain("Total for December 2026: $0.01");
  document.body.replaceChildren();

  const none = await open({
    usage: { ...USAGE, defaultLimit: null, limits: [], people: [] },
  });
  expect(cells(none.container)).toEqual([
    ["Alice", "$0.00", NO_LIMIT, "0"],
    ["Bob", "$0.00", NO_LIMIT, "0"],
    ["Carol", "$0.00", NO_LIMIT, "0"],
  ]);
});

it("a person who has left is listed under their name", async () => {
  const { container } = await open({
    usage: {
      ...USAGE,
      people: [row("gone", 1_234_567, 3), row("stranger", 1)],
    },
  });
  expect(cells(container).slice(3)).toEqual([
    [noLongerMember("Gone"), "$1.24", "$2.00, the default", "3"],
    [UNKNOWN_USER, "$0.01", "$2.00, the default", "1"],
  ]);
});

it("saving a person's limit sends micro-dollars, and Use the default sends null", async () => {
  const { container, fetch } = await open();
  const form = formOf(container, personLimitField("Alice"));
  const field = form.querySelector("input") as HTMLInputElement;
  field.value = "4.2";
  await act(async () => button(form, SAVE)?.click());
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    personLimitNow("Alice", "$4.20"),
  );
  await act(async () =>
    button(formOf(container, personLimitField("Alice")), USE_DEFAULT)?.click(),
  );
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    personUsesDefault("Alice"),
  );
  expect(writes(fetch)).toEqual([
    ["PUT", "/api/admin/usage/limits/alice", { limit: 4_200_000 }],
    ["PUT", "/api/admin/usage/limits/alice", { limit: null }],
  ]);
});

it("a bad amount shows its sentence and sends nothing", async () => {
  const { container, fetch } = await open();
  for (const bad of ["", "abc", "-1", "1000001"]) {
    const form = formOf(container, personLimitField("Bob"));
    (form.querySelector("input") as HTMLInputElement).value = bad;
    await act(async () => button(form, SAVE)?.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      BAD_LIMIT,
    );
  }
  expect(writes(fetch)).toEqual([]);
});

it("a model with no price of its own is named above the prices", async () => {
  const { container } = await open({
    usage: { ...USAGE, unpriced: ["fake"] },
  });
  const said = [...container.querySelectorAll("p")].find(
    (p) => p.textContent === unpricedModel("fake"),
  );
  const prices = [...container.querySelectorAll("table")].at(-1);
  expect(said).toBeDefined();
  expect(prices).toBeDefined();
  expect(
    // biome-ignore lint/style/noNonNullAssertion: both checked above
    said!.compareDocumentPosition(prices!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("estimated answers are counted in one sentence", async () => {
  const one = await open({
    usage: { ...USAGE, people: [row("alice", 2, 1, 1)] },
  });
  expect(one.container.textContent).toContain(estimatedAnswers(1));
  document.body.replaceChildren();
  const many = await open({
    usage: { ...USAGE, people: [row("alice", 2, 4, 2), row("bob", 2, 1, 1)] },
  });
  expect(many.container.textContent).toContain(estimatedAnswers(3));
  expect(many.container.textContent).not.toContain(estimatedAnswers(1));
});

it("someone who is not an administrator gets the not-found page", async () => {
  const member = await open({ orgRole: "editor" });
  expect(member.container.querySelector("h1")?.textContent).toBe("Not found");
  document.body.replaceChildren();
  // The assistant is off: the server says the route is not there.
  const off = await open({
    usage: Response.json(
      { error: { code: "NOT_FOUND", message: "Not found" } },
      { status: 404 },
    ),
  });
  expect(off.container.querySelector("h1")?.textContent).toBe("Not found");
});

it("saving a price sends each rate in micro-dollars, and a bad one sends nothing", async () => {
  const { container, fetch } = await open();
  const prices = [...container.querySelectorAll("table")].at(-1) as Element;
  const field = (n: number) =>
    prices.querySelectorAll("tbody input")[n] as HTMLInputElement;
  field(0).value = "2.5";
  await act(async () => button(prices, SAVE)?.click());
  expect(writes(fetch)).toEqual([
    [
      "PUT",
      "/api/admin/prices",
      {
        model: "",
        input: 2_500_000,
        output: 50_000_000,
        cacheRead: 1_000_000,
        cacheWrite5m: 12_500_000,
        cacheWrite1h: 20_000_000,
      },
    ],
  ]);
  field(1).value = "x";
  await act(async () => button(prices, SAVE)?.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    BAD_PRICE,
  );
  expect(writes(fetch)).toHaveLength(1);
});
