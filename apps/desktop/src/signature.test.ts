import { expect, test } from "vitest";
import { honoursCheckOnly, type Run, releaseSignature } from "./signature.js";

const ran =
  (r: ReturnType<Run>): Run =>
  () =>
    r;
const failedToStart = ran({
  status: null,
  stdout: undefined,
  stderr: undefined,
  error: new Error("spawn codesign ENOENT"),
});

test("macOS: Developer ID is signed; ad hoc and no signature are unsigned", () => {
  const mac = (stderr: string, status = 0) =>
    releaseSignature("darwin", "/A.app", ran({ status, stderr, stdout: "" }));
  expect(
    mac("Authority=Developer ID Application: Example (ABCDE12345)\n"),
  ).toBe("signed");
  expect(mac("Signature=adhoc\nTeamIdentifier=not set\n")).toBe("unsigned");
  expect(mac("/A.app: code object is not signed at all\n", 1)).toBe("unsigned");
  expect(mac("/A.app: No such file or directory\n", 1)).toBe("unknown");
});

test("Windows: Valid is signed, NotSigned unsigned, anything else unknown", () => {
  const win = (stdout: string) =>
    releaseSignature("win32", "C:\\A.exe", ran({ status: 0, stdout }));
  expect(win("Valid\r\n")).toBe("signed");
  expect(win("NotSigned\r\n")).toBe("unsigned");
  expect(win("HashMismatch\r\n")).toBe("unknown");
  expect(win("")).toBe("unknown");
});

test("a tool that cannot start is unknown, not a throw", () => {
  expect(releaseSignature("darwin", "/A.app", failedToStart)).toBe("unknown");
  expect(releaseSignature("win32", "C:\\A.exe", failedToStart)).toBe("unknown");
});

test("--check-only is honoured only by a build known to be unsigned", () => {
  expect(honoursCheckOnly("unsigned")).toBe(true);
  expect(honoursCheckOnly("signed")).toBe(false);
  expect(honoursCheckOnly("unknown")).toBe(false);
});
