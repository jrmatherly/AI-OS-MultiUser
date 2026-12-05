import { expect, it, vi } from "vitest";
import { ANSWER_NOT_SHOWN } from "../copy";
import { AnswerBoundary } from "./AnswerBoundary";
import { renderInto } from "./test-render";

function Throws(): never {
  throw new Error("no");
}

it("an answer that throws shows the could-not-be-shown sentence, and the next answer still shows", () => {
  // React reports the caught error on the console.
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const { container, unmount } = renderInto(
    <>
      <AnswerBoundary>
        <Throws />
      </AnswerBoundary>
      <AnswerBoundary>
        <p>next</p>
      </AnswerBoundary>
    </>,
  );
  expect(container.textContent).toBe(`${ANSWER_NOT_SHOWN}next`);
  unmount();
  quiet.mockRestore();
});
