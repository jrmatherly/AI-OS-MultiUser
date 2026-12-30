import { act } from "react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { alone, renderInto } from "../assistant/test-render";
import {
  BAD_LIMIT,
  BAD_PRICE,
  DEFAULT_LIMIT_FIELD,
  defaultLimitNow,
  estimatedAnswers,
  NO_DEFAULT_NOW,
  NO_LIMIT,
  NO_LIMIT_NOW,
  noLongerMember,
  personLimitField,
  personLimitNow,
  personUsesDefault,
  REMOVE_DEFAULT,
  REMOVE_LIMIT,
  SAVE,
  UNKNOWN_USER,
  USE_DEFAULT,
  USE_SHIPPED_PRICE,
  unpricedModel,
  usageTotal,
  words,
  YOUR_LIMIT_FIELD,
  yourLimit,
  yourLimitNow,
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
  /** A function is called with the request's URL. */
  usage?: object | Response | ((url: string) => Promise<Response>);
  prices?: object;
  orgRole?: Me["orgRole"];
};

/** The Usage page inside a shell whose `Me` has `orgRole`. Writes answer 204. */
async function open({
  usage = USAGE,
  prices = PRICES,
  orgRole = "admin",
}: Answers = {}) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== undefined && init.method !== "GET") {
      return new Response(null, { status: 204 });
    }
    if (url.startsWith("/api/admin/members")) return Response.json(MEMBERS);
    if (url.startsWith("/api/auth/organization/list-teams")) {
      return Response.json([]);
    }
    if (url.startsWith("/api/admin/usage")) {
      if (typeof usage === "function") return usage(url);
      return usage instanceof Response ? usage : Response.json(usage);
    }
    if (url.startsWith("/api/admin/prices")) return Response.json(prices);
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
    newAnswers: null,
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
  for (const bad of ["", "abc", "-1", "1000001", "1e3", "0x10", " "]) {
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

const select = (c: HTMLElement) =>
  c.querySelector("select") as HTMLSelectElement;
const pick = (c: HTMLElement, month: string) =>
  act(async () => {
    select(c).value = month;
    select(c).dispatchEvent(new Event("change", { bubbles: true }));
  });
/** The usage answer for the month a URL asks for, or 2026-12. */
const usageFor = (url: string) =>
  Response.json({
    ...USAGE,
    month: new URL(url, "http://x").searchParams.get("month") ?? "2026-12",
  });
const totalOf = (c: HTMLElement) =>
  [...c.querySelectorAll("p")].find((p) =>
    p.textContent?.startsWith("Total for"),
  )?.textContent;

it("the month picker asks for the month picked and shows it", async () => {
  const { container, fetch } = await open({ usage: async (u) => usageFor(u) });
  const earlier = select(container).options[1]?.value ?? "";
  await pick(container, earlier);
  expect(fetch.mock.calls.map(([url]) => url)).toContain(
    `/api/admin/usage?month=${earlier}`,
  );
  const name = select(container).options[1]?.textContent ?? "";
  expect(totalOf(container)).toBe(usageTotal(name, "$0.01"));
});

it("an older load that answers after a newer pick does not replace it", async () => {
  let first: (r: Response) => void = () => {};
  const { container } = await open({
    usage: (u) =>
      u.includes("?month=")
        ? Promise.resolve(usageFor(u))
        : new Promise<Response>((resolve) => {
            first = resolve;
          }),
  });
  const earlier = select(container).options[1]?.value ?? "";
  const name = select(container).options[1]?.textContent ?? "";
  await pick(container, earlier);
  expect(totalOf(container)).toBe(usageTotal(name, "$0.01"));
  await act(async () => first(usageFor("/api/admin/usage")));
  expect(totalOf(container)).toBe(usageTotal(name, "$0.01"));
});

it("a failed month hides the table, a good one clears the error, and a late failure for an older pick is dropped", async () => {
  let late: (r: Response) => void = () => {};
  const failing = () => Response.json({}, { status: 500 });
  const months: string[] = [];
  const { container } = await open({
    usage: (u) => {
      const asked = new URL(u, "http://x").searchParams.get("month");
      if (asked === months[1]) return Promise.resolve(failing());
      if (asked === months[2]) {
        return new Promise<Response>((resolve) => {
          late = resolve;
        });
      }
      return Promise.resolve(usageFor(u));
    },
  });
  months.push(...[...select(container).options].map((o) => o.value));
  const alert = () => container.querySelector('[role="alert"]');
  expect(totalOf(container)).toBeDefined();

  await pick(container, months[1] ?? "");
  expect(alert()).not.toBeNull();
  expect(totalOf(container)).toBeUndefined();

  await pick(container, months[2] ?? "");
  await pick(container, months[3] ?? "");
  const name = select(container).options[3]?.textContent ?? "";
  expect(alert()).toBeNull();
  expect(totalOf(container)).toBe(usageTotal(name, "$0.01"));

  await act(async () => late(failing()));
  expect(alert()).toBeNull();
  expect(totalOf(container)).toBe(usageTotal(name, "$0.01"));
});

it("the default form's Save sends micro-dollars, and Remove the default sends null", async () => {
  const { container, fetch } = await open();
  const form = formOf(container, DEFAULT_LIMIT_FIELD);
  (form.querySelector("input") as HTMLInputElement).value = "3";
  await act(async () => button(form, SAVE)?.click());
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    defaultLimitNow("$3.00"),
  );
  await act(async () =>
    button(formOf(container, DEFAULT_LIMIT_FIELD), REMOVE_DEFAULT)?.click(),
  );
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    NO_DEFAULT_NOW,
  );
  expect(writes(fetch)).toEqual([
    ["PUT", "/api/admin/usage/default-limit", { limit: 3_000_000 }],
    ["PUT", "/api/admin/usage/default-limit", { limit: null }],
  ]);
});

