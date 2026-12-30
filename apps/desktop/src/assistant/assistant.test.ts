import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Settings } from "../settings.js";
import { createAssistant } from "./assistant.js";
import { ProgramError } from "./program.js";
import { StepError } from "./step.js";

const KEY = "sk-ant-test";
const never = () => new Promise<never>(() => {});
type Env = Record<string, string>;

/** The assistant with everything outside it faked. `did` is what it had done, in order. */
function setup(over: Partial<Settings> = {}) {
  const did: string[] = [];
  const log: string[] = [];
  const now = {
    settings: {
      mode: "standalone",
      connector: { enabled: false, port: 1 },
      assistantPreview: true,
      ...over,
    } as Settings,
    key: undefined as string | undefined,
    program: true,
    opened: true,
    changes: 0,
  };
  const program = {
    have: () => now.program,
    check: vi.fn(async () => "/a/claude"),
    ensure: vi.fn(
      async (
        _progress: (done: number, total: number) => void,
        _signal: AbortSignal,
      ) => "/a/claude",
    ),
    remove: vi.fn(async () => {
      did.push("remove program");
      now.program = false;
    }),
  };
  const disk = {
    at: "/a/memory",
    open: vi.fn(async (): Promise<void> => {
      did.push("open disk");
    }),
    clear: vi.fn(async () => {
      did.push("clear disk");
    }),
  };
  const checkKey = vi.fn(
    async (_key: string): Promise<"ok" | "refused" | "unreachable"> => "ok",
  );
  const port = vi.fn(async () => 50123);
  const storeKey = vi.fn((key: string | undefined) => {
    now.key = key;
  });
  const assistant = createAssistant({
    supported: true,
    settings: () => now.settings,
    save: (a) => {
      const { assistant: _, ...rest } = now.settings;
      now.settings = { ...rest, ...(a !== undefined && { assistant: a }) };
    },
    key: () => now.key,
    opened: () => now.opened,
    storeKey,
    checkKey,
    port,
    program,
    disk,
    log: (line) => log.push(line),
    changed: () => {
      now.changes++;
    },
  });
  const server = {
    start: vi.fn(async (env: Env) => {
      did.push(env.ASSISTANT_MODEL ? "start with" : "start without");
    }),
    stop: vi.fn(async () => {
      did.push("stop server");
    }),
    setLimit: vi.fn(async (limit: number | null) => {
      did.push(`limit ${limit}`);
    }),
  };
  const launch = () => assistant.launch({ key: now.key, ...server });
  return {
    assistant,
    now,
    did,
    log,
    program,
    disk,
    checkKey,
    port,
    storeKey,
    server,
    launch,
  };
}

/** One that was turned on before. */
function turnedOn(newLimit?: number | null) {
  const s = setup({
    assistant: {
      enabled: true,
      model: "claude-opus-5-6",
      ...(newLimit !== undefined && { newLimit }),
    },
  });
  s.now.key = KEY;
  return s;
}

const wish = {
  enabled: true,
  model: "claude-sonnet-5-6",
  key: KEY,
  limit: 20,
} as const;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("without the preview line, or in connect mode, it is hidden and nothing changes it", async () => {
  for (const over of [
    { assistantPreview: undefined },
    { mode: "connect" as const },
  ]) {
    const { assistant, now, launch, did, checkKey } = setup({
      assistant: { enabled: true, model: "claude-sonnet-5-6" },
      ...over,
    } as Partial<Settings>);
    now.key = KEY;
    await launch();
    expect(assistant.state()).toEqual({ kind: "hidden" });
    expect(did).toEqual(["clear disk", "start without"]);
    await expect(assistant.set(wish)).rejects.toThrow("refused");
    expect(checkKey).not.toHaveBeenCalled();
  }
});

