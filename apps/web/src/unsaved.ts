import { useSyncExternalStore } from "react";
import type { Note, Scope } from "./notes";

/** An editor's text whose save failed after the person left it, with what the editor would have shown. */
export type Unsaved = {
  id: string;
  /** Whose text it is. Nobody else who signs in here sees it. */
  userId: string;
  /** The editor's address. */
  at: string;
  of: { scope: Scope } | { note: Note };
  path: string;
  title: string;
  body: string;
  newer: Note | null;
  error: string | null;
};

// In memory only, since it may be personal text. It outlives a sign-out and a password sign-in, which keep the page.
// Whatever loads a new page drops it, a provider's sign-in included, so a browser asks first.
let kept: Unsaved[] = [];
let made = 0;
const readers = new Set<() => void>();

const ask = (e: BeforeUnloadEvent) => e.preventDefault();

function set(next: Unsaved[]) {
  kept = next;
  // Not in the desktop app: Electron shows no dialog, and the window would just not close.
  if (kept.length > 0 && location.protocol !== "app:")
    addEventListener("beforeunload", ask);
  else removeEventListener("beforeunload", ask);
  for (const read of readers) read();
}

/**
 * Keeps `text`, in place of what `id` names when it is given. The id names the page load too: a history entry keeps
 * its id over a reload, and must not find a later text.
 */
export function keepUnsaved(
  text: Omit<Unsaved, "id">,
  id = `${performance.timeOrigin}-${++made}`,
): string {
  set([...kept.filter((k) => k.id !== id), { ...text, id }]);
  return id;
}

/** What was typed in a kept text's editor since. Nothing, once the text is forgotten. */
export const retypeUnsaved = (
  id: string,
  typed: Pick<Unsaved, "path" | "title" | "body">,
) => set(kept.map((k) => (k.id === id ? { ...k, ...typed } : k)));

export const findUnsaved = (id: string, userId: string) =>
  kept.find((k) => k.id === id && k.userId === userId);

export const forgetUnsaved = (id: string) =>
  set(kept.filter((k) => k.id !== id));

export const forgetUnsavedOfOthers = (userId: string) =>
  set(kept.filter((k) => k.userId === userId));

export const useUnsaved = () =>
  useSyncExternalStore(
    (changed) => {
      readers.add(changed);
      return () => readers.delete(changed);
    },
    () => kept,
  );
