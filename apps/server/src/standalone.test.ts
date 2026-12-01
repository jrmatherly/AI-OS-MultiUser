import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { type IncomingHttpHeaders, request } from "node:http";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError } from "@aios/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type Standalone,
  type StandaloneOptions,
  startStandalone,
} from "./standalone.js";
import { countUsers } from "./testing/kit.js";

type Reply = { status: number; headers: IncomingHttpHeaders; text: string };

const ACCOUNT = {
  email: "owner@example.com",
  password: "standalone-password-1",
};
const INDEX = "<p>standalone page</p>";
// A PGlite start and its migrations take seconds under load.
const SLOW = 60_000;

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
  const call = (
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: unknown,
  ) =>
    send(
      opts.socketPath,
      method,
      path,
      { "x-launch-token": opts.launchToken, ...headers },
      body,
    );
  const signIn = async () => {
    const r = await call(
      "POST",
      "/api/auth/sign-in/email",
      { origin: "http://localhost" },
      ACCOUNT,
    );
    expect(r.status).toBe(200);
    const cookie = (r.headers["set-cookie"] ?? [])
      .map((c) => c.split(";")[0])
      .join("; ");
    return { cookie, origin: "http://localhost" };
  };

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

  it("an empty or short launch token is refused at start", async () => {
    const socketPath = join(dir, "short.sock");
    for (const launchToken of ["", randomBytes(16).toString("base64url")]) {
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