test("turning it on checks the key, keeps it, has the program and only then stores the switch", async () => {
  const { assistant, now, program } = setup();
  program.ensure.mockImplementation(async () => {
    expect(now.key).toBe(KEY);
    expect(now.settings).not.toHaveProperty("assistant");
    return "/a/claude";
  });
  expect(assistant.state()).toEqual({
    kind: "off",
    model: "claude-sonnet-5-6",
    hasKey: false,
    hasProgram: true,
    needsLimit: true,
  });
  expect(await assistant.set(wish)).toBe("ok");
  expect(now.settings.assistant).toEqual({
    enabled: true,
    model: "claude-sonnet-5-6",
    newLimit: 20,
  });
  expect(assistant.state()).toEqual({ kind: "restart", to: "on" });
  expect(JSON.stringify(now.settings)).not.toContain(KEY);
});

test("a key that is refused or cannot be checked stores nothing", async () => {
  for (const said of ["refused", "unreachable"] as const) {
    const { assistant, now, checkKey, storeKey, program } = setup();
    checkKey.mockResolvedValue(said);
    expect(await assistant.set(wish)).toBe(said);
    expect(storeKey).not.toHaveBeenCalled();
    expect(program.ensure).not.toHaveBeenCalled();
    expect(now.settings).not.toHaveProperty("assistant");
    expect(assistant.state()).toMatchObject({ kind: "off", hasKey: false });
  }
});

test("with no key given the one it has is checked, and with none it is refused", async () => {
  const { assistant, now, checkKey, storeKey } = setup();
  const { key: _, ...without } = wish;
  expect(await assistant.set(without)).toBe("refused");
  now.key = "kept";
  expect(await assistant.set(without)).toBe("ok");
  expect(checkKey.mock.calls).toEqual([["kept"]]);
  expect(storeKey).not.toHaveBeenCalled();
});

test("a key the secure storage does not take changes nothing, and says so", async () => {
  const { assistant, now, storeKey, log } = setup();
  storeKey.mockImplementation(() => {
    throw Object.assign(new Error("/Users/x/secrets.bin"), { code: "EACCES" });
  });
  expect(await assistant.set(wish)).toBe("not-stored");
  expect(now.settings).not.toHaveProperty("assistant");
  expect(assistant.state()).toMatchObject({ failed: "not-stored" });
  expect(log).toEqual(["assistant: the key was not stored: EACCES"]);
});

test("the limit is asked for the first time alone, and null means none", async () => {
  const { assistant, now, launch } = setup();
  const { limit: _, ...without } = wish;
  expect(await assistant.set(without)).toBe("no-limit-given");
  expect(now.key).toBeUndefined();
  expect(await assistant.set({ ...without, limit: null })).toBe("ok");
  expect(now.settings.assistant?.newLimit).toBeNull();
  await launch();
  expect(now.settings.assistant).not.toHaveProperty("newLimit");
  // Later it is changed in Usage, so one that a page sends is not written.
  expect(await assistant.set(wish)).toBe("ok");
  expect(now.settings.assistant).not.toHaveProperty("newLimit");
});

test("a limit that no launch has set yet is kept when the person changes the model", async () => {
  const { assistant, now, launch, server } = turnedOn(20);
  server.setLimit.mockRejectedValue(new Error("no"));
  await launch();
  const { limit: _, ...without } = wish;
  expect(await assistant.set(without)).toBe("ok");
  expect(now.settings.assistant).toEqual({
    enabled: true,
    model: "claude-sonnet-5-6",
    newLimit: 20,
  });
});

test("while a key is being checked nothing else begins, and turning off what is off changes nothing", async () => {
  const { assistant, now, checkKey } = setup();
  let says = (_: "refused") => {};
  checkKey.mockImplementation(
    () =>
      new Promise((done) => {
        says = done;
      }),
  );
  const first = assistant.set(wish);
  await expect(assistant.set(wish)).rejects.toThrow("refused");
  expect(() => assistant.forgetKey()).toThrow("refused");
  says("refused");
  expect(await first).toBe("refused");

  const off = { enabled: false, model: "claude-sonnet-5-6" } as const;
  now.settings = { ...now.settings, assistant: off };
  expect(await assistant.set({ enabled: false })).toBe("ok");
  expect(assistant.state().kind).toBe("off");
});

