/** What the desktop app's preload gives the page. Absent in a browser. */
export type AiosDesktop = { mode: "standalone" };

declare global {
  interface Window {
    aiosDesktop?: AiosDesktop;
  }
}

/** One person on one computer: no other members, and no signing out. */
export const isStandalone = () => window.aiosDesktop?.mode === "standalone";
