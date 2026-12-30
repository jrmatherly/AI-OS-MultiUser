import { act } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import * as drawing from "../assistant/answer";
import {
  ANSWER_HIDDEN,
  ANSWER_LOCKED,
  ANSWER_LOCKED_OWN,
  ANSWER_NOT_SHOWN,
  answersKept,
  RUN_OUTCOME,
  RUN_REASON,
  RUN_RUNNING,
} from "../copy";
import * as personal from "../personal";
import {
  ESCROW,
  listing,
  NO_CONTENT,
  open,
  refusal,
  run,
  status,
} from "./test-schedules";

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

function Throws(): never {
  throw new Error("no");
}

it("an answer that throws while it is drawn shows a sentence, and the page stays", async () => {
  const draw = vi.spyOn(drawing, "renderAnswer").mockReturnValue(<Throws />);
  // React reports the caught error on the console.
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const { container, text } = await open("/scheduled/answers/r1", {
    "GET /api/schedules": listing({ runs: [run()], keepDays: 7 }),
    [ANSWER]: { answer: "One" },
  });
  draw.mockRestore();
  quiet.mockRestore();
  expect(container.querySelector("h1")?.textContent).toBe("Morning brief");
  expect(text()).toContain(ANSWER_NOT_SHOWN);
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

it("an answer behind the unlock shows its sentence and no text", async () => {
  const secret = "my role and my priorities";
  const { container, text, asked } = await open("/scheduled/answers/r1", {
    "GET /api/schedules": listing({ runs: [run()] }),
    [ANSWER]: refusal(423, { code: "PERSONAL_LOCKED", answer: secret }),
    "GET /api/personal/status": status(false),
  });
  expect(text()).toContain(ANSWER_LOCKED);
  expect(container.innerHTML).not.toContain(secret);
  expect(asked()).toContain("/api/personal/status");
  // The unlock page brings the page's own main and heading.
  expect(container.querySelectorAll("main, h1")).toHaveLength(2);
  expect(container.querySelector("h1")?.textContent).toBe(
    "Unlock your personal space",
  );
});

it("a second answer behind the unlock has its own sentence and no text", async () => {
  const secret = "from my private notes";
  const { container, text } = await open("/scheduled/answers/r1", {
    "GET /api/schedules": listing({
      runs: [run({ kind: "finish" })],
      space: "locked",
    }),
    [ANSWER]: refusal(423, { code: "PERSONAL_LOCKED", answer: secret }),
    "GET /api/personal/status": status(false),
  });
  expect(text()).toContain(ANSWER_LOCKED_OWN);
  expect(text()).not.toContain(ANSWER_LOCKED);
  expect(container.innerHTML).not.toContain(secret);
});

it("an answer that is hidden while its page is open goes from the page", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const going = run({ id: "r2", outcome: null, endedAt: null });
  let hidden = false;
  const { text } = await open("/scheduled/answers/r1", {
    "GET /api/schedules": () =>
      Response.json(listing({ runs: [going, run({ hidden })] })),
    [ANSWER]: { answer: "the secret of the team" },
  });
  expect(text()).toContain("the secret of the team");
  hidden = true;
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(text()).toContain(ANSWER_HIDDEN);
  expect(text()).not.toContain("the secret of the team");
});

it("an answer that fails to open after the unlock says why, and opens on the next try", async () => {
  vi.spyOn(personal, "openWithPassphrase").mockImplementation(
    async () => new Uint8Array(32),
  );
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  let unlocked = false;
  const answers: Parameters<typeof open>[1] = {
    "GET /api/schedules": listing({ runs: [run()] }),
    [ANSWER]: refusal(423, { code: "PERSONAL_LOCKED" }),
    "GET /api/personal/status": () => Response.json(status(unlocked)),
    "GET /api/personal/escrow": ESCROW,
    "POST /api/personal/unlock": () => {
      unlocked = true;
      return NO_CONTENT();
    },
  };
  const { text, press, field } = await open("/scheduled/answers/r1", answers);
  const unlock = async () => {
    field("passphrase").value = "a passphrase of mine";
    await press("Unlock");
  };
  answers[ANSWER] = refusal(500, { code: "INTERNAL" });
  await unlock();
  expect(text()).toContain("The server's words");
  answers[ANSWER] = { answer: "Lead with the budget." };
  await unlock();
  expect(text()).toContain("Lead with the budget.");
  expect(text()).not.toContain("The server's words");
});

it("an answer whose lock cannot be read says why, and shows no text", async () => {
  const { text } = await open("/scheduled/answers/r1", {
    "GET /api/schedules": listing({ runs: [run()] }),
    [ANSWER]: refusal(423, { code: "PERSONAL_LOCKED" }),
    "GET /api/personal/status": refusal(500, { code: "INTERNAL" }),
  });
  expect(text()).toContain("The server's words");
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

it("a run that ends while its page is open says so in its status line, and an older answer has none", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let ended = false;
  const answers = {
    "GET /api/schedules": () =>
      Response.json(
        listing({
          runs: [run(ended ? {} : { outcome: null, endedAt: null })],
        }),
      ),
    [ANSWER]: { answer: "Lead with the budget." },
  };
  const line = (c: HTMLElement) => c.querySelector('[role="status"]');
  const { container, text } = await open("/scheduled/answers/r1", answers);
  const going = line(container);
  expect(going?.textContent).toBe(RUN_RUNNING);
  ended = true;
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(text()).toContain("Lead with the budget.");
  // The same element, or a screen reader does not say it.
  expect(line(container)).toBe(going);
  expect(going?.textContent).toBe(RUN_OUTCOME.done);

  document.body.replaceChildren();
  const later = await open("/scheduled/answers/r1", answers);
  expect(later.text()).toContain("Lead with the budget.");
  expect(line(later.container)).toBeNull();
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