test("anything else a page sends is refused", async () => {
  const { assistant, checkKey } = setup();
  for (const bad of [
    undefined,
    null,
    {},
    { ...wish, enabled: "yes" },
    { ...wish, model: "claude-3" },
    { ...wish, key: 7 },
    { ...wish, limit: -1 },
    { ...wish, limit: "20" },
    { ...wish, limit: Number.NaN },
  ])
    await expect(assistant.set(bad)).rejects.toThrow("refused");
  expect(checkKey).not.toHaveBeenCalled();
});

test("a download is shown as it goes, its answer does not wait for it, and it can be stopped", async () => {
  const { assistant, now, program } = setup();
  now.program = false;
  let ends = () => {};
  program.ensure.mockImplementation(async (onProgress, signal) => {
    onProgress(0, 180e6);
    onProgress(120e6, 180e6);
    onProgress(120e6 + 1, 180e6);
    await new Promise<void>((done) => {
      ends = done;
    });
    signal.throwIfAborted();
    return "/a/claude";
  });
  expect(await assistant.set(wish)).toBe("ok");
  expect(assistant.state()).toEqual({
    kind: "downloading",
    done: 120e6 + 1,
    total: 180e6,
  });
  // The first and the one that a page would show another number for.
  expect(now.changes).toBe(2);
  // A second one would use the same folder.
  await expect(assistant.set(wish)).rejects.toThrow("refused");
  await expect(assistant.removeProgram()).rejects.toThrow("refused");
  assistant.stopDownload();
  // Until it has really ended.
  expect(assistant.state().kind).toBe("downloading");
  ends();
  await vi.waitFor(() => expect(assistant.state().kind).toBe("off"));
  expect(assistant.state()).not.toHaveProperty("failed");
  expect(now.settings).not.toHaveProperty("assistant");
});

test("a download that fails says at which step, and a second try works", async () => {
  for (const at of ["download", "space", "check"] as const) {
    const { assistant, program, log } = setup();
    program.ensure.mockRejectedValueOnce(new ProgramError(at, "CODE"));
    expect(await assistant.set(wish)).toBe("ok");
    expect(assistant.state()).toMatchObject({ kind: "off", failed: at });
    expect(log).toEqual([`assistant: not turned on: ${at} CODE`]);
    await assistant.set(wish);
    expect(assistant.state()).toEqual({ kind: "restart", to: "on" });
  }
});

test("a change that fails while it is on, or did not start, says why, until the next one or a launch", async () => {
  for (const kind of ["on", "failed"] as const) {
    const s = turnedOn();
    if (kind === "failed")
      s.program.check.mockRejectedValueOnce(new ProgramError("check", "CODE"));
    await s.launch();
    s.program.ensure.mockRejectedValueOnce(
      new ProgramError("download", "CODE"),
    );
    expect(await s.assistant.set(wish)).toBe("ok");
    expect(s.assistant.state()).toMatchObject({ kind, failed: "download" });
    await s.launch();
    expect(s.assistant.state()).not.toHaveProperty("failed");
    s.program.ensure.mockRejectedValueOnce(
      new ProgramError("download", "CODE"),
    );
    await s.assistant.set(wish);
    await s.assistant.set(wish);
    expect(s.assistant.state()).toEqual({ kind: "restart", to: "on" });
  }
});

test("a launch clears an earlier disk, opens a new one, starts the server and sets the limit", async () => {
  const { assistant, now, did, server, launch } = turnedOn(20);
  expect(await launch()).toBe(true);
  expect(did).toEqual(["clear disk", "open disk", "start with", "limit 20"]);
  expect(server.start.mock.calls[0]?.[0]).toMatchObject({
    ASSISTANT_MAC_PROGRAM: "/a/claude",
    ASSISTANT_MAC_DIR: "/a/memory",
    ASSISTANT_MODEL: "claude-opus-5-6",
    ASSISTANT_MODEL_KEY: KEY,
    ASSISTANT_METER_PORT: "50123",
  });
  expect(now.settings.assistant).toEqual({
    enabled: true,
    model: "claude-opus-5-6",
  });
  expect(assistant.state()).toEqual({
    kind: "on",
    model: "claude-opus-5-6",
    port: 50123,
  });
  await launch();
  expect(server.setLimit).toHaveBeenCalledTimes(1);
});

