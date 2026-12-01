import { expect, test } from "vitest";
import { jsonRows, windowsListeners } from "./check-packaged.mjs";

const row = (pid, port) => ({
  LocalAddress: "127.0.0.1",
  LocalPort: port,
  OwningProcess: pid,
});

test("one process or listener alone is a list of one", () => {
  expect(jsonRows(JSON.stringify(row(7, 80)))).toEqual([row(7, 80)]);
  expect(jsonRows(JSON.stringify([row(7, 80), row(8, 81)]))).toHaveLength(2);
});

test("a listing that printed nothing is a failed check, not an empty one", () => {
  expect(() => jsonRows("")).toThrow("printed nothing");
  expect(() => jsonRows("\r\n")).toThrow("printed nothing");
  expect(() => windowsListeners("", [7])).toThrow("printed nothing");
});

test("only the app's own listeners are reported, in lsof's shape", () => {
  const json = JSON.stringify([row(4, 135), row(7, 47800)]);
  expect(windowsListeners(json, [7, 9])).toBe(
    "COMMAND PID NODE NAME\nAIOS 7 TCP 127.0.0.1:47800 (LISTEN)",
  );
  expect(windowsListeners(json, [9])).toBe("");
  expect(
    windowsListeners(JSON.stringify(row(7, 80)), [7]).split("\n"),
  ).toHaveLength(2);
});
