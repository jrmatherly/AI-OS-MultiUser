import { expect, test } from "vitest";
import { jsonRows, processTree, windowsListeners } from "./check-packaged.mjs";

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

test("a process older than its supposed parent is not the app's, nor is anything under it", () => {
  const rows = [
    // wininit, whose parent exited at boot, and a service under it.
    [856, 700, 10],
    [948, 856, 11],
    // The app, and its child that was given the exited parent's id.
    [5000, 4000, 90],
    [700, 5000, 95],
    [5100, 700, 96],
    // Made in the same tick as its parent.
    [5200, 5000, 90],
  ];
  expect(processTree(5000, rows).sort()).toEqual([5000, 5100, 5200, 700]);
});

test("a process with no creation time still counts as its parent's child", () => {
  expect(
    processTree(1, [
      [1, 0, 5],
      [2, 1, null],
      [3, 2, 1],
      [4, 1, undefined],
    ]),
  ).toEqual([1, 2, 3, 4]);
});