test("a person can change the model or turn it off while it is on, and each waits for a restart", async () => {
  const { assistant, now, launch, server, program } = turnedOn();
  await launch();
  const { limit: _, key: __, ...without } = wish;
  expect(await assistant.set(without)).toBe("ok");
  expect(assistant.state()).toEqual({ kind: "restart", to: "on" });
  await expect(assistant.set({ enabled: false })).rejects.toThrow("refused");
  await launch();
  expect(assistant.state()).toMatchObject({
    kind: "on",
    model: "claude-sonnet-5-6",
  });
  expect(() => assistant.forgetKey()).toThrow("refused");
  await expect(assistant.removeProgram()).rejects.toThrow("refused");
  expect(await assistant.set({ enabled: false })).toBe("ok");
  expect(assistant.state()).toEqual({ kind: "restart", to: "off" });
  // The server that runs is not touched.
  expect(server.stop).not.toHaveBeenCalled();
  await launch();
  expect(assistant.state()).toMatchObject({
    kind: "off",
    model: "claude-sonnet-5-6",
    hasKey: true,
    needsLimit: false,
  });
  assistant.forgetKey();
  program.remove.mockRejectedValueOnce(new StepError("remove EACCES"));
  await assistant.removeProgram();
  expect(assistant.state()).toMatchObject({
    hasProgram: true,
    failed: "not-removed",
  });
  await assistant.removeProgram();
  expect(assistant.state()).toMatchObject({ hasKey: false, hasProgram: false });
  expect(assistant.state()).not.toHaveProperty("failed");
  expect(now.key).toBeUndefined();
});

test("each step that fails leaves the notes open without the assistant, its server stopped first", async () => {
  type S = ReturnType<typeof setup>;
  const fail = async () => {
    throw new StepError("step CODE");
  };
  const steps: [string, (s: S) => void, string[]][] = [
    ["the check", (s) => s.program.check.mockImplementation(fail), []],
    ["the disk", (s) => s.disk.open.mockImplementation(fail), []],
    [
      "the server",
      (s) => s.server.start.mockImplementationOnce(fail),
      ["open disk"],
    ],
    [
      "the limit",
      (s) => s.server.setLimit.mockImplementation(fail),
      ["open disk", "start with"],
    ],
  ];
  for (const [name, breaks, before] of steps) {
    const s = turnedOn(20);
    breaks(s);
    expect(await s.launch(), name).toBe(true);
    expect(s.did, name).toEqual([
      "clear disk",
      ...before,
      "stop server",
      "clear disk",
      "start without",
    ]);
    expect(s.assistant.state(), name).toEqual({
      kind: "failed",
      model: "claude-opus-5-6",
    });
    expect(s.log, name).toEqual([
      `assistant: not started: ${name === "the limit" ? "limit " : ""}step CODE`,
    ]);
    // Tried again at the next launch.
    expect(s.now.settings.assistant?.newLimit, name).toBe(20);
  }
});

test("while a launch is under way nothing of it is shown, and the page hears of its end", async () => {
  const s = turnedOn();
  let answers = () => {};
  s.server.start.mockImplementationOnce(
    () =>
      new Promise((done) => {
        answers = done;
      }),
  );
  const launched = s.launch();
  await vi.waitFor(() => expect(s.server.start).toHaveBeenCalled());
  expect(s.assistant.state()).toEqual({ kind: "hidden" });
  s.now.changes = 0;
  answers();
  await launched;
  expect(s.now.changes).toBe(1);
  expect(s.assistant.state().kind).toBe("on");
});

