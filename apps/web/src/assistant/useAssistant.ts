import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../api/client";
import { type AssistantInfo, assistantInfo } from "./api";

/**
 * `GET /api/assistant`, read once and again on each `reload()`. `info` is
 * undefined until it answers and null when the assistant is off; `failed` is
 * any other failure. A reload keeps the old `info` until the new one arrives.
 */
export function useAssistant(): {
  info: AssistantInfo | undefined | null;
  failed?: unknown;
  reload: () => void;
} {
  const [state, setState] = useState<{
    info: AssistantInfo | undefined | null;
    failed?: unknown;
  }>({ info: undefined });
  const [reads, setReads] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reads` changing is what reads it again.
  useEffect(() => {
    let current = true;
    assistantInfo().then(
      (info) => current && setState({ info }),
      (e) =>
        current &&
        setState((s) =>
          e instanceof ApiError && e.status === 404
            ? { info: null }
            : { info: s.info, failed: e },
        ),
    );
    return () => {
      current = false;
    };
  }, [reads]);
  const reload = useCallback(() => setReads((n) => n + 1), []);
  return { ...state, reload };
}
