import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import type { ToServer } from "./server-process.js";
import { createSupervisor } from "./supervisor.js";

/** A utility process that does what it is told: kill() exits it at once. */
class FakeChild extends EventEmitter {
  sent: ToServer[] = [];
  killed = false;
  postMessage(message: ToServer) {
    this.sent.push(message);
  }
  kill() {
    this.killed = true;
    this.emit("exit", 9);
    return true;
  }
}

const options = {
  env: { PGLITE_DIR: "/data" },
  socketPath: "/tmp/aios-x/s.sock",
  launchToken: "t",
  account: { email: "local@standalone.invalid", password: "p" },
  webRoot: "/web",
};

function setup() {
  const children: FakeChild[] = [];
  const lines: string[] = [];
  const exits: boolean[] = [];
  const supervisor = createSupervisor({
    fork: () => {
      const c = new FakeChild();
      children.push(c);
      return c;
    },
    log: (line) => lines.push(line),
  });
  supervisor.onExit((expected) => exits.push(expected));
  const child = () => children.at(-1) as FakeChild;
  return { supervisor, children, child, lines, exits };
}

afterEach(() => {
  vi.useRealTimers();
});

test("start resolves on ready with firstRun", async () => {
  const { supervisor, child, lines } = setup();
  const started = supervisor.start(options);
  expect(child().sent).toEqual([{ type: "start", options }]);
  child().emit("message", { type: "log", line: "migrated" });
  child().emit("message", { type: "ready", firstRun: true });
  await expect(started).resolves.toEqual({ firstRun: true });
  expect(lines).toContain("migrated");
});

test("start rejects on failed", async () => {
  const { supervisor, child, exits } = setup();
  const started = supervisor.start(options);
  child().emit("message", { type: "failed", name: "RuntimeError" });
  await expect(started).rejects.toThrow("RuntimeError");
  // The process is ended, and that exit is not reported as unexpected.
  expect(child().killed).toBe(true);
  expect(exits).toEqual([]);
});

test("stop sends stop and resolves on exit", async () => {
  const { supervisor, child, exits } = setup();
  const started = supervisor.start(options);
  child().emit("message", { type: "ready", firstRun: false });
  await started;
  let done = false;
  const stopped = supervisor.stop().then(() => {
    done = true;
  });
  expect(child().sent.at(-1)).toEqual({ type: "stop" });
  await Promise.resolve();
  expect(done).toBe(false);
  child().emit("exit", 0);
  await stopped;
  expect(child().killed).toBe(false);
  expect(exits).toEqual([true]);
});

test("stop kills after 5 s", async () => {
  vi.useFakeTimers();
  const { supervisor, child, exits } = setup();
  const started = supervisor.start(options);
  child().emit("message", { type: "ready", firstRun: false });
  await started;
  const stopped = supervisor.stop();
  vi.advanceTimersByTime(4_999);
  expect(child().killed).toBe(false);
  vi.advanceTimersByTime(1);
  expect(child().killed).toBe(true);
  await stopped;
  expect(exits).toEqual([true]);
});

test("an exit nobody asked for calls onExit with false", async () => {
  vi.useFakeTimers();
  const { supervisor, children, child, exits } = setup();
  const started = supervisor.start(options);
  child().emit("message", { type: "ready", firstRun: false });
  await started;
  child().emit("exit", 9);
  expect(exits).toEqual([false]);
  // Nothing starts it again on its own.
  vi.advanceTimersByTime(60_000);
  expect(children).toHaveLength(1);
});