test("a step that never ends leaves the notes open after 30 seconds", async () => {
  type S = ReturnType<typeof setup>;
  for (const hangs of [
    (s: S) => s.program.check.mockImplementation(never),
    (s: S) => s.disk.open.mockImplementation(never),
    (s: S) => s.server.start.mockImplementationOnce(never),
    (s: S) => s.server.setLimit.mockImplementation(never),
  ]) {
    const s = turnedOn(20);
    hangs(s);
    const launched = s.launch();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(s.did).not.toContain("start without");
    expect(s.assistant.trying()).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await launched).toBe(true);
    expect(s.assistant.trying()).toBe(false);
    expect(s.did.at(-1)).toBe("start without");
    expect(s.log).toContain("assistant: not started: start TIMEOUT");
  }
});

test("a disk that opens after the start gave up is cleared, and no server is started on it", async () => {
  const s = turnedOn();
  let opens = () => {};
  s.disk.open.mockImplementation(async () => {
    await new Promise<void>((done) => {
      opens = done;
    });
    s.did.push("open disk");
  });
  const launched = s.launch();
  await vi.advanceTimersByTimeAsync(30_000);
  await launched;
  expect(s.did).toEqual(["clear disk", "stop server", "start without"]);
  opens();
  await vi.advanceTimersByTimeAsync(0);
  expect(s.did.slice(3)).toEqual(["open disk", "clear disk"]);
});

test("an earlier disk that is not cleared is logged, and no other is opened", async () => {
  for (const [clear, code] of [
    [
      async () => {
        throw new StepError("detach 1");
      },
      "detach 1",
    ],
    [never, "disk TIMEOUT"],
  ] as const) {
    const s = turnedOn();
    s.disk.clear.mockImplementation(clear);
    const launched = s.launch();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await launched).toBe(true);
    expect(s.did).toEqual(["start without"]);
    expect(s.log).toEqual([
      `assistant: an earlier disk was not cleared: ${code}`,
    ]);
    expect(s.assistant.state()).toEqual({
      kind: "failed",
      model: "claude-opus-5-6",
    });
  }
});

test("without a key or without this build's program a launch counts it as off", async () => {
  const noKey = turnedOn();
  noKey.now.key = undefined;
  await noKey.launch();
  expect(noKey.did).toEqual(["clear disk", "start without"]);
  expect(noKey.assistant.state()).toMatchObject({ kind: "off", hasKey: false });

  // After an update that moves the pin: the old one goes, and the page offers the download.
  const noProgram = turnedOn();
  noProgram.now.program = false;
  await noProgram.launch();
  expect(noProgram.did).toEqual([
    "clear disk",
    "remove program",
    "start without",
  ]);
  expect(noProgram.assistant.state()).toMatchObject({
    kind: "off",
    hasProgram: false,
  });
});

test("an earlier program that cannot be removed, or never is, leaves the notes open", async () => {
  for (const [remove, code] of [
    [
      async () => {
        throw new StepError("remove EACCES");
      },
      "remove EACCES",
    ],
    [never, "remove TIMEOUT"],
  ] as const) {
    const s = turnedOn();
    s.now.program = false;
    s.program.remove.mockImplementation(remove);
    const launched = s.launch();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await launched).toBe(true);
    expect(s.did).toEqual(["clear disk", "start without"]);
    expect(s.log).toEqual([
      `assistant: an earlier program was not removed: ${code}`,
    ]);
  }
});

test("a download that never settles does not keep the app from quitting", async () => {
  const s = setup();
  s.program.ensure.mockImplementation((progress) => {
    progress(0, 1);
    return never();
  });
  expect(await s.assistant.set(wish)).toBe("ok");
  let ended = false;
  void s.assistant.stop(s.server.stop).then(() => {
    ended = true;
  });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(ended).toBe(true);
  expect(s.log).toEqual(["assistant: a change did not stop: change TIMEOUT"]);
});

test("a download while the assistant is on says so, since what it reads still goes to Anthropic", async () => {
  const s = turnedOn();
  await s.launch();
  s.program.ensure.mockImplementation((progress) => {
    progress(1, 2);
    return never();
  });
  await s.assistant.set({ enabled: true, model: "claude-haiku-5-5" });
  expect(s.assistant.state()).toEqual({
    kind: "downloading",
    done: 1,
    total: 2,
    on: true,
  });
});

