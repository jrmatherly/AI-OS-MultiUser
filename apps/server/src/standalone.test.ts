import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { type IncomingHttpHeaders, request } from "node:http";
import {
  type AddressInfo,
  connect,
  createServer,
  Server,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError } from "@aios/core";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AssistantCheckError } from "./assistant/mac.js";
import type { SandboxRuntime } from "./assistant/sandbox.js";
import type { ServerDeps } from "./deps.js";
import { run, stopAssistant } from "./main.js";
import {
  AssistantPortError,
  restoreStandalone,
  type Standalone,
  type StandaloneOptions,
  startStandalone,
} from "./standalone.js";
import {
  localSandbox,
  TEST_METER_KEY,
  TEST_MODEL_KEY,
} from "./testing/assistant.js";
import { countUsers, personalSetupBody } from "./testing/kit.js";
import { toolCall } from "./testing/mcp.js";
import { type FakeModel, startFakeModel } from "./testing/model.js";
import { canBind, connects, freePort } from "./testing/ports.js";

/** How many databases are open now. */
const databases = vi.hoisted(() => ({ open: 0 }));
vi.mock("@aios/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@aios/core")>();
  return {
    ...real,
    openDatabase: async (...args: Parameters<typeof real.openDatabase>) => {
      const db = await real.openDatabase(...args);
      databases.open += 1;
      const close = db.close.bind(db);
      db.close = async () => {
        await close();
        databases.open -= 1;
      };
      return db;
    },
  };
});

type Reply = { status: number; headers: IncomingHttpHeaders; text: string };

const ACCOUNT = {
  email: "owner@example.com",
  password: "standalone-password-1",
};
const INDEX = "<p>standalone page</p>";
// A PGlite start and its migrations take seconds under load.
const SLOW = 60_000;

/** Whether `p` settles within `ms`. */
const within = (p: Promise<unknown>, ms: number) =>
  Promise.race([
    p.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((r) => setTimeout(() => r(false), ms)),
  ]);

/** A connection that sends `partial` and then nothing, as a client that holds the server can. */
async function hold(
  to: { path: string } | { port: number; host: string },
  partial: string,
): Promise<{ socket: Socket; ended: Promise<void> }> {
  const socket = connect(to);
  const ended = new Promise<void>((r) => socket.once("close", () => r()));
  socket.on("error", () => {});
  await new Promise<void>((r) => socket.once("connect", () => r()));
  socket.write(partial);
  return { socket, ended };
}

// 32 bytes in base64url with one character from outside the alphabet: decoding alone skips it.
const junkTokens = () => {
  const t = randomBytes(32).toString("base64url");
  return [`${t.slice(0, 42)}!`, `${t} `, `${t.slice(0, 20)}.${t.slice(20)}`];
};

type Call = (
  method: string,
  path: string,
  headers?: Record<string, string>,
  body?: unknown,
) => Promise<Reply>;

/** One request over the socket of the server `opts` starts, with its launch token. */
const callOn = (
  opts: StandaloneOptions,
  ...[method, path, headers = {}, body]: Parameters<Call>
) =>
  send(
    opts.socketPath,
    method,
    path,
    { "x-launch-token": opts.launchToken, ...headers },
    body,
  );

/** Signs the account in, and gives the headers of its next requests. */
async function signInOn(call: Call) {
  const origin = "http://localhost";
  const r = await call("POST", "/api/auth/sign-in/email", { origin }, ACCOUNT);
  expect(r.status).toBe(200);
  const cookie = (r.headers["set-cookie"] ?? [])
    .map((c) => c.split(";")[0])
    .join("; ");
  return { cookie, origin };
}

/** One request over TCP to 127.0.0.1:`port`. `headers.host` replaces the one node sets. */
function sendTcp(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const r = request(
      { host: "127.0.0.1", port, method, path, headers },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          text += chunk;
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text }),
        );
      },
    );
    r.on("error", reject);
    r.end(body);
  });
}

function send(
  socketPath: string,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
): Promise<Reply> {
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const r = request(
      {
        socketPath,
        method,
        path,
        headers: {
          ...headers,
          ...(data === undefined
            ? {}
            : {
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(data)),
              }),
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          text += chunk;
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text }),
        );
      },
    );
    r.on("error", reject);
    r.end(data);
  });
}

