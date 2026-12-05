import { Component, type ReactNode } from "react";
import { ANSWER_NOT_SHOWN } from "../copy";

/** One answer that throws while it is drawn shows a sentence in its place, and the rest of the page stays. */
export class AnswerBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? (
      <p className="error">{ANSWER_NOT_SHOWN}</p>
    ) : (
      this.props.children
    );
  }
}