test("with the notes not opened it is hidden, and no change blames the key", async () => {
  const s = turnedOn();
  s.now.opened = false;
  s.server.start.mockRejectedValue(new Error("the server did not start"));
  await expect(s.launch()).rejects.toThrow();
  expect(s.assistant.state()).toEqual({ kind: "hidden" });
  await expect(s.assistant.set(wish)).rejects.toThrow("refused");
  expect(s.checkKey).not.toHaveBeenCalled();
});

test("the disk a killed app left is ended without a launch, and a failure is logged", async () => {
  const s = turnedOn();
  await s.assistant.clearEarlier();
  expect(s.did).toEqual(["clear disk"]);
  s.disk.clear.mockRejectedValue(new StepError("detach 1"));
  await s.assistant.clearEarlier();
  expect(s.log).toEqual([
    "assistant: an earlier disk was not cleared: detach 1",
  ]);
});

test("a server that starts neither way rejects, and has been tried once each way", async () => {
  const s = turnedOn();
  s.server.start.mockRejectedValue(new Error("the server did not start"));
  await expect(s.launch()).rejects.toThrow("did not start");
  expect(s.server.start).toHaveBeenCalledTimes(2);
});

test("a quit stops the server before it clears the disk, and ends without either when they hang", async () => {
  const s = turnedOn();
  await s.launch();
  s.did.length = 0;
  await s.assistant.stop(s.server.stop);
  expect(s.did).toEqual(["stop server", "clear disk"]);

  s.disk.clear.mockImplementation(never);
  let ended = false;
  void s.assistant.stop(s.server.stop).then(() => {
    ended = true;
  });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(ended).toBe(true);
  expect(s.log).toEqual(["assistant: the disk was not cleared: disk TIMEOUT"]);
});

test("a quit with the assistant off looks for no disk", async () => {
  const s = setup();
  await s.launch();
  s.did.length = 0;
  await s.assistant.stop(s.server.stop);
  expect(s.did).toEqual(["stop server"]);
});

test("a quit during a launch starts no server after it, and waits for the disk being made", async () => {
  const s = turnedOn();
  let opens = () => {};
  s.disk.open.mockImplementation(async () => {
    await new Promise<void>((done) => {
      opens = done;
    });
    s.did.push("open disk");
  });
  const launched = s.launch();
  await vi.advanceTimersByTimeAsync(0);
  const stopped = s.assistant.stop(s.server.stop);
  await vi.advanceTimersByTimeAsync(1_000);
  opens();
  await stopped;
  expect(await launched).toBe(false);
  expect(s.did.filter((d) => d.startsWith("start"))).toEqual([]);
  expect(s.did.indexOf("open disk")).toBeLessThan(
    s.did.lastIndexOf("clear disk"),
  );
});

test("a limit or a port that fails names its step in the log", async () => {
  const limit = turnedOn(20);
  limit.server.setLimit.mockRejectedValue(new Error("answered 404"));
  await limit.launch();
  expect(limit.log).toEqual(["assistant: not started: limit Error"]);

  const port = turnedOn();
  port.port.mockRejectedValue(
    Object.assign(new Error("no"), { code: "EMFILE" }),
  );
  await port.launch();
  expect(port.log).toEqual(["assistant: not started: port EMFILE"]);
});

test("a server that ended, or was stopped for a restore, no longer shows it as on", async () => {
  const died = turnedOn();
  await died.launch();
  died.now.changes = 0;
  died.assistant.serverEnded();
  expect(died.assistant.state()).toEqual({
    kind: "failed",
    model: "claude-opus-5-6",
  });
  expect(died.now.changes).toBe(1);
  // Its disk is still there for the quit.
  died.did.length = 0;
  await died.assistant.stop(died.server.stop);
  expect(died.did).toEqual(["stop server", "clear disk"]);

  const stopped = turnedOn();
  await stopped.launch();
  await stopped.assistant.stop(stopped.server.stop);
  expect(stopped.assistant.state()).toEqual({
    kind: "failed",
    model: "claude-opus-5-6",
  });

  const off = setup();
  await off.launch();
  off.assistant.serverEnded();
  expect(off.assistant.state().kind).toBe("off");
});