describe("startStandalone", () => {
  let dir: string;
  let opts: StandaloneOptions;
  let current: Standalone | undefined;
  const lines: string[] = [];
  let firstRun: boolean;
  let listened: unknown[] = [];

  const start = async () => {
    current = await startStandalone(opts);
    return current;
  };
  const stop = async () => {
    await current?.close();
    current = undefined;
  };
  const call: Call = (...args) => callOn(opts, ...args);
  const signIn = () => signInOn(call);

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "aios-sa-"));
    const webRoot = join(dir, "web");
    await mkdir(webRoot);
    await writeFile(join(webRoot, "index.html"), INDEX);
    opts = {
      env: {
        PUBLIC_URL: "http://localhost",
        PGLITE_DIR: join(dir, "db"),
        BETTER_AUTH_SECRETS: `1:${randomBytes(32).toString("base64url")}`,
        PERSONAL_KEY_PEPPER: randomBytes(32).toString("base64"),
        // As the desktop app starts it.
        AUTH_DESKTOP_SIGN_IN: "false",
      },
      socketPath: join(dir, "s.sock"),
      launchToken: randomBytes(32).toString("base64url"),
      account: ACCOUNT,
      webRoot,
      log: (line) => {
        lines.push(line);
      },
    };
    const listen = vi.spyOn(Server.prototype, "listen");
    try {
      firstRun = (await start()).firstRun;
      listened = listen.mock.contexts;
    } finally {
      listen.mockRestore();
    }
  });

  afterAll(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });

  it("the bootstrap token and the password never reach the log", () => {
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).not.toContain(ACCOUNT.password);
      expect(line).not.toContain("one-time token");
    }
  });

  it("it listens on the socket and on no TCP port", async () => {
    expect(listened.length).toBeGreaterThan(0);
    for (const server of listened as Server[]) {
      expect(server.address()).toBe(opts.socketPath);
    }
    if (process.platform === "darwin") {
      expect((await stat(opts.socketPath)).mode & 0o777).toBe(0o600);
    }
  });

  it("a request without the launch token answers 401", async () => {
    const wrong = randomBytes(32).toString("base64url");
    const before = lines.length;
    for (const headers of [{}, { "x-launch-token": wrong }] as Record<
      string,
      string
    >[]) {
      const r = await send(opts.socketPath, "GET", "/healthz", headers);
      expect({ status: r.status, body: JSON.parse(r.text) }).toEqual({
        status: 401,
        body: { error: { code: "NO_LAUNCH_TOKEN", message: "Not allowed" } },
      });
    }
    // The app logs every request it sees, so no line means it never ran.
    expect(lines.length).toBe(before);
    expect((await call("GET", "/healthz")).status).toBe(200);
  });

  it("the account signs in with the given password and reaches /api/me", async () => {
    const r = await call("GET", "/api/me", await signIn());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toMatchObject({
      user: { email: ACCOUNT.email, name: "You" },
      orgRole: "owner",
      mustChangePassword: false,
    });
  });

  it("with AUTH_DESKTOP_SIGN_IN false, the desktop sign-in routes answer 404", async () => {
    const browser = await signIn();
    for (const path of [
      "/api/auth/electron/transfer-user?client_id=electron&state=s&code_challenge=c",
      "/api/auth/electron/token",
    ]) {
      const r = await call("POST", path, browser, {});
      expect({ path, status: r.status }).toEqual({ path, status: 404 });
    }
  });

  it("standalone has no passkey paths", async () => {
    const r = await call(
      "GET",
      "/api/auth/passkey/generate-authenticate-options",
    );
    expect(r.status).toBe(404);
  });

  it("the web UI is served from webRoot", async () => {
    for (const path of ["/", "/notes/x"]) {
      const r = await call("GET", path);
      expect({ path, status: r.status, text: r.text }).toEqual({
        path,
        status: 200,
        text: INDEX,
      });
    }
  });

  it("a PostgreSQL configuration is refused", async () => {
    const socketPath = join(dir, "pg.sock");
    const refused = startStandalone({
      ...opts,
      socketPath,
      env: { ...opts.env, DATABASE_URL: "postgres://u:p@127.0.0.1:1/x" },
    });
    await expect(refused).rejects.toThrow(ConfigError);
    await expect(refused).rejects.toThrow(/PGlite/);
    expect(existsSync(socketPath)).toBe(false);
  });

  it("standalone refuses escrow", async () => {
    const socketPath = join(dir, "escrow.sock");
    const fp = "CC6WTAB6RGSPD48JAH4BQCJV9Z";
    const refused = startStandalone({
      ...opts,
      socketPath,
      env: {
        ...opts.env,
        RECOVERY_MODE: "escrow",
        RECOVERY_CUSTODIANS: `cal:${fp} dee:${fp}`,
      },
    });
    await expect(refused).rejects.toThrow(ConfigError);
    await expect(refused).rejects.toThrow(/RECOVERY_MODE must be codes/);
    expect(existsSync(socketPath)).toBe(false);
  });

  it("an empty or short launch token is refused at start", async () => {
    const socketPath = join(dir, "short.sock");
    for (const launchToken of [
      "",
      randomBytes(16).toString("base64url"),
      ...junkTokens(),
    ]) {
      await expect(
        startStandalone({ ...opts, socketPath, launchToken }),
      ).rejects.toThrow(/32 bytes/);
      expect(existsSync(socketPath)).toBe(false);
    }
  });

  it(
    "the first start creates the account and the second does not",
    async () => {
      expect(firstRun).toBe(true);
      await stop();
      const again = await start();
      expect(again.firstRun).toBe(false);
      expect(await countUsers(again.deps)).toBe(1);
    },
    SLOW,
  );

  it(
    "close lets the folder be opened again",
    async () => {
      const headers = await signIn();
      const created = await call("POST", "/api/notes", headers, {
        scope: "org",
        path: "kept.md",
        title: "Kept",
        body: "kept across a restart",
      });
      expect(created.status).toBe(201);
      const { id } = JSON.parse(created.text) as { id: string };

      await stop();
      await start();
      const r = await call("GET", `/api/notes/${id}`, await signIn());
      expect(r.status).toBe(200);
      expect(JSON.parse(r.text)).toMatchObject({
        body: "kept across a restart",
      });
    },
    SLOW,
  );

  it(
    "close does not wait for a connection held open on the socket, and the folder opens again",
    async () => {
      const held = await hold(
        { path: opts.socketPath },
        "GET /healthz HTTP/1.1\r\nHost: loc",
      );
      try {
        expect(await within(stop(), 1_000)).toBe(true);
        expect(await within(held.ended, 1_000)).toBe(true);
      } finally {
        held.socket.destroy();
      }
      await start();
      expect((await call("GET", "/healthz")).status).toBe(200);
    },
    SLOW,
  );

  /** A copy of `archive` started on its own folder and socket, with `env` over the original's. */
  const restoredCopy = async (
    name: string,
    archive: Uint8Array,
    env: Record<string, string> = {},
  ) => {
    const folder = join(dir, `restored-${name}`);
    await restoreStandalone(folder, archive);
    const o = {
      ...opts,
      socketPath: join(dir, `${name}.sock`),
      env: { ...opts.env, PGLITE_DIR: folder, ...env },
    };
    const copy = await startStandalone(o);
    copies.push(copy);
    const callCopy = (
      method: string,
      path: string,
      headers: Record<string, string> = {},
      body?: unknown,
    ) =>
      send(
        o.socketPath,
        method,
        path,
        { "x-launch-token": o.launchToken, ...headers },
        body,
      );
    const signInCopy = async () => {
      const r = await callCopy(
        "POST",
        "/api/auth/sign-in/email",
        { origin: "http://localhost" },
        ACCOUNT,
      );
      const cookie = (r.headers["set-cookie"] ?? [])
        .map((c) => c.split(";")[0])
        .join("; ");
      return {
        status: r.status,
        headers: { cookie, origin: "http://localhost" },
      };
    };
    return { call: callCopy, signIn: signInCopy };
  };
  const copies: Standalone[] = [];
  afterAll(async () => {
    for (const c of copies) await c.close();
  });

  it(
    "a dump taken while notes are written restores every note saved before it",
    async () => {
      const running = current;
      if (running === undefined) throw new Error("not started");
      const headers = await signIn();
      const saved: string[] = [];
      let writing = true;
      const writer = (async () => {
        for (let i = 0; writing; i++) {
          if (i > 10_000) throw new Error("the writer never stopped");
          const r = await call("POST", "/api/notes", headers, {
            scope: "org",
            path: `loop/${i}.md`,
            title: `Loop ${i}`,
            body: `written in the loop ${i}`,
          });
          expect(r.status).toBe(201);
          saved.push((JSON.parse(r.text) as { id: string }).id);
        }
      })();
      let before: string[];
      let archive: Uint8Array;
      try {
        await expect
          .poll(() => saved.length, { timeout: SLOW })
          .toBeGreaterThan(5);
        before = [...saved];
        archive = await running.dump();
        await expect
          .poll(() => saved.length, { timeout: SLOW })
          .toBeGreaterThan(before.length + 2);
      } finally {
        writing = false;
        await writer;
      }

      const copy = await restoredCopy("loop", archive);
      expect((await copy.call("GET", "/readyz")).status).toBe(200);
      const { headers: h } = await copy.signIn();
      for (const id of before) {
        expect((await copy.call("GET", `/api/notes/${id}`, h)).status).toBe(
          200,
        );
      }
    },
    SLOW,
  );

  it(
    "a restored folder starts and the account signs in with the same password",
    async () => {
      const running = current;
      if (running === undefined) throw new Error("not started");
      const copy = await restoredCopy("signin", await running.dump());
      const { status, headers } = await copy.signIn();
      expect(status).toBe(200);
      const me = await copy.call("GET", "/api/me", headers);
      expect(JSON.parse(me.text)).toMatchObject({
        user: { email: ACCOUNT.email },
      });
    },
    SLOW,
  );

  it(
    "the personal space opens after a restore with the same pepper and not with another",
    async () => {
      const running = current;
      if (running === undefined) throw new Error("not started");
      const dek = randomBytes(32);
      const body = await personalSetupBody(dek);
      expect(
        (await call("POST", "/api/personal/setup", await signIn(), body))
          .status,
      ).toBe(204);
      const archive = await running.dump();

      const same = await restoredCopy("same-pepper", archive);
      const { headers } = await same.signIn();
      const material = await same.call(
        "GET",
        "/api/personal/key-material",
        headers,
      );
      expect(material.status).toBe(200);
      expect(JSON.parse(material.text)).toMatchObject({
        clientWrappedDek: body.clientWrappedDek,
      });
      expect(
        (
          await same.call("POST", "/api/personal/unlock", headers, {
            dek: dek.toString("base64"),
          })
        ).status,
      ).toBe(204);

      const other = await restoredCopy("other-pepper", archive, {
        PERSONAL_KEY_PEPPER: randomBytes(32).toString("base64"),
      });
      const o = await other.signIn();
      expect(o.status).toBe(200);
      const refused = await other.call(
        "GET",
        "/api/personal/key-material",
        o.headers,
      );
      expect({
        status: refused.status,
        code: JSON.parse(refused.text).error.code,
      }).toEqual({ status: 500, code: "DECRYPT_FAILED" });
    },
    SLOW,
  );

  it(
    "close still closes the database when the server close fails, and again is harmless",
    async () => {
      const running = current;
      if (running === undefined) throw new Error("not started");
      current = undefined;
      const closeDb = vi.spyOn(running.deps.db, "close");
      const original = Server.prototype.close;
      const failing = vi
        .spyOn(Server.prototype, "close")
        .mockImplementation(function (this: Server, cb) {
          return original.call(this, () => cb?.(new Error("close failed")));
        });
      try {
        await expect(running.close()).rejects.toThrow("close failed");
      } finally {
        failing.mockRestore();
      }
      expect(closeDb).toHaveBeenCalledTimes(1);
      await expect(running.close()).resolves.toBeUndefined();

      await start();
      expect((await call("GET", "/healthz")).status).toBe(200);
    },
    SLOW,
  );
});

