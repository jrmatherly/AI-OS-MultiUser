import { useEffect, useState } from "react";
import { ApiError } from "../api/client";
import { type AssistantInfo, assistantInfo } from "./api";

/**
 * `GET /api/assistant`, read once. `info` is undefined until it answers and
 * null when the assistant is off; `failed` is any other failure.
 */
export function useAssistant(): {
  info: AssistantInfo | undefined | null;
  failed?: unknown;
} {
  const [state, setState] = useState<{
    info: AssistantInfo | undefined | null;
    failed?: unknown;
  }>({ info: undefined });
  useEffect(() => {
    assistantInfo().then(
      (info) => setState({ info }),
      (e) =>
        setState(
          e instanceof ApiError && e.status === 404
            ? { info: null }
            : { info: undefined, failed: e },
        ),
    );
  }, []);
  return state;
}