test("a quit while an earlier disk is being cleared waits for that", async () => {
  const s = turnedOn();
  let clears = () => {};
  s.disk.clear.mockImplementation(async () => {
    await new Promise<void>((done) => {
      clears = done;
    });
    s.did.push("clear disk");
  });
  const launched = s.launch();
  await vi.advanceTimersByTimeAsync(0);
  let ended = false;
  const stopped = s.assistant.stop(s.server.stop).then(() => {
    ended = true;
  });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ended).toBe(false);
  s.disk.clear.mockImplementation(async () => {});
  clears();
  await stopped;
  expect(await launched).toBe(false);
  expect(s.did).toEqual(["stop server", "clear disk"]);
});

test("a stop as the download ends stores nothing", async () => {
  const s = setup();
  s.program.ensure.mockImplementation(async (onProgress) => {
    onProgress(180e6, 180e6);
    s.assistant.stopDownload();
    return "/a/claude";
  });
  expect(await s.assistant.set(wish)).toBe("ok");
  await vi.waitFor(() => expect(s.assistant.state().kind).toBe("off"));
  expect(s.now.settings).not.toHaveProperty("assistant");
});

test("a server started again during a download leaves what it has so far", async () => {
  const s = setup();
  await s.launch();
  s.now.program = false;
  s.program.ensure.mockImplementation((onProgress) => {
    onProgress(0, 180e6);
    return never();
  });
  expect(await s.assistant.set(wish)).toBe("ok");
  await s.launch();
  expect(s.program.remove).not.toHaveBeenCalled();
});

test("a quit or a restore ends a turn-on that is under way, and it stores nothing after", async () => {
  const s = setup();
  s.program.ensure.mockImplementation(
    (onProgress, signal) =>
      new Promise((_resolve, reject) => {
        onProgress(0, 180e6);
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  expect(await s.assistant.set(wish)).toBe("ok");
  await s.assistant.stop(s.server.stop);
  expect(s.now.settings).not.toHaveProperty("assistant");

  // And one whose key is still being checked.
  const t = setup();
  let says = (_: "ok") => {};
  t.checkKey.mockImplementation(
    () =>
      new Promise((done) => {
        says = done;
      }),
  );
  const asked = t.assistant.set(wish);
  const stopped = t.assistant.stop(t.server.stop);
  says("ok");
  await stopped;
  await expect(asked).rejects.toThrow("refused");
  expect(t.now.key).toBeUndefined();
});

test("a database that is another one leaves the preview line alone, and asks for the limit again", async () => {
  const s = turnedOn();
  s.assistant.forget();
  expect(s.now.settings).not.toHaveProperty("assistant");
  expect(s.now.settings.assistantPreview).toBe(true);
  const { limit: _, ...without } = wish;
  expect(await s.assistant.set(without)).toBe("no-limit-given");
});

test("on any other computer, and in --check-only, nothing of it runs", async () => {
  const s = turnedOn();
  const clear = vi.fn(async () => {});
  const other = createAssistant({
    supported: false,
    settings: () => s.now.settings,
    save: () => {},
    key: () => KEY,
    opened: () => true,
    storeKey: () => {},
    checkKey: s.checkKey,
    port: async () => 1,
    program: s.program,
    disk: { ...s.disk, clear },
    log: () => {},
    changed: () => {},
  });
  const launched = other.launch({ key: KEY, ...s.server });
  await other.stop(s.server.stop);
  await launched;
  expect(other.state()).toEqual({ kind: "hidden" });
  expect(clear).not.toHaveBeenCalled();
  expect(s.did).toEqual(["start without", "stop server"]);
});