describe("the connector port", () => {
  let dir: string;
  let opts: StandaloneOptions;
  let running: Standalone;
  let port: number;
  const token = randomBytes(32).toString("base64url");
  const lines: string[] = [];

  const call: Call = (...args) => callOn(opts, ...args);
  const signIn = () => signInOn(call);
  /** POST /mcp on the port, as an MCP client sends it: the bearer token, no Origin. */
  const mcp = (
    body: unknown,
    headers: Record<string, string> = {},
    bearer: string | null = token,
  ) =>
    sendTcp(
      port,
      "POST",
      "/mcp",
      {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(bearer !== null && { authorization: `Bearer ${bearer}` }),
        ...headers,
      },
      typeof body === "string" ? body : JSON.stringify(body),
    );
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await mcp(toolCall(1, name, args));
    const data = r.text.match(/^data: (.*)$/m)?.[1] ?? r.text;
    const result = JSON.parse(data).result as {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: { text: string }[];
    };
    return { reply: r, result };
  };
  const refused = (p: number) =>
    new Promise<boolean>((resolve) => {
      const s = connect(p, "127.0.0.1");
      s.once("connect", () => {
        s.destroy();
        resolve(false);
      });
      s.once("error", (e: NodeJS.ErrnoException) =>
        resolve(e.code === "ECONNREFUSED"),
      );
    });
  const bodyOf = (r: Reply) => JSON.parse(r.text) as unknown;
  const error = (code: string, message: string) => ({
    error: { code, message },
  });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "aios-sa-port-"));
    opts = {
      env: {
        PUBLIC_URL: "http://localhost",
        PGLITE_DIR: join(dir, "db"),
        BETTER_AUTH_SECRETS: `1:${randomBytes(32).toString("base64url")}`,
        PERSONAL_KEY_PEPPER: randomBytes(32).toString("base64"),
        AUTH_DESKTOP_SIGN_IN: "false",
      },
      socketPath: join(dir, "s.sock"),
      launchToken: randomBytes(32).toString("base64url"),
      account: ACCOUNT,
      webRoot: join(dir, "web"),
      log: (line) => lines.push(line),
    };
    running = await startStandalone(opts);
    port = await freePort();
  }, SLOW);

  afterAll(async () => {
    await running?.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("no connector port is open until asked", async () => {
    expect(await refused(port)).toBe(true);
    const listen = vi.spyOn(Server.prototype, "listen");
    try {
      await running.openConnector({ port, token });
      expect(listen.mock.contexts.length).toBe(1);
    } finally {
      listen.mockRestore();
    }
    expect(await refused(port)).toBe(false);
  });

  it("the port is bound to 127.0.0.1 only", async () => {
    await running.closeConnector();
    const listen = vi.spyOn(Server.prototype, "listen");
    try {
      await running.openConnector({ port, token });
      expect(
        (listen.mock.contexts as Server[]).map((s) => s.address()),
      ).toEqual([{ address: "127.0.0.1", family: "IPv4", port }]);
    } finally {
      listen.mockRestore();
    }
  });

  it("an empty or short connector token is refused", async () => {
    const other = await freePort();
    for (const t of [
      "",
      randomBytes(16).toString("base64url"),
      ...junkTokens(),
    ]) {
      await expect(
        running.openConnector({ port: other, token: t }),
      ).rejects.toThrow(/32 bytes/);
      expect(await refused(other)).toBe(true);
    }
    // The refusal left the open port as it was.
    expect(await refused(port)).toBe(false);
  });

  it("a tool call with the token works", async () => {
    const me = await call("GET", "/api/me", await signIn());
    const { reply, result } = await tool("whoami", {});
    expect(reply.status).toBe(200);
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect(result.structuredContent).toMatchObject({
      userId: (JSON.parse(me.text) as { user: { id: string } }).user.id,
      orgRole: "owner",
      client: "local",
    });
    // localhost names the same port.
    const local = await mcp(toolCall(1, "whoami", {}), {
      host: `localhost:${port}`,
    });
    expect(local.status).toBe(200);
  });

  it("a batch on the port answers 400 with the server's error body, not 500", async () => {
    const r = await mcp([toolCall(1, "whoami", {}), toolCall(2, "whoami", {})]);
    expect({ status: r.status, body: bodyOf(r) }).toEqual({
      status: 400,
      body: error("BATCH_NOT_SUPPORTED", "Send one call per request"),
    });
  });

  it("no token, and a wrong token of the same length, answer 401", async () => {
    for (const bearer of [null, randomBytes(32).toString("base64url")]) {
      const r = await mcp(toolCall(1, "whoami", {}), {}, bearer);
      expect({ status: r.status, body: bodyOf(r) }).toEqual({
        status: 401,
        body: error("INVALID_TOKEN", "The token is not valid"),
      });
    }
    const raw = await mcp(toolCall(1, "whoami", {}), { authorization: token });
    expect(raw.status).toBe(401);
  });

  it("each request on the port leaves one log line, without the token or the path asked for", async () => {
    lines.length = 0;
    await tool("whoami", {});
    const wrong = randomBytes(32).toString("base64url");
    await mcp(toolCall(1, "whoami", {}), {}, wrong);
    await sendTcp(port, "GET", "/api/notes/a-secret-path?q=1", {});
    expect(lines.map((l) => l.replace(/\d+ms$/, "Nms"))).toEqual([
      "connector port: POST /mcp 200 Nms",
      "connector port: POST /mcp 401 Nms",
      "connector port: GET another path 404 Nms",
    ]);
    expect(lines.join("\n")).not.toContain(token);
    expect(lines.join("\n")).not.toContain(wrong);
  });

  it("a Host of evil.example.com answers 403", async () => {
    for (const host of ["evil.example.com", `evil.example.com:${port}`]) {
      const r = await mcp(toolCall(1, "whoami", {}), { host });
      expect({ host, status: r.status, body: bodyOf(r) }).toEqual({
        host,
        status: 403,
        body: error("BAD_HOST", "Not allowed"),
      });
    }
  });

  it("any Origin answers 403", async () => {
    for (const origin of [
      `http://127.0.0.1:${port}`,
      "https://evil.example.com",
      "null",
    ]) {
      const r = await mcp(toolCall(1, "whoami", {}), { origin });
      expect({ origin, status: r.status, body: bodyOf(r) }).toEqual({
        origin,
        status: 403,
        body: error("BAD_ORIGIN", "The request came from another site"),
      });
    }
  });

  it("GET / and POST /api/auth/sign-in/email answer 404 on the port", async () => {
    const authorization = `Bearer ${token}`;
    for (const [method, path, body] of [
      ["GET", "/", undefined],
      ["GET", "/mcp", undefined],
      ["POST", "/api/auth/sign-in/email", JSON.stringify(ACCOUNT)],
      ["GET", "/.well-known/oauth-protected-resource/mcp", undefined],
    ] as const) {
      const r = await sendTcp(
        port,
        method,
        path,
        { authorization, "content-type": "application/json" },
        body,
      );
      expect({ path, status: r.status, body: bodyOf(r) }).toEqual({
        path,
        status: 404,
        body: error("NOT_FOUND", "Not found"),
      });
    }
  });

  it("a body over 8 MiB answers 413", async () => {
    const pad = "x".repeat(8 * 1024 * 1024);
    const r = await mcp(toolCall(1, "whoami", { pad }));
    expect({ status: r.status, body: bodyOf(r) }).toEqual({
      status: 413,
      body: error("PAYLOAD_TOO_LARGE", "The request body is too large"),
    });
  });

  it("a personal note's id is Not found.", async () => {
    const headers = await signIn();
    const dek = randomBytes(32);
    expect(
      (
        await call(
          "POST",
          "/api/personal/setup",
          headers,
          await personalSetupBody(dek),
        )
      ).status,
    ).toBe(204);
    expect(
      (
        await call("POST", "/api/personal/unlock", headers, {
          dek: dek.toString("base64"),
        })
      ).status,
    ).toBe(204);
    const created = await call("POST", "/api/notes", headers, {
      scope: "personal",
      path: "secret.md",
      title: "Secret",
      body: "only mine",
    });
    expect(created.status).toBe(201);
    const { id } = JSON.parse(created.text) as { id: string };
    const { result } = await tool("read_note", { id });
    expect({ isError: result.isError, text: result.content[0]?.text }).toEqual({
      isError: true,
      text: "Not found.",
    });
  });

  it("a note created through the port records the client local", async () => {
    const { result } = await tool("create_note", {
      scope: "org",
      path: "from-port.md",
      title: "From the port",
      body: "written by an AI app",
    });
    expect(result.isError).toBeFalsy();
    const { id } = result.structuredContent as { id: string };
    const r = await call("GET", `/api/notes/${id}/revisions`, await signIn());
    expect(
      (
        JSON.parse(r.text) as { revisions: { client?: string }[] }
      ).revisions.map((v) => v.client),
    ).toEqual(["local"]);
  });

  it("closeConnector ends held connections at once, an unfinished request's included", async () => {
    const half = await hold(
      { port, host: "127.0.0.1" },
      "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1",
    );
    // A whole request whose body has not all come: the call is in flight.
    const busy = await hold(
      { port, host: "127.0.0.1" },
      `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\nConnection: keep-alive\r\n\r\n{"jsonrpc"`,
    );
    try {
      expect(await within(running.closeConnector(), 1_000)).toBe(true);
      expect(await within(half.ended, 1_000)).toBe(true);
      expect(await within(busy.ended, 1_000)).toBe(true);
    } finally {
      half.socket.destroy();
      busy.socket.destroy();
    }
    expect(await refused(port)).toBe(true);
    await running.openConnector({ port, token });
  });

  it("closeConnector closes it", async () => {
    await running.closeConnector();
    expect(await refused(port)).toBe(true);
    await expect(running.closeConnector()).resolves.toBeUndefined();
  });

  it("a port in use reports PORT_IN_USE and the socket keeps serving", async () => {
    const holder = createServer();
    await new Promise<void>((r) => holder.listen(0, "127.0.0.1", r));
    const held = (holder.address() as AddressInfo).port;
    try {
      await expect(
        running.openConnector({ port: held, token }),
      ).rejects.toMatchObject({ code: "PORT_IN_USE" });
      expect((await call("GET", "/healthz")).status).toBe(200);
      // A free port opens after the refusal.
      await running.openConnector({ port, token });
      expect((await tool("whoami", {})).reply.status).toBe(200);
    } finally {
      holder.close();
      await running.closeConnector();
    }
  });

  it("close closes the port too", async () => {
    await running.openConnector({ port, token });
    expect(await refused(port)).toBe(false);
    await running.close();
    expect(await refused(port)).toBe(true);
  });
});

