import { expect, it } from "vitest";
import type { ServerDeps } from "../deps.js";
import { inert } from "../testing/assistant.js";
import { recordNetwork } from "./network-record.js";
import { type Sandbox, SandboxError } from "./sandbox.js";

type Item = { line: string } | { lost: true };

/** A sandbox whose log is `log`, and the rows and log lines its record wrote. */
const recorded = (
  log: Sandbox["log"],
  audit?: ServerDeps["audit"],
  sandbox: Promise<Sandbox> = Promise.resolve({
    ...inert,
    spawn: () => {
      throw new Error("test: nothing runs here");
    },
    stop: async () => {},
    log,
  }),
) => {
  const rows: Parameters<ServerDeps["audit"]>[0][] = [];
  const lines: string[] = [];
  const record = recordNetwork(
    {
      audit:
        audit ??
        (async (e) => {
          rows.push(e);
        }),
      log: (line) => lines.push(line),
    },
    "u1",
    sandbox,
  );
  return { record, rows, lines };
};

/** Lets the reader take what the log has. */
const tick = () => new Promise((r) => setImmediate(r));
const aborted = (signal: AbortSignal) =>
  new Promise<void>((r) =>
    signal.addEventListener("abort", () => r(), { once: true }),
  );
const lineTo = (host: string): Item => ({
  line: `NET:OPEN [INFO] ALLOWED /bin/claude(1) -> ${host}:443 [p]`,
});
const rowOf = (lost: boolean, ...hosts: string[]) => ({
  type: "assistant.network",
  actorId: "u1",
  data: {
    requests: hosts.map((host) => ({
      host,
      port: 443,
      allowed: 1,
      denied: 0,
    })),
    more: false,
    lost,
    unparsed: 0,
  },
});

it("what the log showed is in one row for each write, and a log that fails is said to be lost", async () => {
  let next = Promise.withResolvers<Item>();
  const { record, rows, lines } = recorded(async function* () {
    for (;;) {
      const item = await next.promise;
      next = Promise.withResolvers();
      yield item;
    }
  });
  await tick();
  next.resolve(lineTo("a.example"));
  await tick();
  await record.write();
  // Nothing new, so no row.
  await record.write();
  expect(rows).toEqual([rowOf(false, "a.example")]);
  next.resolve(lineTo("b.example"));
  await tick();
  next.reject(new TypeError("gateway text"));
  await tick();
  await record.write();
  await record.write();
  expect(rows.slice(1)).toEqual([rowOf(true, "b.example"), rowOf(true)]);
  expect(lines).toEqual(["assistant: network log ended: TypeError"]);
});

it("an end waits for the log no longer than it is told, stops the reading and writes the last row", async () => {
  let signal: AbortSignal | undefined;
  const { record, rows, lines } = recorded(async function* (s) {
    signal = s;
    await new Promise((r) => setTimeout(r, 50));
    yield lineTo("late.example");
    await aborted(s);
    yield { lost: true };
  });
  await tick();
  const ended = record.end(300);
  await new Promise((r) => setTimeout(r, 100));
  expect(signal?.aborted).toBe(false);
  expect(rows).toEqual([]);
  await ended;
  expect(signal?.aborted).toBe(true);
  // The log's own word at the stop is in the row, and is no failure to report.
  expect(rows).toEqual([rowOf(true, "late.example")]);
  expect(lines).toEqual([]);
});

it("a row that is not written and a sandbox that never started reject nothing", async () => {
  const refused = recorded(
    async function* () {
      yield lineTo("a.example");
    },
    async () => {
      throw new Error("no database");
    },
  );
  await tick();
  await refused.record.write();
  expect(refused.lines).toEqual(["assistant: network row not written"]);

  const never = recorded(
    inert.log,
    undefined,
    Promise.reject(new SandboxError("no sandbox")),
  );
  await never.record.end(60_000);
  expect(never.rows).toEqual([]);
  expect(never.lines).toEqual([]);
});
