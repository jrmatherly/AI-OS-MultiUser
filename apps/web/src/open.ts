import { useEffect, useRef } from "react";

/** Whether the component is still on the page, for an answer that may come after the person left. */
export function useOpen() {
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return open;
}