describe("the assistant in standalone", () => {
  let dir: string;
  let port: number;
  let model: FakeModel;
  let opts: StandaloneOptions;
  const lines: string[] = [];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "aios-as-"));
    model = await startFakeModel([]);
    opts = {
      env: {
        PUBLIC_URL: "http://localhost",
        PGLITE_DIR: join(dir, "db"),
        BETTER_AUTH_SECRETS: `1:${randomBytes(32).toString("base64url")}`,
        PERSONAL_KEY_PEPPER: randomBytes(32).toString("base64"),
      },
      socketPath: join(dir, "s.sock"),
      launchToken: randomBytes(32).toString("base64url"),
      account: ACCOUNT,
      webRoot: dir,
      log: (line) => {
        lines.push(line);
      },
    };
  });
  beforeEach(async () => {
    port = await freePort();
    lines.length = 0;
  });
  afterAll(async () => {
    await model.close();
    await rm(dir, { recursive: true, force: true });
  });

  /** The assistant's settings. The folder has no disk mounted on it, so the real check refuses it on every platform. */
  const env = (name = "db") => ({
    ...opts.env,
    PGLITE_DIR: join(dir, name),
    ASSISTANT_MAC_PROGRAM: "/opt/claude",
    ASSISTANT_MAC_DIR: dir,
    ASSISTANT_MODEL: "claude-test",
    ASSISTANT_MODEL_KEY: TEST_MODEL_KEY,
    ASSISTANT_METER_KEY: TEST_METER_KEY,
    ASSISTANT_METER_URL: `http://127.0.0.1:${port}`,
    ASSISTANT_METER_PORT: String(port),
  });
  /** Starts with a runtime of the test's, so with no check. */
  const startOn = (runtime: SandboxRuntime) =>
    startStandalone({ ...opts, env: env() }, { runtime, upstream: model.url });
  const call: Call = (...args) => callOn(opts, ...args);
  const signIn = () => signInOn(call);
  const ask = async (headers: Record<string, string>) => {
    const r = await call("POST", "/api/assistant/turns", headers, {
      prompt: "hi",
    });
    expect(r.status).toBe(200);
    return (JSON.parse(r.text) as { chat: string }).chat;
  };

  /** A listener on the meter's port that keeps every byte it is sent. */
  const hold = async (host: string) => {
    let got = "";
    const holder = createServer((s) => {
      s.on("data", (d) => {
        got += d;
      });
    });
    await new Promise<void>((r) => holder.listen(port, host, r));
    return {
      got: () => got,
      close: () => new Promise((r) => holder.close(r)),
    };
  };
  const answers = (host: string) => connects(port, host);

  it(
    "a question is answered over the socket, and close frees both sides of the meter's port",
    async () => {
      model.script([{ text: "from the model" }]);
      const running = await startOn(localSandbox(model));
      try {
        expect(await answers("127.0.0.1")).toBe(true);
        const headers = await signIn();
        const chat = await ask(headers);
        const events = await call(
          "GET",
          `/api/assistant/chats/${chat}/events?after=0`,
          headers,
        );
        expect(events.text).toContain("from the model");
        expect(events.text).toContain("event: done");
        expect(model.requests[0]?.headers["x-api-key"]).toBe(TEST_MODEL_KEY);
      } finally {
        await running.close();
      }
      expect(await answers("127.0.0.1")).toBe(false);
      expect(await answers("::1")).toBe(false);
    },
    SLOW,
  );

  it.for(["127.0.0.1", "::1"])(
    "a program that holds %s on the meter's port stops the start and gets nothing, and the notes open without the assistant",
    { timeout: SLOW },
    async (host, ctx) => {
      if (!(await canBind(host))) ctx.skip();
      const before = await startStandalone(opts);
      const created = await call("POST", "/api/notes", await signIn(), {
        scope: "org",
        path: `kept-${host.length}.md`,
        title: "Kept",
        body: "kept",
      });
      expect(created.status).toBe(201);
      const { id } = JSON.parse(created.text) as { id: string };
      await before.close();

      const holder = await hold(host);
      const open = databases.open;
      try {
        const refused = startOn(localSandbox(model));
        await expect(refused).rejects.toBeInstanceOf(AssistantPortError);
        await expect(refused).rejects.toHaveProperty(
          "name",
          "AssistantPortError",
        );
        expect(lines).toContain(
          `assistant: the meter's port did not open on ${host}: EADDRINUSE`,
        );
        expect(databases.open).toBe(open);
        // The side that did open is closed again.
        const free = host === "::1" ? "127.0.0.1" : "::1";
        expect(await answers(free)).toBe(false);
        const again = await startStandalone(opts);
        try {
          const r = await call("GET", `/api/notes/${id}`, await signIn());
          expect(r.status).toBe(200);
        } finally {
          await again.close();
        }
        expect(holder.got()).toBe("");
      } finally {
        await holder.close();
      }
    },
  );

  it.each([
    ["EADDRNOTAVAIL", "starts"],
    ["EAFNOSUPPORT", "starts"],
    ["EACCES", "AssistantPortError"],
  ])(
    "when ::1 answers %s, it %s",
    async (code, outcome) => {
      const original = Server.prototype.listen as (
        ...args: unknown[]
      ) => Server;
      const listen = vi
        .spyOn(Server.prototype, "listen")
        .mockImplementation(function (this: Server, ...args: unknown[]) {
          if (args[1] !== "::1") return original.apply(this, args);
          setImmediate(() =>
            this.emit("error", Object.assign(new Error("no"), { code })),
          );
          return this;
        });
      try {
        const got = await startOn(localSandbox(model)).then(
          async (s) => {
            await s.close();
            return "starts";
          },
          (e: Error) => e.name,
        );
        expect(got).toBe(outcome);
      } finally {
        listen.mockRestore();
      }
    },
    SLOW,
  );

  it("the runs end before the meter closes, and a run that fails or never ends is logged and does not keep it open", async () => {
    const stopping = async (stopAll: () => Promise<void>) => {
      const order: string[] = [];
      const log = (line: string) => void order.push(line);
      const deps = {
        log,
        assistant: {
          stopAll: () => stopAll().then(() => void order.push("runs")),
        },
        meter: { close: async () => void order.push("meter") },
      } as unknown as ServerDeps;
      await stopAssistant(deps, 50);
      return order;
    };
    expect(await stopping(() => new Promise((r) => setTimeout(r, 10)))).toEqual(
      ["runs", "meter"],
    );
    expect(await stopping(() => Promise.reject(new TypeError("no")))).toEqual([
      "assistant: runs did not stop: TypeError",
      "meter",
    ]);
    expect(await stopping(() => new Promise(() => {}))).toEqual([
      "assistant: runs did not stop: TIMEOUT",
      "meter",
    ]);
  });

  it("a sandbox that does not hold stops the start before the notes are opened", async () => {
    await expect(
      startStandalone({ ...opts, env: env("untouched") }),
    ).rejects.toBeInstanceOf(AssistantCheckError);
    expect(existsSync(join(dir, "untouched"))).toBe(false);
    expect(await answers("127.0.0.1")).toBe(false);
  });

  it("the deployed server refuses the Mac's sandbox before it opens the notes", async () => {
    for (const [name, value] of Object.entries(env("deployed")))
      vi.stubEnv(name, value);
    const on = vi.spyOn(process, "once").mockReturnValue(process);
    try {
      const refused = run();
      await expect(refused).rejects.toThrow(ConfigError);
      await expect(refused).rejects.toThrow(/ASSISTANT_MAC_PROGRAM/);
      expect(existsSync(join(dir, "deployed"))).toBe(false);
    } finally {
      on.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("OpenShell's settings are refused", async () => {
    const env = {
      ...opts.env,
      ASSISTANT_OPENSHELL_URL: "http://127.0.0.1:1",
      ASSISTANT_IMAGE: "sandbox:1",
      ASSISTANT_MODEL: "claude-test",
      ASSISTANT_MODEL_KEY: TEST_MODEL_KEY,
      ASSISTANT_METER_KEY: TEST_METER_KEY,
      ASSISTANT_METER_URL: `http://127.0.0.1:${port}`,
    };
    const refused = startStandalone({ ...opts, env });
    await expect(refused).rejects.toThrow(ConfigError);
    await expect(refused).rejects.toThrow(/ASSISTANT_MAC_PROGRAM/);
  });

  it(
    "close during an answer ends within 4 seconds when the sandbox never stops, and the folder opens again",
    async () => {
      model.script([{ hang: true }]);
      const real = localSandbox(model);
      let stops = 0;
      const running = await startOn({
        start: async (id, signal) => {
          const sandbox = await real.start(id, signal);
          return {
            ...sandbox,
            stop: () => {
              stops += 1;
              return new Promise(() => {});
            },
          };
        },
      });
      const closeDb = vi.spyOn(running.deps.db, "close");
      await ask(await signIn());
      await expect.poll(() => model.open(), { timeout: SLOW }).toBe(1);
      expect(await within(running.close(), 4_000)).toBe(true);
      expect(stops).toBe(1);
      expect(closeDb).toHaveBeenCalledTimes(1);
      expect(await answers("127.0.0.1")).toBe(false);
      await expect.poll(() => real.live()).toBe(0);
      await (await startStandalone(opts)).close();
    },
    SLOW,
  );
});
