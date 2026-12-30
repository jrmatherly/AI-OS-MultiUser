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

test("a start that never ends is ended by stop, is no unexpected exit, and another can follow", async () => {
  vi.useFakeTimers();
  const { supervisor, children, child, exits } = setup();
  const started = expect(supervisor.start(options)).rejects.toThrow("exited");
  const stopped = supervisor.stop();
  vi.advanceTimersByTime(5_000);
  await stopped;
  await started;
  expect(child().killed).toBe(true);
  expect(exits).toEqual([]);
  void supervisor.start(options);
  expect(children).toHaveLength(2);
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

test("dump asks the running server and resolves with its archive", async () => {
  const { supervisor, child } = setup();
  const started = supervisor.start(options);
  child().emit("message", { type: "ready", firstRun: false });
  await started;
  const dumped = supervisor.dump();
  expect(child().sent.at(-1)).toEqual({ type: "dump" });
  const archive = new Uint8Array([1, 2, 3]);
  child().emit("message", { type: "dumped", archive });
  await expect(dumped).resolves.toEqual(archive);
});

test("a failed dump rejects and leaves the server running", async () => {
  const { supervisor, child, exits } = setup();
  const started = supervisor.start(options);
  child().emit("message", { type: "ready", firstRun: false });
  await started;
  const dumped = supervisor.dump();
  child().emit("message", { type: "failed", name: "RuntimeError" });
  await expect(dumped).rejects.toThrow("RuntimeError");
  expect(child().killed).toBe(false);
  expect(exits).toEqual([]);
});

test("restore runs in its own process, which stops afterwards", async () => {
  const { supervisor, children, child, exits } = setup();
  const archive = new Uint8Array([4, 5]);
  const restored = supervisor.restore("/u/data.incoming", archive);
  expect(child().sent).toEqual([
    { type: "restore", dir: "/u/data.incoming", archive },
  ]);
  child().emit("message", { type: "restored" });
  await Promise.resolve();
  expect(child().sent.at(-1)).toEqual({ type: "stop" });
  child().emit("exit", 0);
  await expect(restored).resolves.toBeUndefined();
  expect(children).toHaveLength(1);
  expect(exits).toEqual([]);
});

test("a failed restore rejects with the name it sent", async () => {
  const { supervisor, child } = setup();
  const restored = supervisor.restore("/u/data.incoming", new Uint8Array());
  child().emit("message", { type: "failed", name: "DATA_EXISTS" });
  await Promise.resolve();
  child().emit("exit", 0);
  await expect(restored).rejects.toMatchObject({ name: "DATA_EXISTS" });
});

test("restore is refused while the server runs", async () => {
  const { supervisor, child, children } = setup();
  const started = supervisor.start(options);
  child().emit("message", { type: "ready", firstRun: false });
  await started;
  await expect(
    supervisor.restore("/u/data.incoming", new Uint8Array()),
  ).rejects.toThrow("running");
  expect(children).toHaveLength(1);
});

test("connector sends the port and token and resolves with the server's answer, in order", async () => {
  const { supervisor, child } = setup();
  const started = supervisor.start(options);
  child().emit("message", { type: "ready", firstRun: false });
  await started;
  const opened = supervisor.connector({ port: 47800, token: "k" });
  const closed = supervisor.connector(null);
  expect(child().sent.slice(-2)).toEqual([
    { type: "connector", port: 47800, token: "k" },
    { type: "connector-off" },
  ]);
  child().emit("message", {
    type: "connector-state",
    open: false,
    error: "PORT_IN_USE",
  });
  child().emit("message", { type: "connector-state", open: false });
  await expect(opened).resolves.toEqual({ open: false, error: "PORT_IN_USE" });
  await expect(closed).resolves.toEqual({ open: false });
});

test("a connector request answers closed when no server runs or it exits first", async () => {
  const { supervisor, child } = setup();
  await expect(supervisor.connector({ port: 1, token: "k" })).resolves.toEqual({
    open: false,
  });
  const started = supervisor.start(options);
  child().emit("message", { type: "ready", firstRun: false });
  await started;
  const pending = supervisor.connector({ port: 1, token: "k" });
  child().emit("exit", 9);
  await expect(pending).resolves.toEqual({ open: false });
});
