import { expect, test } from "vitest";
import {
  checkFault,
  honoursCheckOnly,
  type Run,
  releaseSignature,
} from "./signature.js";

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

test("Windows: PowerShell gets the app's path and no inherited PSModulePath", () => {
  let seen: NodeJS.ProcessEnv | undefined;
  releaseSignature(
    "win32",
    "C:\\A.exe",
    (_c, _a, o) => {
      seen = o.env;
      return { status: 0, stdout: "Valid" };
    },
    { PSModulePath: "C:\\pwsh7\\Modules", SystemRoot: "C:\\Windows" },
  );
  expect(seen).toEqual({
    SystemRoot: "C:\\Windows",
    AIOS_EXE_PATH: "C:\\A.exe",
  });
});

test("a tool that cannot start is unknown, not a throw", () => {
  expect(releaseSignature("darwin", "/A.app", failedToStart)).toBe("unknown");
  expect(releaseSignature("win32", "C:\\A.exe", failedToStart)).toBe("unknown");
});

test("each check runs its tool by full path, with a timeout", () => {
  const calls: Parameters<Run>[] = [];
  const record: Run = (...args) => {
    calls.push(args);
    return { status: 0, stdout: "", stderr: "" };
  };
  releaseSignature("darwin", "/A.app", record);
  releaseSignature("win32", "C:\\A.exe", record, { SystemRoot: "D:\\Win" });
  releaseSignature("win32", "C:\\A.exe", record, {});
  expect(calls.map(([command]) => command)).toEqual([
    "/usr/bin/codesign",
    "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  ]);
  expect(calls.map(([, , options]) => options.timeout)).toEqual([
    5000, 20_000, 20_000,
  ]);
});

test("a check that timed out is unknown", () => {
  const timedOut = ran({
    status: null,
    stdout: "",
    stderr: "/A.app: code object is not signed at all\n",
    error: Object.assign(new Error("spawnSync ETIMEDOUT"), {
      code: "ETIMEDOUT",
    }),
  });
  expect(releaseSignature("darwin", "/A.app", timedOut)).toBe("unknown");
  expect(releaseSignature("win32", "C:\\A.exe", timedOut)).toBe("unknown");
});

test("a path that holds codesign's phrases is not taken for an answer", () => {
  const dir = "/Users/example/code object is not signed at all";
  const missing = `${dir}/A.app: No such file or directory\n`;
  expect(
    releaseSignature(
      "darwin",
      `${dir}/A.app`,
      ran({ status: 1, stderr: missing }),
    ),
  ).toBe("unknown");
  // The phrase with a zero exit is not codesign's refusal either.
  expect(
    releaseSignature(
      "darwin",
      "/A.app",
      ran({ status: 0, stderr: "/A.app: code object is not signed at all\n" }),
    ),
  ).toBe("unknown");
  const named = "/Users/example/Authority=Developer ID Application: X/A.app";
  expect(
    releaseSignature(
      "darwin",
      named,
      ran({
        status: 1,
        stderr: `${named}: code object is not signed at all\n`,
      }),
    ),
  ).toBe("unsigned");
});

test("--check-only is honoured only by a build known to be unsigned", () => {
  expect(honoursCheckOnly("unsigned")).toBe(true);
  expect(honoursCheckOnly("signed")).toBe(false);
  expect(honoursCheckOnly("unknown")).toBe(false);
});

test("the log's reason names the error, or the exit status and what the tool said", () => {
  expect(
    checkFault({
      status: null,
      error: Object.assign(new Error("spawnSync ETIMEDOUT"), {
        code: "ETIMEDOUT",
      }),
    }),
  ).toBe("ETIMEDOUT");
  expect(checkFault({ status: null, error: new TypeError("x") })).toBe(
    "TypeError",
  );
  expect(checkFault({ status: 0, stdout: "HashMismatch\r\n" })).toBe(
    'exit 0, "HashMismatch"',
  );
  expect(checkFault({ status: 1, stdout: "", stderr: "" })).toBe(
    "exit 1, no output",
  );
  expect(checkFault({ status: 0, stdout: "x".repeat(500) })).toHaveLength(
    'exit 0, ""'.length + 200,
  );
});
