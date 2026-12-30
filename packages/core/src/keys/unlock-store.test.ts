import { randomBytes } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import {
  type Caller,
  createUnlockStore,
  storedKeyForTest,
} from "./unlock-store.js";

const session = (sessionId: string, userId: string): Caller => ({
  kind: "session",
  sessionId,
  userId,
});
const alice1 = session("s-a1", "alice");
const alice2 = session("s-a2", "alice");
const bob1 = session("s-b1", "bob");

/** A store on a clock that `at` moves, in seconds. */
function setup() {
  let t = 0;
  const store = createUnlockStore({ idleSeconds: 900, now: () => t });
  return {
    store,
    at(seconds: number) {
      t = seconds * 1000;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

it("a second session of the same user is locked", () => {
  const { store } = setup();
  const dek = randomBytes(32);
  store.set(alice1, dek);
  expect(store.get(alice2)).toBeUndefined();
  expect(store.get(alice1)).toEqual(dek);
});

it("a caller holding another user's session id gets nothing", () => {
  const { store } = setup();
  store.set(alice1, randomBytes(32));
  expect(store.get(session("s-a1", "bob"))).toBeUndefined();
});

it("the key is gone after 901 seconds idle", () => {
  const { store, at } = setup();
  store.set(alice1, randomBytes(32));
  at(901);
  expect(store.get(alice1)).toBeUndefined();
});

// Idle for exactly idleSeconds is still unlocked; any longer is locked.
it("the key is still there at exactly 900 seconds idle and gone just after", () => {
  const { store, at } = setup();
  const dek = randomBytes(32);
  store.set(alice1, dek);
  at(900);
  expect(store.get(alice1)).toEqual(dek);
  at(1800.001);
  expect(store.get(alice1)).toBeUndefined();
});

it("setting a session again zero-fills the copy it replaces", () => {
  const { store } = setup();
  store.set(alice1, randomBytes(32));
  const held = storedKeyForTest(store, "s-a1");
  const next = randomBytes(32);
  store.set(alice1, next);
  expect(held).toEqual(Buffer.alloc(32));
  expect(store.get(alice1)).toEqual(next);
});

it("drop by a caller naming another user's session drops nothing", () => {
  const { store } = setup();
  const dek = randomBytes(32);
  store.set(alice1, dek);
  store.drop(session("s-a1", "mallory"));
  expect(store.get(alice1)).toEqual(dek);
});

it("set after stop throws and stores nothing", () => {
  const { store } = setup();
  store.stop();
  expect(() => store.set(alice1, randomBytes(32))).toThrow(
    "The unlock store is stopped",
  );
  expect(storedKeyForTest(store, "s-a1")).toBeUndefined();
});

it("get returns a buffer of its own, not a slice of a shared pool", () => {
  const { store } = setup();
  store.set(alice1, randomBytes(32));
  const out = store.get(alice1);
  expect([out?.byteOffset, out?.buffer.byteLength]).toEqual([0, 32]);
});

it("reading at 600 seconds keeps it alive at 1200", () => {
  const { store, at } = setup();
  const dek = randomBytes(32);
  store.set(alice1, dek);
  at(600);
  expect(store.get(alice1)).toEqual(dek);
  at(1200);
  expect(store.get(alice1)).toEqual(dek);
});

it("dropUser drops every session of that user", () => {
  const { store } = setup();
  for (const c of [alice1, alice2, bob1]) store.set(c, randomBytes(32));
  store.dropUser("alice");
  expect([store.get(alice1), store.get(alice2)]).toEqual([
    undefined,
    undefined,
  ]);
  expect(store.get(bob1)).toBeDefined();
});

it("dropSession drops only that session", () => {
  const { store } = setup();
  for (const c of [alice1, alice2]) store.set(c, randomBytes(32));
  store.dropSession("s-a1");
  expect(store.get(alice1)).toBeUndefined();
  expect(store.get(alice2)).toBeDefined();
});

it("the store's copy is zero-filled on drop", () => {
  const { store } = setup();
  store.set(alice1, randomBytes(32));
  const held = storedKeyForTest(store, "s-a1");
  store.drop(alice1);
  expect(held).toEqual(Buffer.alloc(32));
  expect(store.get(alice1)).toBeUndefined();
});

it("the store keeps its own copy and hands out copies", () => {
  const { store } = setup();
  const dek = randomBytes(32);
  const original = Buffer.from(dek);
  store.set(alice1, dek);
  dek.fill(1);
  const out = store.get(alice1);
  expect(out).toEqual(original);
  // A request still holding its copy is not zeroed by a drop mid-request.
  store.drop(alice1);
  expect(out).toEqual(original);
});

it("an idle key is zero-filled by the sweep without an access", () => {
  vi.useFakeTimers();
  const { store, at } = setup();
  store.set(alice1, randomBytes(32));
  store.set(bob1, randomBytes(32));
  const held = storedKeyForTest(store, "s-a1");
  at(600);
  store.get(bob1);
  at(901);
  vi.advanceTimersByTime(60_000);
  expect(held).toEqual(Buffer.alloc(32));
  expect(storedKeyForTest(store, "s-a1")).toBeUndefined();
  expect(storedKeyForTest(store, "s-b1")).toBeDefined();
});

it("stop zero-fills every key", () => {
  const { store } = setup();
  store.set(alice1, randomBytes(32));
  const held = storedKeyForTest(store, "s-a1");
  store.stop();
  expect(held).toEqual(Buffer.alloc(32));
  expect(store.get(alice1)).toBeUndefined();
});

it("a data key that is not 32 bytes is refused", () => {
  const { store } = setup();
  expect(() => store.set(alice1, randomBytes(16))).toThrow(/32 bytes/);
});

it("has tells whether a session is unlocked without refreshing its idle time", () => {
  const { store, at } = setup();
  store.set(alice1, randomBytes(32));
  at(600);
  expect(store.has(alice1)).toBe(true);
  expect(store.has(alice2)).toBe(false);
  expect(store.has(session("s-a1", "bob"))).toBe(false);
  at(901);
  expect(store.has(alice1)).toBe(false);
});

it("peek gives a copy and does not keep the key from expiring", () => {
  const { store, at } = setup();
  const dek = randomBytes(32);
  store.set(alice1, dek);
  at(600);
  const out = store.peek(alice1);
  expect(out).toEqual(dek);
  out?.fill(0);
  expect(store.peek(alice1)).toEqual(dek);
  expect(store.peek(alice2)).toBeUndefined();
  expect(store.peek(session("s-a1", "bob"))).toBeUndefined();
  at(901);
  expect(store.peek(alice1)).toBeUndefined();
  expect(storedKeyForTest(store, "s-a1")).toBeUndefined();
});
