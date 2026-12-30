import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/** The page as the desktop app shows it to one person alone, until `vi.unstubAllGlobals()`. */
export const alone = () => vi.stubGlobal("aiosDesktop", { mode: "standalone" });

/** Renders `node` into a fresh element in the document, with every effect flushed. */
export function renderInto(node: ReactNode): {
  container: HTMLElement;
  unmount(): void;
} {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(node));
  return {
    container,
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}
