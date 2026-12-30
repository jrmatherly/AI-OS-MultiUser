import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import {
  type ClientRequest,
  createServer,
  globalAgent as httpAgent,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  request,
  type ServerResponse,
} from "node:http";
import {
  createServer as createHttpsServer,
  globalAgent,
  request as httpsRequest,
} from "node:https";
import { type AddressInfo, connect, Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { rootCertificates } from "node:tls";
import {
  costOf,
  type Db,
  openDatabase,
  priceFor,
  recordUsage,
  type ScheduleSettings,
  type Served,
  scheduleSettings,
  setLimit,
  setScheduleSettings,
  withSystem,
  withUser,
} from "@aios/core";
import { asOwner, sql as ownerSql, withOwnerTx } from "@aios/core/testing";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { TEST_METER_KEY } from "../testing/assistant.js";
import { certificate } from "../testing/certificate.js";
import { forEachServerEngine, type Kit, newMember } from "../testing/kit.js";
import { canBind, connects } from "../testing/ports.js";
import {
  createMeter,
  MAX_BODY_BYTES,
  type MeterTurn,
  TURN_HEADER,
} from "./meter.js";

const MODEL_KEY = "sk-model-key-canary-7d2e";
const MODEL = "claude-sonnet-4-6";
const MIB = 1 << 20;

// ---- the upstream: records what it received and answers as the test says

type Got = {
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
  complete: boolean;
  /** The meter closed the connection before the answer ended. */
  closed: boolean;
  res: ServerResponse;
};

type Upstream = {
  url: string;
  got: Got[];
  answer: (got: Got, res: ServerResponse) => void;
  /** The n-th request, once its body has arrived. */
  arrived(n: number): Promise<Got>;
  close(): Promise<void>;
};

const frame = (type: string, data: object) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const messageStart = (input: number, model = MODEL) =>
  frame("message_start", {
    message: {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model,
      content: [],
      usage: {
        input_tokens: input,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  });
const textDelta = (text: string) =>
  frame("content_block_delta", {
    index: 0,
    delta: { type: "text_delta", text },
  });
const messageEnd = (output: number) =>
  frame("message_delta", {
    delta: { stop_reason: "end_turn" },
    usage: { output_tokens: output },
  }) + frame("message_stop", {});

const USAGE = { input: 1200, output: 340 };
const ANSWER =
  messageStart(USAGE.input) + textDelta("hello") + messageEnd(USAGE.output);

const streamed = (res: ServerResponse, body = ANSWER) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(body);
};
/** Sends message_start and the text, then holds the answer open. */
const startAndHold = (res: ServerResponse, input: number, text = "") => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(messageStart(input) + (text === "" ? "" : textDelta(text)));
};

async function startUpstream(tls?: {
  cert: string;
  key: string;
}): Promise<Upstream> {
  const got: Got[] = [];
  const bodies = new EventEmitter();
  const up: Upstream = {
    url: "",
    got,
    answer: (_g, res) => streamed(res),
    arrived: (n) =>
      new Promise((resolve) => {
        const check = () => {
          const done = got.filter((g) => g.complete);
          if (done.length < n) return;
          bodies.off("body", check);
          resolve(done[n - 1] as Got);
        };
        bodies.on("body", check);
        check();
      }),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  const onRequest = (req: IncomingMessage, res: ServerResponse) => {
    const g: Got = {
      url: req.url ?? "",
      headers: req.headers,
      body: "",
      complete: false,
      closed: false,
      res,
    };
    got.push(g);
    res.on("close", () => {
      if (!res.writableFinished) g.closed = true;
    });
    req.on("data", (c: Buffer) => {
      g.body += c.toString("latin1");
    });
    req.on("end", () => {
      g.complete = true;
      bodies.emit("body");
      up.answer(g, res);
    });
  };
  const server = tls
    ? createHttpsServer(
        { cert: readFileSync(tls.cert), key: readFileSync(tls.key) },
        onRequest,
      )
    : createServer(onRequest);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  up.url = `${tls ? "https://localhost" : "http://127.0.0.1"}:${(server.address() as AddressInfo).port}`;
  return up;
}

// ---- the sender

type Reply = { status: number; headers: IncomingHttpHeaders; body: string };

type Send = {
  path?: string;
  method?: string;
  headers?: OutgoingHttpHeaders;
  body?: string | Buffer;
};

/** A raw request, so the path goes as written. Not ended: the caller writes the body. */
function open(port: number, o: Send = {}) {
  const req: ClientRequest = request({
    host: "127.0.0.1",
    port,
    method: o.method ?? "POST",
    path: o.path ?? "/v1/messages",
    headers: o.headers,
    agent: false,
  });
  req.on("error", () => {});
  const response = new Promise<IncomingMessage>((resolve, reject) => {
    req.once("response", resolve);
    req.once("error", reject);
  });
  // A test that destroys its own request may never await the answer.
  response.catch(() => {});
  return { req, response };
}

const text = (res: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let s = "";
    res.setEncoding("utf8");
    res.on("data", (c: string) => {
      s += c;
    });
    res.on("end", () => resolve(s));
    res.on("error", reject);
  });

async function send(port: number, o: Send = {}): Promise<Reply> {
  const { req, response } = open(port, o);
  req.end(o.body);
  const res = await response;
  return {
    status: res.statusCode ?? 0,
    headers: res.headers,
    body: await text(res),
  };
}

/** Resolves once the response holds `marker`. */
const readUntil = (res: IncomingMessage, marker: string) =>
  new Promise<void>((resolve) => {
    let s = "";
    res.on("data", (c: Buffer) => {
      s += c.toString();
      if (s.includes(marker)) resolve();
    });
  });

const errorType = (r: Reply) =>
  (JSON.parse(r.body) as { type: string; error: { type: string } }).error.type;

const BODY = JSON.stringify({ model: MODEL, stream: true, messages: [] });

const headersFor = (turn: MeterTurn): OutgoingHttpHeaders => ({
  "x-api-key": TEST_METER_KEY,
  [TURN_HEADER]: turn.token,
  "content-type": "application/json",
  "anthropic-version": "2023-06-01",
});

const without = (h: OutgoingHttpHeaders, name: string) => {
  const { [name]: _, ...rest } = h;
  return rest;
};

// ---- the database

type Row = {
  runId: string;
  model: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cost: number;
  estimated: boolean;
};

async function rows(kit: Kit, userId: string): Promise<Row[]> {
  const r = await asOwner(
    kit.deps.db,
    ownerSql<Record<string, string | boolean | null>>`
      select run_id::text as "runId", model, input_tokens::text as input,
        output_tokens::text as output, cache_read_tokens::text as "cacheRead",
        cache_write_5m_tokens::text as "cacheWrite5m",
        cache_write_1h_tokens::text as "cacheWrite1h",
        cost_micros::text as cost, estimated
      from app.assistant_usage where user_id = ${userId} order by at, input_tokens`,
  );
  return r.rows.map((x) => ({
    runId: String(x.runId),
    model: x.model === null ? null : String(x.model),
    input: Number(x.input),
    output: Number(x.output),
    cacheRead: Number(x.cacheRead),
    cacheWrite5m: Number(x.cacheWrite5m),
    cacheWrite1h: Number(x.cacheWrite1h),
    cost: Number(x.cost),
    estimated: x.estimated === true,
  }));
}

const rowsAfter = (kit: Kit, userId: string, n: number) =>
  vi.waitFor(
    async () => {
      const r = await rows(kit, userId);
      expect(r).toHaveLength(n);
      return r;
    },
    { timeout: 5_000, interval: 20 },
  );

const servedOf = (
  model: string | null,
  input: number,
  output: number,
): Served => ({
  model,
  tokens: { input, output, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
  fast: false,
  usInference: false,
  webSearches: 0,
});

const rowOf = (
  turn: MeterTurn,
  model: string | null,
  input: number,
  output: number,
  estimated: boolean,
): Row => ({
  runId: turn.runId,
  model,
  input,
  output,
  cacheRead: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  cost: costOf(servedOf(model, input, output), priceFor(model, [])),
  estimated,
});

const limitFor = (kit: Kit, userId: string, micros: number) =>
  withUser(kit.deps.db, kit.users.admin.id, (trx) =>
    setLimit(trx, kit.users.admin.actor, userId, micros),
  );

const scheduleLimits = (kit: Kit, over: Partial<ScheduleSettings>) =>
  withUser(kit.deps.db, kit.users.admin.id, async (trx) =>
    setScheduleSettings(
      trx,
      kit.users.admin.actor,
      {
        stopped: false,
        monthLimit: 1_000_000_000,
        runLimit: 1_000_000_000,
        keepDays: 30,
        ...over,
      },
      await scheduleSettings(trx),
    ),
  );

// ---- one meter per test

async function begin(
  kit: Kit,
  o: {
    upstream?: string;
    /** After the test upstream's own address. */
    basePath?: string;
    /** The test upstream serves TLS with it. */
    upstreamTls?: { cert: string; key: string };
    ca?: string[];
    db?: Db;
    tls?: { cert: string; key: string };
    host?: string;
    modelKey?: string;
  } = {},
) {
  const up = await startUpstream(o.upstreamTls);
  const lines: string[] = [];
  const meter = createMeter(
    { db: o.db ?? kit.deps.db, now: kit.clock.now, log: (l) => lines.push(l) },
    {
      upstream: o.upstream ?? up.url + (o.basePath ?? ""),
      ca: o.ca,
      modelKey: o.modelKey ?? MODEL_KEY,
      meterKey: TEST_METER_KEY,
      betas: ["a"],
    },
  );
  onTestFinished(async () => {
    await meter.close();
    await up.close();
  });
  const port = await meter.listen(0, o.host ?? "127.0.0.1", o.tls);
  const user = await newMember(kit, "member");
  let told = 0;
  const turn = meter.open(user.id, () => {
    told += 1;
  });
  return {
    up,
    meter,
    port,
    user,
    turn,
    lines,
    told: () => told,
    send: (s: Send = {}) =>
      send(port, { headers: headersFor(turn), body: BODY, ...s }),
    open: (s: Send = {}) => open(port, { headers: headersFor(turn), ...s }),
  };
}

/** Sends a request and drops it once the answer holds `marker`. */
async function abandon(
  t: Awaited<ReturnType<typeof begin>>,
  marker: string,
  turn = t.turn,
  before?: () => void,
) {
  const { req, response } = t.open({ headers: headersFor(turn) });
  req.end(BODY);
  await readUntil(await response, marker);
  before?.();
  req.destroy();
}

forEachServerEngine("meter", (get) => {
  it("a request with no access key, a wrong one, no token, an unknown token, a token sent twice or a closed turn's token is refused, and nothing reaches the model", async () => {
    const t = await begin(get());
    const ended = t.meter.open(t.user.id, () => {});
    ended.close();
    const base = headersFor(t.turn);
    const cases: OutgoingHttpHeaders[] = [
      without(base, "x-api-key"),
      { ...base, "x-api-key": "test-meter-key-wrong".padEnd(32, "0") },
      without(base, TURN_HEADER),
      { ...base, [TURN_HEADER]: randomBytes(32).toString("base64url") },
      { ...base, [TURN_HEADER]: [t.turn.token, t.turn.token] },
      { ...base, [TURN_HEADER]: ended.token },
    ];
    for (const headers of cases) {
      const r = await send(t.port, { headers, body: BODY });
      expect(r.status).toBe(403);
      expect(errorType(r)).toBe("permission_error");
      expect(r.headers["x-should-retry"]).toBe("false");
      expect(r.headers.connection).toBe("close");
    }
    expect(t.up.got).toHaveLength(0);
  });

  it("any path or method but the two is refused", async () => {
    const t = await begin(get());
    const asked: [string, string][] = [
      ["GET", "/v1/models"],
      ["POST", "/v1/messages/batches"],
      ["POST", "/v1/files"],
      ["POST", "/v1/organizations/api_keys"],
      ["GET", "/v1/messages"],
      ...[
        "http://other.example/v1/messages",
        "//other.example/v1/messages",
        "/v1/messages/../files",
        "/v1/messages/",
        "/V1/messages",
        "/v1/messages%2Fbatches",
      ].map((p): [string, string] => ["POST", p]),
    ];
    for (const [method, path] of asked) {
      const r = await t.send({
        method,
        path,
        body: method === "GET" ? undefined : BODY,
      });
      expect([method, path, r.status]).toEqual([method, path, 404]);
      expect(errorType(r)).toBe("not_found_error");
    }
    const { req } = t.open({ method: "CONNECT", path: "other.example:443" });
    req.end();
    const [res, socket] = await new Promise<[IncomingMessage, Socket]>(
      (resolve) => req.once("connect", (r, s) => resolve([r, s])),
    );
    socket.destroy();
    expect(res.statusCode).toBe(404);
    expect(t.up.got).toHaveLength(0);
  });

  it("a CONNECT whose sender resets at once does not end the process", async () => {
    const t = await begin(get());
    const thrown: unknown[] = [];
    const onThrown = (e: unknown) => thrown.push(e);
    process.prependListener("uncaughtException", onThrown);
    onTestFinished(() => void process.off("uncaughtException", onThrown));
    for (let i = 0; i < 20; i++) {
      const s = connect(t.port, "127.0.0.1");
      s.on("error", () => {});
      await new Promise<void>((r) => s.once("connect", () => r()));
      s.write("CONNECT x:1 HTTP/1.1\r\nhost: x\r\n\r\n", () =>
        s.resetAndDestroy(),
      );
      await new Promise((r) => s.once("close", r));
    }
    expect((await t.send()).status).toBe(200);
    expect(thrown).toEqual([]);
  });

  it("the model gets the organization's key and only the listed headers", async () => {
    const t = await begin(get());
    const headers = {
      ...headersFor(t.turn),
      authorization: "Bearer sandbox",
      cookie: "a=b",
      "x-anything": "1",
      "anthropic-user-profile-id": "p1",
      "anthropic-workspace-id": "w1",
      "x-forwarded-host": "other.example",
      host: "other.example",
      "accept-encoding": "gzip",
      "anthropic-beta": "a,b",
      "x-claude-code-session-id": "session-1",
      "content-length": String(Buffer.byteLength(BODY)),
    };
    expect((await t.send({ headers })).status).toBe(200);
    expect((await t.send({ headers })).status).toBe(200);
    const seen = t.up.got[0]?.headers ?? {};
    expect(seen["x-api-key"]).toBe(MODEL_KEY);
    expect(seen["accept-encoding"]).toBe("identity");
    expect(seen.host).toBe(new URL(t.up.url).host);
    expect(seen["anthropic-version"]).toBe("2023-06-01");
    expect(seen["x-claude-code-session-id"]).toBe("session-1");
    expect(seen["anthropic-beta"]).toBe("a");
    expect(seen["content-length"]).toBe(String(Buffer.byteLength(BODY)));
    expect(seen["transfer-encoding"]).toBeUndefined();
    for (const name of [
      TURN_HEADER,
      "authorization",
      "cookie",
      "x-anything",
      "anthropic-user-profile-id",
      "anthropic-workspace-id",
      "x-forwarded-host",
    ]) {
      expect(seen[name], name).toBeUndefined();
    }
    expect(t.lines.filter((l) => l.includes("anthropic-beta"))).toEqual([
      "assistant: anthropic-beta values not forwarded: 1",
    ]);
  });

  it("the sandbox gets only the listed response headers", async () => {
    const t = await begin(get());
    t.up.answer = (_g, res) => {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "anthropic-organization-id": "org-1",
        "anthropic-ratelimit-requests-remaining": "10",
        "request-id": "req_1",
        "retry-after": "3",
        "x-should-retry": "true",
      });
      res.end(ANSWER);
    };
    const r = await t.send();
    expect(r.headers["content-type"]).toBe("text/event-stream");
    expect(r.headers["request-id"]).toBe("req_1");
    expect(r.headers["retry-after"]).toBe("3");
    expect(r.headers["x-should-retry"]).toBe("true");
    expect(r.headers["anthropic-organization-id"]).toBeUndefined();
    expect(r.headers["anthropic-ratelimit-requests-remaining"]).toBeUndefined();
  });

  it("the query string reaches the model", async () => {
    const t = await begin(get());
    expect((await t.send({ path: "/v1/messages?beta=true" })).status).toBe(200);
    expect(t.up.got[0]?.url).toBe("/v1/messages?beta=true");
  });

  it("a base URL with a path puts it before the two paths", async () => {
    for (const basePath of ["/anthropic", "/anthropic/"]) {
      const t = await begin(get(), { basePath });
      for (const path of [
        "/v1/messages?beta=true",
        "/v1/messages/count_tokens",
      ]) {
        expect((await t.send({ path })).status).toBe(200);
      }
      // The path is the operator's to set, never the sandbox's to ask for.
      const asked = await t.send({ path: "/anthropic/v1/messages" });
      expect(asked.status).toBe(404);
      expect(t.up.got.map((g) => g.url)).toEqual([
        "/anthropic/v1/messages?beta=true",
        "/anthropic/v1/messages/count_tokens",
      ]);
    }
  });

  it("a private authority is trusted for the model alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meter-ca-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const upstreamTls = certificate(dir, "model");
    const ca = [...rootCertificates, readFileSync(upstreamTls.cert, "utf8")];
    const before = { ...globalAgent.options };

    const trusting = await begin(get(), { upstreamTls, ca });
    expect((await trusting.send()).status).toBe(200);
    expect(trusting.up.got).toHaveLength(1);
    expect(globalAgent.options).toEqual(before);
    // The same process and the same upstream, asked by another client.
    await expect(fetch(trusting.up.url)).rejects.toThrow();
    const plain = await new Promise<string>((resolve) => {
      const req = httpsRequest(trusting.up.url, () => resolve("answered"));
      req.on("error", (e: NodeJS.ErrnoException) => resolve(String(e.code)));
      req.end();
    });
    expect(plain).toBe("DEPTH_ZERO_SELF_SIGNED_CERT");
    expect(trusting.up.got).toHaveLength(1);

    const without = await begin(get(), { upstreamTls });
    expect((await without.send()).status).toBe(502);
    expect(without.up.got).toHaveLength(0);
    expect(without.lines).toEqual([
      "assistant: model not reached: DEPTH_ZERO_SELF_SIGNED_CERT",
    ]);
  });

  it("a stream passes through as it arrives", async () => {
    const t = await begin(get());
    let wroteAt = 0;
    t.up.answer = async (_g, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(messageStart(USAGE.input));
      wroteAt = performance.now();
      await delay(500);
      res.end(textDelta("hello") + messageEnd(USAGE.output));
    };
    const { req, response } = t.open();
    req.end(BODY);
    const res = await response;
    await new Promise((resolve) => res.once("data", resolve));
    expect(performance.now() - wroteAt).toBeLessThan(200);
    res.resume();
  });

  it("a finished answer's tokens are recorded for the person and the run, at the price of the model the answer names", async () => {
    const kit = get();
    const t = await begin(kit);
    expect(t.turn.seen()).toBe(0);
    const refused = await t.send({
      headers: { ...headersFor(t.turn), "x-api-key": "wrong" },
    });
    expect(refused.status).toBe(403);
    expect(t.turn.seen()).toBe(0);
    const r = await t.send();
    expect(r.status).toBe(200);
    expect(r.body).toBe(ANSWER);
    expect(t.turn.seen()).toBe(1);
    expect(await rowsAfter(kit, t.user.id, 1)).toEqual([
      rowOf(t.turn, MODEL, USAGE.input, USAGE.output, false),
    ]);
  });

  it("a non-streamed answer is recorded too", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = (_g, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          type: "message",
          model: "claude-haiku-4-5",
          content: [],
          usage: { input_tokens: 50, output_tokens: 7 },
        }),
      );
    };
    expect((await t.send()).status).toBe(200);
    expect(await rowsAfter(kit, t.user.id, 1)).toEqual([
      rowOf(t.turn, "claude-haiku-4-5", 50, 7, false),
    ]);
  });

  it("a person at their limit is refused with the status claude does not retry, and the turn is told once", async () => {
    const kit = get();
    const t = await begin(kit);
    await limitFor(kit, t.user.id, 0);
    for (let i = 0; i < 2; i++) {
      const r = await t.send();
      expect(r.status).toBe(429);
      expect(errorType(r)).toBe("billing_error");
      expect(r.headers["x-should-retry"]).toBe("false");
    }
    expect(t.told()).toBe(1);
    expect(t.up.got).toHaveLength(0);
  });

  it("a background turn's rows are marked and carry the run's id, and a chat's are not", async () => {
    const kit = get();
    const t = await begin(kit);
    await scheduleLimits(kit, {});
    const runId = randomUUID();
    const run = t.meter.open(t.user.id, () => {}, { runId });
    expect(run.runId).toBe(runId);
    expect((await t.send()).status).toBe(200);
    expect((await t.send({ headers: headersFor(run) })).status).toBe(200);
    await rowsAfter(kit, t.user.id, 2);
    const stored = await asOwner(
      kit.deps.db,
      ownerSql<{ run_id: string; background: boolean }>`
        select run_id, background from app.assistant_usage
        where user_id = ${t.user.id}`,
    );
    expect(
      Object.fromEntries(stored.rows.map((r) => [r.run_id, r.background])),
    ).toEqual({ [t.turn.runId]: false, [runId]: true });
  });

  it("a background turn is refused at the first limit it reaches, which it is told, and a chat is not", async () => {
    const kit = get();
    const t = await begin(kit);
    const told: string[] = [];
    const refused = async () => {
      const run = t.meter.open(t.user.id, (which) => told.push(which), {
        runId: randomUUID(),
      });
      const r = await t.send({ headers: headersFor(run) });
      expect(r.status).toBe(429);
      expect(errorType(r)).toBe("billing_error");
      expect(r.headers["x-should-retry"]).toBe("false");
    };
    await scheduleLimits(kit, { runLimit: 0 });
    await refused();
    await scheduleLimits(kit, { monthLimit: null });
    await refused();
    await scheduleLimits(kit, { stopped: true });
    await refused();
    expect((await t.send()).status).toBe(200);
    await limitFor(kit, t.user.id, 0);
    await scheduleLimits(kit, {});
    await refused();
    expect(told).toEqual(["run", "background", "stopped", "month"]);
    expect(t.up.got).toHaveLength(1);
  });

  it("a limit set during a turn refuses the turn's next request", async () => {
    const kit = get();
    const t = await begin(kit);
    expect((await t.send()).status).toBe(200);
    const [row] = await rowsAfter(kit, t.user.id, 1);
    await limitFor(kit, t.user.id, row?.cost ?? 0);
    const r = await t.send();
    expect(r.status).toBe(429);
    expect(errorType(r)).toBe("billing_error");
    expect(t.up.got).toHaveLength(1);
  });

  it("the answer that crosses the limit is finished, and the next request is refused", async () => {
    const kit = get();
    const t = await begin(kit);
    await limitFor(kit, t.user.id, 1);
    const first = await t.send();
    expect(first.status).toBe(200);
    expect(first.body).toBe(ANSWER);
    await rowsAfter(kit, t.user.id, 1);
    const next = await t.send();
    expect(next.status).toBe(429);
    expect(errorType(next)).toBe("billing_error");
    expect(t.up.got).toHaveLength(1);
  });

  it("a request that arrives while the last answer's row is being written waits for it", async () => {
    const kit = get();
    const t = await begin(kit);
    await limitFor(kit, t.user.id, 1);
    t.up.answer = (g, res) => {
      if (g !== t.up.got[0]) streamed(res);
    };
    const first = t.send();
    await t.up.arrived(1);
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let locked = () => {};
    const isLocked = new Promise<void>((r) => {
      locked = r;
    });
    const lock = withUser(kit.deps.db, t.user.id, async (trx) => {
      await recordUsage(
        trx,
        {
          userId: t.user.id,
          runId: randomUUID(),
          served: servedOf(MODEL, 0, 0),
          estimated: false,
        },
        kit.clock.now(),
      );
      locked();
      await gate;
    });
    await isLocked;
    let answered = false;
    let second: Promise<Reply>;
    try {
      streamed((t.up.got[0] as Got).res);
      expect((await first).status).toBe(200);
      second = t.send().finally(() => {
        answered = true;
      });
      await delay(300);
      expect(answered).toBe(false);
    } finally {
      // Held past a failure, the lock would stall the meter's close.
      release();
      await lock;
    }
    const r = await second;
    expect(r.status).toBe(429);
    expect(errorType(r)).toBe("billing_error");
    expect(t.up.got).toHaveLength(1);
  });

  it("a turn closed while a request waits for the person's row is not forwarded", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = (g, res) => {
      if (g !== t.up.got[0]) streamed(res);
    };
    const first = t.send();
    await t.up.arrived(1);
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let locked = () => {};
    const isLocked = new Promise<void>((r) => {
      locked = r;
    });
    const lock = withUser(kit.deps.db, t.user.id, async (trx) => {
      await recordUsage(
        trx,
        {
          userId: t.user.id,
          runId: randomUUID(),
          served: servedOf(MODEL, 0, 0),
          estimated: false,
        },
        kit.clock.now(),
      );
      locked();
      await gate;
    });
    await isLocked;
    let second: Promise<Reply>;
    try {
      streamed((t.up.got[0] as Got).res);
      expect((await first).status).toBe(200);
      second = t.send();
      await delay(300);
      t.turn.close();
    } finally {
      release();
      await lock;
    }
    const r = await second;
    expect(r.status).toBe(403);
    expect(errorType(r)).toBe("permission_error");
    expect(t.up.got).toHaveLength(1);
  });

  it("ten requests sent in the same tick: the model sees two", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = () => {};
    // On PGlite this holds its one connection, so every request that passes check 5 waits in check 6 together.
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let began = () => {};
    const started = new Promise<void>((r) => {
      began = r;
    });
    const hold = withUser(kit.deps.db, t.user.id, async () => {
      began();
      await gate;
    });
    await started;
    const done: Reply[] = [];
    try {
      for (let i = 0; i < 10; i++) {
        t.send().then(
          (r) => done.push(r),
          () => {},
        );
      }
      await vi.waitFor(() => expect(done).toHaveLength(8), { timeout: 3_000 });
    } finally {
      release();
      await hold;
    }
    await t.up.arrived(2);
    for (const r of done) {
      expect(r.status).toBe(429);
      expect(errorType(r)).toBe("rate_limit_error");
    }
    expect(t.up.got).toHaveLength(2);
  });

  it("a third request at once is told to wait, and that is not the limit", async () => {
    const t = await begin(get());
    t.up.answer = (g, res) => {
      if (t.up.got.indexOf(g) >= 2) streamed(res);
    };
    const held = [t.send(), t.send()];
    for (const p of held) p.catch(() => {});
    await t.up.arrived(2);
    const third = await t.send();
    expect(third.status).toBe(429);
    expect(errorType(third)).toBe("rate_limit_error");
    expect(third.headers["retry-after"]).toBe("1");
    expect(third.headers["x-should-retry"]).toBeUndefined();
    expect(t.told()).toBe(0);
    // The two may reach the model in either order: whichever came first ends.
    streamed((t.up.got[0] as Got).res);
    expect((await Promise.race(held)).status).toBe(200);
    expect((await t.send()).status).toBe(200);
  });

  it("a stream the sender abandons is closed at the model and charged an estimate", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = (_g, res) => startAndHold(res, 1000, "x".repeat(300));
    await abandon(t, "content_block_delta");
    await vi.waitFor(() => expect(t.up.got[0]?.closed).toBe(true), {
      timeout: 1_000,
      interval: 10,
    });
    expect(await rowsAfter(kit, t.user.id, 1)).toEqual([
      rowOf(t.turn, MODEL, 1000, 100, true),
    ]);
  });

  it("a cut stream is charged for the time it ran, however little it carried", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = (_g, res) => startAndHold(res, 10);
    await abandon(t, "message_start", t.turn, () => kit.clock.advance(10_000));
    expect(await rowsAfter(kit, t.user.id, 1)).toEqual([
      rowOf(t.turn, MODEL, 10, 3000, true),
    ]);
  });

  it("closing a turn cuts its requests in flight, settles them, and refuses the token after", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = () => {};
    const sent = [t.send(), t.send()];
    await t.up.arrived(2);
    t.turn.close();
    expect((await Promise.allSettled(sent)).map((s) => s.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    await vi.waitFor(() =>
      expect(t.up.got.map((g) => g.closed)).toEqual([true, true]),
    );
    const settled = await rowsAfter(kit, t.user.id, 2);
    expect(settled.every((r) => r.estimated && r.runId === t.turn.runId)).toBe(
      true,
    );
    const r = await t.send();
    expect(r.status).toBe(403);
    expect(t.up.got).toHaveLength(2);
    expect(t.told()).toBe(0);
  });

  it("a request abandoned before the model answered is charged by its size and its time, at the price for any other model", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = () => {};
    const { req } = t.open();
    req.end(Buffer.alloc(3000, "x"));
    await t.up.arrived(1);
    kit.clock.advance(2_000);
    req.destroy();
    expect(await rowsAfter(kit, t.user.id, 1)).toEqual([
      rowOf(t.turn, null, 1000, 600, true),
    ]);
  });

  it("a request its sender drops, or the meter cuts, is not logged as a model out of reach", async () => {
    const t = await begin(get());
    t.up.answer = () => {};
    const dropped = t.open();
    dropped.req.end(BODY);
    await t.up.arrived(1);
    dropped.req.destroy();
    const large = t.open();
    large.req.write(BODY);
    await vi.waitFor(() => expect(t.up.got).toHaveLength(2));
    large.req.end(Buffer.alloc(MAX_BODY_BYTES));
    expect((await large.response).statusCode).toBe(413);
    const cut = t.send();
    cut.catch(() => {});
    await vi.waitFor(() => expect(t.up.got[2]?.complete).toBe(true));
    t.turn.close();
    await expect(cut).rejects.toThrow();
    await vi.waitFor(() =>
      expect(t.up.got.map((g) => g.closed)).toEqual([true, true, true]),
    );
    expect(t.lines.filter((l) => l.includes("not reached"))).toEqual([]);
  });

  it("an answer the model's side breaks off is logged once, by how it ended", async () => {
    for (const [end, line] of [
      [
        (res: ServerResponse) => res.socket?.resetAndDestroy(),
        "assistant: model not reached: ECONNRESET",
      ],
      [
        (res: ServerResponse) => res.socket?.end(),
        "assistant: model closed before its answer ended",
      ],
    ] as const) {
      const kit = get();
      const t = await begin(kit);
      t.up.answer = (_g, res) => startAndHold(res, 10);
      const { req, response } = t.open();
      req.end(BODY);
      const res = await response;
      const broken = text(res);
      broken.catch(() => {});
      await readUntil(res, "message_start");
      end((t.up.got[0] as Got).res);
      await expect(broken).rejects.toThrow();
      await rowsAfter(kit, t.user.id, 1);
      expect(t.lines).toEqual([line]);
    }
  });

  it("an answer that is over, or that the sender or a closed turn cuts, is not logged as the model's close", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = (_g, res) => startAndHold(res, 10);
    await abandon(t, "message_start");
    await rowsAfter(kit, t.user.id, 1);
    const cut = t.open();
    cut.req.end(BODY);
    await readUntil(await cut.response, "message_start");
    t.turn.close();
    await rowsAfter(kit, t.user.id, 2);
    // Every event has arrived, and only the end of the body is missing.
    const next = t.meter.open(t.user.id, () => {});
    t.up.answer = (_g, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(ANSWER);
    };
    const over = t.open({ headers: headersFor(next) });
    over.req.end(BODY);
    const res = await over.response;
    const closed = new Promise((resolve) => res.once("close", resolve));
    res.on("error", () => {});
    await readUntil(res, "message_stop");
    (t.up.got[2] as Got).res.socket?.end();
    await closed;
    await vi.waitFor(() =>
      expect(t.up.got.map((g) => g.closed)).toEqual([true, true, true]),
    );
    expect(t.lines).toEqual([]);
  });

  it("an answer with no readable usage is charged by its size", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = (_g, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("x".repeat(6000));
    };
    expect((await t.send({ body: Buffer.alloc(3000, "x") })).status).toBe(200);
    expect(await rowsAfter(kit, t.user.id, 1)).toEqual([
      rowOf(t.turn, null, 1000, 2000, true),
    ]);
    expect(t.lines).toContain("assistant: an answer carried no usage");
  });

  it("three estimated answers close the turn", async () => {
    const kit = get();
    const t = await begin(kit);
    const LINE = "assistant: turn closed after 3 estimated answers";
    t.up.answer = (_g, res) => startAndHold(res, 10);
    for (let i = 1; i <= 3; i++) {
      await abandon(t, "message_start");
      await rowsAfter(kit, t.user.id, i);
    }
    expect(t.lines).toContain(LINE);
    expect((await t.send()).status).toBe(403);

    const second = t.meter.open(t.user.id, () => {});
    await abandon(t, "message_start", second);
    await rowsAfter(kit, t.user.id, 4);
    const held = [
      send(t.port, { headers: headersFor(second), body: BODY }),
      send(t.port, { headers: headersFor(second), body: BODY }),
    ];
    for (const p of held) p.catch(() => {});
    await t.up.arrived(6);
    second.close();
    const all = await rowsAfter(kit, t.user.id, 6);
    expect(
      all.filter((r) => r.runId === second.runId && r.estimated),
    ).toHaveLength(3);
    expect(t.lines.filter((l) => l === LINE)).toHaveLength(1);
  });

  it("an error from the model passes through unchanged and costs nothing", async () => {
    const kit = get();
    const t = await begin(kit);
    const CANARY = "model-error-canary-91b0";
    const body = JSON.stringify({
      type: "error",
      error: { type: "api_error", message: CANARY },
    });
    t.up.answer = (_g, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(body);
    };
    const r = await t.send();
    expect(r.status).toBe(500);
    expect(r.body).toBe(body);
    // The next request waits for any row still being written.
    expect((await t.send()).status).toBe(500);
    expect(await rows(kit, t.user.id)).toEqual([]);
    // The whole lines, so nothing of the answer is in them.
    const line = "assistant: model answered 500";
    expect(t.lines).toEqual([line, line]);
  });

  it("an answer that refuses the key or the account is told to the turn, and no other error is", async () => {
    const kit = get();
    const t = await begin(kit);
    const why: string[] = [];
    const turn = t.meter.open(
      t.user.id,
      () => {},
      undefined,
      (w) => why.push(w),
    );
    const says = (message: string, details?: object) =>
      JSON.stringify({ type: "error", error: { message, details } });
    const SPENT = { error_code: "enforced_spend_limit_reached" };
    const LOW = "Your credit balance is too low to access the Anthropic API.";
    for (const [status, body, expected] of [
      [401, says("invalid x-api-key"), "KEY"],
      [403, "not json", "KEY"],
      [402, "", "ACCOUNT"],
      [400, says(LOW), "ACCOUNT"],
      [
        400,
        says("You have reached your specified API usage limits."),
        "ACCOUNT",
      ],
      [
        400,
        says("You have reached your specified workspace API usage limits."),
        "ACCOUNT",
      ],
      [429, says("Monthly cap", SPENT), "ACCOUNT"],
      [429, says("Too many requests"), undefined],
      [429, says(LOW), undefined],
      [400, says("messages: must not be empty"), undefined],
      [400, "not json", undefined],
      [400, "null", undefined],
      [400, says(LOW + "x".repeat(70_000)), undefined],
      [500, says(LOW), undefined],
      [529, says("Overloaded"), undefined],
    ] as const) {
      t.up.answer = (_g, res) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(body);
      };
      why.length = 0;
      const r = await t.send({ headers: headersFor(turn) });
      expect([status, r.status, r.body === body, ...why]).toEqual([
        status,
        status,
        true,
        ...(expected === undefined ? [] : [expected]),
      ]);
    }
    expect(await rows(kit, t.user.id)).toEqual([]);
    // The status alone, and nothing of what was said.
    for (const line of t.lines)
      expect(line).toMatch(/^assistant: model answered \d{3}$/);
  });

  it("a model that cannot be reached is a 502 the sender may retry", async () => {
    const kit = get();
    const dead = createServer();
    await new Promise<void>((r) => dead.listen(0, "127.0.0.1", r));
    const { port } = dead.address() as AddressInfo;
    await new Promise((r) => dead.close(r));
    const t = await begin(kit, { upstream: `http://127.0.0.1:${port}` });
    const r = await t.send();
    expect(r.status).toBe(502);
    expect(errorType(r)).toBe("api_error");
    expect(r.headers["x-should-retry"]).toBeUndefined();
    expect((await t.send()).status).toBe(502);
    expect(await rows(kit, t.user.id)).toEqual([]);
  });

  it("count_tokens is forwarded and writes no row", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = (_g, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ input_tokens: 12 }));
    };
    const path = "/v1/messages/count_tokens";
    const r = await t.send({ path });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ input_tokens: 12 });
    expect(t.up.got[0]?.url).toBe(path);
    expect((await t.send({ path })).status).toBe(200);
    expect(await rows(kit, t.user.id)).toEqual([]);
  });

  it("a body over 32 MiB is refused", async () => {
    const kit = get();
    const t = await begin(kit);
    const byLength = t.open({
      headers: {
        ...headersFor(t.turn),
        "content-length": String(MAX_BODY_BYTES + 1),
      },
    });
    byLength.req.flushHeaders();
    const declared = await byLength.response;
    expect(declared.statusCode).toBe(413);
    expect(JSON.parse(await text(declared)).error.type).toBe(
      "request_too_large",
    );
    byLength.req.destroy();
    expect(t.up.got).toHaveLength(0);

    const chunked = t.open();
    const piece = Buffer.alloc(MIB, "x");
    for (let i = 0; i < 33; i++) {
      if (!chunked.req.write(piece)) {
        await new Promise((r) => chunked.req.once("drain", r));
      }
    }
    chunked.req.end();
    const cut = await chunked.response;
    expect(cut.statusCode).toBe(413);
    expect(JSON.parse(await text(cut)).error.type).toBe("request_too_large");
    // Served after, so its row is written after any the cut would have.
    expect((await t.send()).status).toBe(200);
    expect(await rowsAfter(kit, t.user.id, 1)).toEqual([
      rowOf(t.turn, MODEL, USAGE.input, USAGE.output, false),
    ]);
  });

  it("a refused request with an endless body is closed", async () => {
    const t = await begin(get());
    const socket = connect(t.port, "127.0.0.1");
    let reply = "";
    let closed = false;
    socket.on("data", (d: Buffer) => {
      reply += d.toString("latin1");
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      closed = true;
    });
    await new Promise((r) => socket.once("connect", r));
    socket.write(
      "POST /v1/messages HTTP/1.1\r\nhost: meter\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\n\r\n",
    );
    const chunk = Buffer.concat([
      Buffer.from(`${MIB.toString(16)}\r\n`),
      Buffer.alloc(MIB, "x"),
      Buffer.from("\r\n"),
    ]);
    let written = 0;
    while (!closed && !socket.destroyed && written < 40 * MIB) {
      written += chunk.length;
      await new Promise((resolve) => socket.write(chunk, resolve));
      // Paced below the meter's read rate, so the count is what the meter read and not what TCP's buffers took (up to 10 MiB on Linux).
      await delay(2);
    }
    expect(reply.startsWith("HTTP/1.1 403")).toBe(true);
    expect(written).toBeLessThan(40 * MIB);
    socket.destroy();
  });

  it("a request Node cannot send is answered 502, frees its slot and records nothing", async () => {
    const kit = get();
    const key = "sk-model-key-canary-nl\n";
    const t = await begin(kit, { modelKey: key });
    for (let i = 0; i < 2; i++) {
      const r = await t.send();
      expect(r.status).toBe(502);
      expect(errorType(r)).toBe("api_error");
      expect(r.headers["x-should-retry"]).toBeUndefined();
    }
    const third = await t.send();
    expect([third.status, errorType(third)]).not.toEqual([
      429,
      "rate_limit_error",
    ]);
    expect(t.lines).toContain("assistant: model request not sent: TypeError");
    expect(t.lines.join("\n")).not.toContain("canary");
    expect(t.up.got).toHaveLength(0);
    expect(await rows(kit, t.user.id)).toEqual([]);
  });

  it("nothing of a request, an answer, a token or a key is in the log", async () => {
    const kit = get();
    const t = await begin(kit);
    const C = {
      body: "body-canary-3a91",
      header: "header-canary-77c4",
      beta: "beta-canary-0e12",
      answer: "answer-canary-c5d8",
      error: "error-canary-48fe",
    };
    // The abandoned answer costs far less than this, and the served one more.
    await limitFor(kit, t.user.id, 100_000);
    const headers = {
      ...headersFor(t.turn),
      "x-anything": C.header,
      "user-agent": C.header,
      "anthropic-beta": `a,${C.beta}`,
    };
    const body = JSON.stringify({ model: MODEL, note: C.body });
    // An answer that is not HTTP, then an error with no code: neither costs anything.
    t.up.answer = (_g, res) => res.socket?.end(C.answer);
    expect((await t.send({ headers, body })).status).toBe(502);
    const connect = vi
      .spyOn(httpAgent, "createConnection")
      .mockImplementationOnce(() =>
        new Socket().destroy(new TypeError(C.error)),
      );
    onTestFinished(() => connect.mockRestore());
    expect((await t.send({ headers, body })).status).toBe(502);
    expect(t.lines.filter((l) => l.includes("not reached"))).toEqual([
      "assistant: model not reached: HPE_INVALID_CONSTANT",
      "assistant: model not reached: TypeError",
    ]);
    t.up.answer = (g, res) => {
      if (g === t.up.got[1]) startAndHold(res, 10, C.answer);
      else
        streamed(
          res,
          messageStart(100_000) + textDelta(C.answer) + messageEnd(10),
        );
    };
    const abandoned = t.open({ headers });
    abandoned.req.end(body);
    await readUntil(await abandoned.response, C.answer);
    abandoned.req.destroy();
    await rowsAfter(kit, t.user.id, 1);
    expect((await t.send({ headers, body })).status).toBe(200);
    await rowsAfter(kit, t.user.id, 2);
    expect((await t.send({ headers, body })).status).toBe(429);

    const audit = await asOwner(
      kit.deps.db,
      ownerSql<{ type: string; data: string }>`
        select type, data::text as data from app.audit_log
        where subject_id = ${t.user.id}`,
    );
    expect(audit.rows.map((r) => r.type)).toContain("budget.reached");
    expect(t.lines.some((l) => l.includes("budget.reached"))).toBe(true);
    const everything = [t.lines.join("\n"), ...audit.rows.map((r) => r.data)];
    for (const secret of [
      ...Object.values(C),
      t.turn.token,
      TEST_METER_KEY,
      MODEL_KEY,
    ]) {
      for (const s of everything) expect(s).not.toContain(secret);
    }
  });

  it("a usage row that cannot be written ends the turn's token", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = () => {};
    const first = t.send();
    await t.up.arrived(1);
    await withOwnerTx(kit.deps.db, (trx) =>
      ownerSql`alter table app.assistant_usage add constraint meter_test_refuses check (false) not valid`.execute(
        trx,
      ),
    );
    onTestFinished(async () => {
      await withOwnerTx(kit.deps.db, (trx) =>
        ownerSql`alter table app.assistant_usage drop constraint meter_test_refuses`.execute(
          trx,
        ),
      );
    });
    streamed((t.up.got[0] as Got).res);
    expect((await first).status).toBe(200);
    await vi.waitFor(() =>
      expect(
        t.lines.some((l) =>
          l.startsWith(
            `assistant: usage row not written for user ${t.user.id}, run ${t.turn.runId}: `,
          ),
        ),
      ).toBe(true),
    );
    expect((await t.send()).status).toBe(403);
    expect(t.up.got).toHaveLength(1);
  });

  describe("with a closed database", () => {
    let db: Db;
    beforeAll(async () => {
      const { config } = get().deps;
      db = await openDatabase(
        config.engine === "pglite"
          ? { ...config, pgliteDir: `memory://${randomUUID()}` }
          : config,
      );
      if (config.engine === "postgres") {
        await withSystem(db, (trx) => ownerSql`select 1`.execute(trx));
      }
      await db.close();
    });

    it("a budget that cannot be read forwards nothing", async () => {
      const t = await begin(get(), { db });
      const r = await t.send();
      expect(r.status).toBe(503);
      expect(errorType(r)).toBe("api_error");
      expect(
        t.lines.some((l) => l.startsWith("assistant: budget not read: ")),
      ).toBe(true);
      expect(t.up.got).toHaveLength(0);
    });
  });

  it("the meter serves TLS when given a certificate", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meter-tls-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const tls = certificate(dir, "meter");
    const t = await begin(get(), { tls });
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = httpsRequest({
        host: "127.0.0.1",
        servername: "localhost",
        port: t.port,
        method: "POST",
        path: "/v1/messages",
        headers: headersFor(t.turn),
        ca: readFileSync(tls.cert),
        agent: false,
      });
      req.on("response", resolve);
      req.on("error", reject);
      req.end(BODY);
    });
    expect(res.statusCode).toBe(200);
    expect(await text(res)).toBe(ANSWER);
  });

  it("the meter listens on the address it is given", async (ctx) => {
    const four = await begin(get());
    expect(await connects(four.port, "127.0.0.1")).toBe(true);
    expect(await connects(four.port, "::1")).toBe(false);
    // An IPv4 bind cannot tell 127.0.0.1 from 0.0.0.0 here (a LAN address hangs behind macOS's firewall), so the IPv6 case carries the check.
    if (!(await canBind("::1"))) ctx.skip();
    const six = await begin(get(), { host: "::1" });
    expect(await connects(six.port, "::1")).toBe(true);
    expect(await connects(six.port, "127.0.0.1")).toBe(false);
  });

  it("a second address on the same port is served too, and closing ends both", async (ctx) => {
    if (!(await canBind("::1"))) ctx.skip();
    const t = await begin(get());
    await t.meter.listen(t.port, "::1");
    expect(await connects(t.port, "127.0.0.1")).toBe(true);
    expect(await connects(t.port, "::1")).toBe(true);
    await t.meter.close();
    expect(await connects(t.port, "127.0.0.1")).toBe(false);
    expect(await connects(t.port, "::1")).toBe(false);
  });

  it("each error of a listener after it opened is logged by its code and ends nothing", async () => {
    const listen = vi.spyOn(Server.prototype, "listen");
    onTestFinished(() => listen.mockRestore());
    const t = await begin(get());
    const own = (listen.mock.contexts as Server[]).find(
      (s) => (s.address() as AddressInfo | null)?.port === t.port,
    );
    if (own === undefined) throw new Error("the meter's listener is not found");
    const error = Object.assign(new Error("canary"), { code: "EMFILE" });
    own.emit("error", error);
    own.emit("error", error);
    expect(t.lines).toEqual(
      Array(2).fill("assistant: meter listener failed: EMFILE"),
    );
    expect((await t.send()).status).toBe(200);
  });

  it("closing the meter ends every turn and frees the port", async () => {
    const kit = get();
    const t = await begin(kit);
    t.up.answer = () => {};
    const other = t.meter.open(t.user.id, () => {});
    const sent = [
      t.send(),
      send(t.port, { headers: headersFor(other), body: BODY }),
    ];
    await t.up.arrived(2);
    const outcomes = Promise.allSettled(sent);
    await t.meter.close();
    expect((await outcomes).map((s) => s.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    const settled = await rows(kit, t.user.id);
    expect(settled.map((r) => r.runId).sort()).toEqual(
      [t.turn.runId, other.runId].sort(),
    );
    const again = createServer();
    await new Promise<void>((resolve, reject) => {
      again.once("error", reject);
      again.listen(t.port, "127.0.0.1", resolve);
    });
    await new Promise((r) => again.close(r));
  });
});
