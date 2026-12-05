import { useEffect, useState } from "react";
import { ApiError } from "../api/client";
import { type AssistantInfo, assistantInfo } from "./api";

/** `GET /api/assistant`, read once: undefined until it answers, null when the assistant is off. */
export function useAssistant(): AssistantInfo | undefined | null {
  const [info, setInfo] = useState<AssistantInfo | undefined | null>();
  useEffect(() => {
    assistantInfo().then(setInfo, (e) => {
      if (e instanceof ApiError && e.status === 404) setInfo(null);
    });
  }, []);
  return info;
}
