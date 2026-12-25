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

// In memory only, since it may be personal text. It outlives a sign-out, so an expired session does not lose it.
let kept: Unsaved[] = [];
let made = 0;
const readers = new Set<() => void>();

function set(next: Unsaved[]) {
  kept = next;
  for (const read of readers) read();
}

/** The id names the page load too: a history entry keeps its id over a reload, and must not find a later text. */
export const keepUnsaved = (text: Omit<Unsaved, "id">) =>
  set([...kept, { ...text, id: `${performance.timeOrigin}-${++made}` }]);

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
