import { afterEach, expect, it, vi } from "vitest";
import { ANSWER_HIDDEN, answersKept, RUN_OUTCOME, RUN_REASON } from "../copy";
import { listing, open, run } from "./test-schedules";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const NOTE = "11111111-1111-4111-8111-111111111111";
const ANSWER = "GET /api/schedules/runs/r1";

it("an answer's image and foreign link are text, and a note link opens the note", async () => {
  const answer = `# Brief

![chart](https://evil.example/x.png) [click](https://evil.example/y) <img src=x onerror=alert(1)> [a note](/notes/${NOTE})`;
  const { container, text } = await open("/scheduled/answers/r1", {
    "GET /api/schedules": listing({ runs: [run()], keepDays: 7 }),
    [ANSWER]: { answer },
    [`GET /api/notes/${NOTE}`]: { title: "Vacation policy" },
  });
  expect(container.querySelector("h1")?.textContent).toBe("Morning brief");
  expect(container.querySelector("img")).toBeNull();
  expect(text()).toContain("https://evil.example/x.png");
  expect(text()).toContain("https://evil.example/y");
  const links = [...container.querySelectorAll(".markdown a")];
  expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
    ["Vacation policy", `/notes/${NOTE}`],
  ]);
  expect(text()).toContain(answersKept(7));
});

it("a hidden answer shows its sentence and no text", async () => {
  const { text, asked } = await open("/scheduled/answers/r1", {
    "GET /api/schedules": listing({ runs: [run({ hidden: true })] }),
    [ANSWER]: { answer: "the secret of the team" },
  });
  expect(text()).toContain(ANSWER_HIDDEN);
  expect(text()).not.toContain("the secret of the team");
  expect(asked()).toEqual(["/api/schedules"]);
});

it("a run with no answer says how it ended and asks for none", async () => {
  const { text, asked } = await open("/scheduled/answers/r1", {
    "GET /api/schedules": listing({
      runs: [run({ outcome: "failed", reason: "TIMEOUT" })],
    }),
  });
  expect(text()).toContain(RUN_OUTCOME.failed);
  expect(text()).toContain(RUN_REASON.TIMEOUT);
  expect(asked()).toEqual(["/api/schedules"]);
});

it("an answer that is not there is the not-found page", async () => {
  const h1 = (c: HTMLElement) => c.querySelector("h1")?.textContent;
  const unknown = await open("/scheduled/answers/r2", {
    "GET /api/schedules": listing({ runs: [run()] }),
  });
  expect(h1(unknown.container)).toBe("Not found");
  document.body.replaceChildren();
  // It went between the list and the answer.
  const gone = await open("/scheduled/answers/r1", {
    "GET /api/schedules": listing({ runs: [run()] }),
  });
  expect(h1(gone.container)).toBe("Not found");
});