it("Use the price that came with the server sends DELETE for that model", async () => {
  const own = { ...ANY, model: "claude-x", shipped: false };
  const { container, fetch } = await open({
    prices: { ...PRICES, prices: [own, ANY] },
  });
  const prices = [...container.querySelectorAll("table")].at(-1) as Element;
  expect(
    [...prices.querySelectorAll("button")].filter(
      (b) => b.textContent === USE_SHIPPED_PRICE,
    ),
  ).toHaveLength(1);
  await act(async () => button(prices, USE_SHIPPED_PRICE)?.click());
  expect(writes(fetch)).toEqual([
    ["DELETE", "/api/admin/prices", { model: "claude-x" }],
  ]);
});

it("one person alone sees one sum, one limit and the prices, and changes the default limit", async () => {
  alone();
  const { container, fetch } = await open();
  const text = () => container.textContent;
  expect(text()).toContain(words().USAGE_INTRO);
  expect(text()).toContain(usageTotal("December 2026", "$0.01"));
  expect(text()).toContain(yourLimit("$2.00"));
  // The prices alone.
  expect(container.querySelectorAll("table")).toHaveLength(1);
  expect(text()).not.toMatch(/Alice|Bob|Carol/);
  const form = () => formOf(container, YOUR_LIMIT_FIELD);
  (form().querySelector("input") as HTMLInputElement).value = "4.2";
  await act(async () => button(form(), SAVE)?.click());
  const status = () => container.querySelector('[role="status"]')?.textContent;
  expect(status()).toBe(yourLimitNow("$4.20"));
  await act(async () => button(form(), REMOVE_LIMIT)?.click());
  expect(status()).toBe(NO_LIMIT_NOW);
  const path = "/api/admin/usage/default-limit";
  expect(writes(fetch)).toEqual([
    ["PUT", path, { limit: 4_200_000 }],
    ["PUT", path, { limit: null }],
  ]);
  document.body.replaceChildren();

  const none = await open({ usage: { ...USAGE, defaultLimit: null } });
  expect(none.container.textContent).toContain(yourLimit(null));
  expect(
    button(formOf(none.container, YOUR_LIMIT_FIELD), REMOVE_LIMIT),
  ).toBeUndefined();
});
