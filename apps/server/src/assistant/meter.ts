import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { readFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo } from "node:net";
import {
  type BackgroundLimit,
  backgroundStanding,
  recordUsage,
  type Served,
  standing,
  withUser,
} from "@aios/core";
import type { ServerDeps } from "../deps.js";
import { closeWithin } from "../http/close.js";
import { CHARS_PER_TOKEN, usageReader } from "./meter-usage.js";

export const TURN_HEADER = "x-aios-turn";
export const MAX_IN_FLIGHT = 2;
export const MAX_BODY_BYTES = 33_554_432;
/** Estimated rows a turn may have while it is open. */
export const MAX_ESTIMATED = 3;
/** The time floor of a cut answer's output. */
export const CUT_TOKENS_PER_SECOND = 300;
/**
 * The anthropic-beta values the pinned claude sends, captured from a run of the
 * whole server suite. An Agent SDK bump re-runs the capture: the beta test in
 * turn.test.ts and the kit's afterAll fail when claude sends a value not here.
 */
export const BETAS: readonly string[] = [
  "claude-code-20250219",
  "context-management-2025-06-27",
  "effort-2025-11-24",
  "interleaved-thinking-2025-05-14",
  "mid-conversation-tool-changes-2026-07-01",
  "per-turn-control-2026-07-01",
  "thinking-display-updates-2026-08-18",
  "thinking-token-count-2026-05-13",
];

/** Why the model's side answers nobody who uses this key: the key itself, or the account behind it. */
export type Refusal = "KEY" | "ACCOUNT";

/** An error answer longer than this is not read for its reason. */
const MAX_ERROR_BYTES = 65_536;

/** The reason in an error answer, or undefined for any other error. */
function refusalOf(status: number, body: string): Refusal | undefined {
  if (status === 401 || status === 403) return "KEY";
  if (status === 402) return "ACCOUNT";
  if (status !== 400 && status !== 429) return undefined;
  let error: { message?: unknown; details?: { error_code?: unknown } } | null;
  try {
    error = JSON.parse(body)?.error;
  } catch {
    return undefined;
  }
  const spent =
    status === 429
      ? error?.details?.error_code === "enforced_spend_limit_reached"
      : /credit balance is too low|specified (workspace )?API usage limits/i.test(
          String(error?.message),
        );
  return spent ? "ACCOUNT" : undefined;
}

export type MeterTurn = {
  /** The header's value: 32 random bytes in base64url. */
  token: string;
  /** The background run's, or made by `open` with randomUUID(). */
  runId: string;
  /** How many requests have named this turn. */
  seen(): number;
  /** Ends the token. Its requests in flight are cut and settled, and later ones refused. Safe to call twice. Does not call `onLimit`. */
  close(): void;
};

export type Meter = {
  /**
   * A new token for one turn of `userId`. `onLimit` is called once, before the first refusal for a limit is answered.
   * With `background` the turn is a scheduled run: its rows say so, and the limits for those hold it as well.
   * `onRefused` is called at each answer that refuses the key or the account, before that answer ends.
   */
  open(
    userId: string,
    onLimit: (which: BackgroundLimit) => void,
    background?: { runId: string },
    onRefused?: (why: Refusal) => void,
  ): MeterTurn;
  /** Resolves with the port it listens on. A call for another address adds to the first. `tls` holds paths to PEM files, as cfg.meterTls does. */
  listen(
    port: number,
    host: string,
    tls?: { cert: string; key: string },
  ): Promise<number>;
  /** Closes every turn, then every listener and its connections. */
  close(): Promise<void>;
};

const MESSAGES = "/v1/messages";
const PATHS = new Set([MESSAGES, "/v1/messages/count_tokens"]);
// Plan 5, call 11. It departs from the gateway guide's open anthropic-* list on purpose.
const REQUEST_HEADERS = new Set([
  "content-length",
  "content-type",
  "accept",
  "user-agent",
  "anthropic-version",
]);
const REQUEST_PREFIXES = ["x-claude-code-", "x-stainless-", "x-app"];
// Plan 5, call 26.
const RESPONSE_HEADERS = [
  "content-type",
  "request-id",
  "retry-after",
  "x-should-retry",
];
const DRAIN_MS = 5_000;
const NO_RETRY = { "x-should-retry": "false" };

type Live = {
  turn: MeterTurn;
  userId: string;
  onLimit: (which: BackgroundLimit) => void;
  onRefused?: (why: Refusal) => void;
  background: boolean;
  told: boolean;
  betaLogged: boolean;
  inFlight: number;
  seen: number;
  estimated: number;
  closed: boolean;
  /** Each request in flight's cut, which settles it and destroys both ends. */
  cuts: Set<() => void>;
};

const sha256 = (s: string) => createHash("sha256").update(s).digest();
/** An error's class, which is all the log may hold of it. */
export const kind = (e: unknown) =>
  e instanceof Error ? e.constructor.name : typeof e;
const tokensOf = (bytes: number) => Math.ceil(bytes / CHARS_PER_TOKEN);
const errorBody = (type: string, message: string) =>
  JSON.stringify({ type: "error", error: { type, message } });

/** Answers, then reads the body and throws it away, to a limit of size and time, so the sender can read the answer before the socket closes. */
function refuse(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  type: string,
  message: string,
  headers: Record<string, string> = NO_RETRY,
): void {
  const body = errorBody(type, message);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    connection: "close",
    ...headers,
  });
  // Not ended yet: with `connection: close`, ending makes Node close the socket.
  res.write(body);
  let bytes = 0;
  let done = false;
  const stop = (destroy: boolean) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    res.end();
    if (destroy) req.socket.destroy();
  };
  const timer = setTimeout(() => stop(true), DRAIN_MS);
  res.once("close", () => clearTimeout(timer));
  req.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) stop(true);
  });
  req.once("end", () => stop(false));
  if (req.readableEnded) stop(false);
  req.resume();
}

export function createMeter(
  deps: Pick<ServerDeps, "db" | "log" | "now">,
  opts: {
    upstream: string;
    modelKey: string;
    meterKey: string;
    betas: readonly string[];
    /** In place of Node's own list of authorities, for the upstream alone. */
    ca?: string[];
  },
): Meter {
  const upstream = new URL(opts.upstream);
  const prefix = upstream.pathname.replace(/\/+$/, "");
  const client = upstream.protocol === "http:" ? http : https;
  const meterKey = sha256(opts.meterKey);
  const betas = new Set(opts.betas);
  /** By the SHA-256 of the token. */
  const turns = new Map<string, Live>();
  /** Each person's usage rows still being written, as one promise that never rejects. */
  const writes = new Map<string, Promise<void>>();
  const servers: http.Server[] = [];

  const record = (
    live: Live,
    served: Served,
    estimated: boolean,
    now: number,
  ) => {
    const { userId } = live;
    const lines: string[] = [];
    const p = (writes.get(userId) ?? Promise.resolve())
      .then(() =>
        withUser(deps.db, userId, (trx) =>
          recordUsage(
            trx,
            {
              userId,
              runId: live.turn.runId,
              served,
              estimated,
              background: live.background,
            },
            now,
            (line) => lines.push(line),
          ),
        ),
      )
      .then(
        () => {
          for (const line of lines) deps.log(line);
        },
        (e: unknown) => {
          deps.log(
            `assistant: usage row not written for user ${userId}, run ${live.turn.runId}: ${kind(e)}`,
          );
          live.turn.close();
        },
      );
    writes.set(userId, p);
    void p.then(() => {
      if (writes.get(userId) === p) writes.delete(userId);
    });
  };

  const forwardHeaders = (req: http.IncomingMessage, live: Live) => {
    const out: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (
        REQUEST_HEADERS.has(name) ||
        REQUEST_PREFIXES.some((p) => name.startsWith(p))
      ) {
        out[name] = value;
      }
    }
    // Node joins a header sent twice with a comma.
    const asked = String(req.headers["anthropic-beta"] ?? "")
      .split(",")
      .map((b) => b.trim())
      .filter((b) => b !== "");
    const kept = asked.filter((b) => betas.has(b));
    if (kept.length > 0) out["anthropic-beta"] = kept.join(",");
    if (kept.length < asked.length && !live.betaLogged) {
      live.betaLogged = true;
      deps.log(
        `assistant: anthropic-beta values not forwarded: ${asked.length - kept.length}`,
      );
    }
    out.host = upstream.host;
    out["x-api-key"] = opts.modelKey;
    out["accept-encoding"] = "identity";
    return out;
  };

  const forward = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    live: Live,
    path: string,
    release: () => void,
  ) => {
    // The sender left while the checks awaited.
    if (req.socket.destroyed) {
      release();
      return;
    }
    const began = deps.now();
    let reqBytes = 0;
    let resBytes = 0;
    // No row: count_tokens, a cut for size, an unreachable model or a status that is not 2xx.
    let free = path !== MESSAGES;
    let settled = false;
    let reader: ReturnType<typeof usageReader> | undefined;
    let streaming = false;

    const settle = (ended: boolean) => {
      if (settled) return;
      settled = true;
      release();
      if (free) return;
      const now = deps.now();
      const floor = Math.ceil(((now - began) * CUT_TOKENS_PER_SECOND) / 1000);
      const reading = reader?.read();
      let served: Served;
      if (reading?.final) {
        record(live, reading.served, false, now);
        return;
      }
      if (reading?.started) {
        const { tokens } = reading.served;
        served = {
          ...reading.served,
          tokens: { ...tokens, output: Math.max(tokens.output, floor) },
        };
      } else {
        if (ended) deps.log("assistant: an answer carried no usage");
        served = {
          model: null,
          tokens: {
            input: tokensOf(reqBytes),
            output: ended ? tokensOf(resBytes) : floor,
            cacheRead: 0,
            cacheWrite5m: 0,
            cacheWrite1h: 0,
          },
          fast: false,
          usInference: false,
          webSearches: 0,
        };
      }
      record(live, served, true, now);
      // Rows settled by a close do not count: the turn is already closed.
      if (!live.closed && ++live.estimated >= MAX_ESTIMATED) {
        deps.log(
          `assistant: turn closed after ${MAX_ESTIMATED} estimated answers`,
        );
        live.turn.close();
      }
    };

    let up: http.ClientRequest;
    try {
      up = client.request({
        hostname: upstream.hostname,
        port: upstream.port === "" ? undefined : upstream.port,
        method: "POST",
        // Check 1 has shown it is one of the two paths, and a query at most.
        path: prefix + req.url,
        ca: opts.ca,
        headers: forwardHeaders(req, live),
      });
    } catch (e) {
      // Node refuses a header value it cannot send, such as a key holding a newline.
      release();
      deps.log(`assistant: model request not sent: ${kind(e)}`);
      refuse(req, res, 502, "api_error", "The model could not be reached.", {});
      return;
    }

    const onData = (chunk: Buffer) => {
      reqBytes += chunk.length;
      if (reqBytes > MAX_BODY_BYTES) {
        req.off("data", onData);
        free = true;
        settle(true);
        up.destroy();
        if (res.headersSent) res.destroy();
        else {
          refuse(
            req,
            res,
            413,
            "request_too_large",
            "The request is larger than the meter accepts.",
          );
        }
        return;
      }
      if (!up.write(chunk)) {
        req.pause();
        up.once("drain", () => req.resume());
      }
    };
    req.on("data", onData);
    req.once("end", () => {
      if (!up.destroyed) up.end();
    });

    up.on("response", (ur) => {
      const status = ur.statusCode ?? 502;
      const failed = status < 200 || status > 299;
      const said: Buffer[] = [];
      if (failed) {
        free = true;
        // The number alone: the body can quote what was sent.
        deps.log(`assistant: model answered ${status}`);
      }
      if (!free) {
        const type = ur.headers["content-type"];
        reader = usageReader(type);
        streaming =
          type?.split(";")[0]?.trim().toLowerCase() === "text/event-stream";
      }
      const headers: http.OutgoingHttpHeaders = {};
      for (const name of RESPONSE_HEADERS) {
        const value = ur.headers[name];
        if (value !== undefined) headers[name] = value;
      }
      res.writeHead(status, headers);
      ur.on("data", (chunk: Buffer) => {
        if (!res.write(chunk)) {
          ur.pause();
          res.once("drain", () => ur.resume());
        }
        resBytes += chunk.length;
        if (failed && resBytes <= MAX_ERROR_BYTES) said.push(chunk);
        if (reader === undefined) return;
        reader.push(chunk);
        // Started in the tick the final counts pass on, before the sender can ask again, so check 6 waits for this row.
        if (streaming && !settled && reader.read().final) settle(true);
      });
      ur.once("end", () => {
        settle(true);
        const why =
          failed && refusalOf(status, Buffer.concat(said).toString("utf8"));
        // Before the answer ends, so the turn knows why before claude does. It may cut this request.
        if (why) live.onRefused?.(why);
        if (!res.destroyed) res.end();
      });
      ur.once("close", () => {
        if (ur.complete) return;
        // A reset has its own line, and has destroyed `res`, whose close may still be to come.
        if (!settled && !res.destroyed) {
          deps.log("assistant: model closed before its answer ended");
        }
        res.destroy();
      });
    });

    up.on("error", (e: NodeJS.ErrnoException) => {
      if (settled) return;
      // The code alone: a message can quote what was sent or answered.
      deps.log(`assistant: model not reached: ${e.code ?? kind(e)}`);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      free = true;
      settle(true);
      req.off("data", onData);
      refuse(req, res, 502, "api_error", "The model could not be reached.", {});
    });

    const cut = () => {
      settle(false);
      up.destroy();
      res.destroy();
    };
    live.cuts.add(cut);
    res.once("close", () => {
      live.cuts.delete(cut);
      if (!res.writableFinished) {
        up.destroy();
        settle(false);
      }
    });
  };

  const handle = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ) => {
    // The raw target as text: resolving it as a URL could name another host.
    const target = req.url ?? "";
    const q = target.indexOf("?");
    const path = q === -1 ? target : target.slice(0, q);
    if (req.method !== "POST" || !PATHS.has(path)) {
      refuse(
        req,
        res,
        404,
        "not_found_error",
        "The meter serves only POST /v1/messages and /v1/messages/count_tokens.",
      );
      return;
    }
    const key = req.headers["x-api-key"];
    if (typeof key !== "string" || !timingSafeEqual(sha256(key), meterKey)) {
      refuse(req, res, 403, "permission_error", "The access key is not valid.");
      return;
    }
    const token = req.headers[TURN_HEADER];
    const live =
      typeof token === "string"
        ? turns.get(sha256(token).toString("hex"))
        : undefined;
    const notLive = () =>
      refuse(
        req,
        res,
        403,
        "permission_error",
        "The request names no live assistant turn.",
      );
    if (live === undefined) {
      notLive();
      return;
    }
    live.seen += 1;
    const length = req.headers["content-length"];
    if (length !== undefined && Number(length) > MAX_BODY_BYTES) {
      refuse(
        req,
        res,
        413,
        "request_too_large",
        "The request is larger than the meter accepts.",
      );
      return;
    }
    if (live.inFlight >= MAX_IN_FLIGHT) {
      refuse(
        req,
        res,
        429,
        "rate_limit_error",
        "Too many model requests at once for this turn.",
        { "retry-after": "1" },
      );
      return;
    }
    // Taken in this tick, before anything is awaited, so a burst cannot pass the cap.
    live.inFlight += 1;
    let held = true;
    const release = () => {
      if (held) live.inFlight -= 1;
      held = false;
    };

    await writes.get(live.userId);
    if (live.closed) {
      release();
      notLive();
      return;
    }
    let reached: BackgroundLimit | null;
    try {
      reached = await withUser(deps.db, live.userId, async (trx) => {
        const now = deps.now();
        if (live.background)
          return backgroundStanding(trx, live.userId, live.turn.runId, now);
        const s = await standing(trx, live.userId, now);
        return s.limit !== null && s.spent >= s.limit ? "month" : null;
      });
    } catch (e) {
      release();
      deps.log(`assistant: budget not read: ${kind(e)}`);
      refuse(
        req,
        res,
        503,
        "api_error",
        "The spending limit could not be read.",
      );
      return;
    }
    if (live.closed) {
      release();
      notLive();
      return;
    }
    if (reached !== null) {
      release();
      if (!live.told) {
        live.told = true;
        live.onLimit(reached);
      }
      refuse(
        req,
        res,
        429,
        "billing_error",
        reached === "month"
          ? "This person has reached their spending limit for this month."
          : "This scheduled run has reached a limit.",
      );
      return;
    }
    forward(req, res, live, path, release);
  };

  const onRequest: http.RequestListener = (req, res) => {
    handle(req, res).catch((e: unknown) => {
      deps.log(`assistant: meter request failed: ${kind(e)}`);
      res.destroy();
    });
  };

  return {
    open(userId, onLimit, background, onRefused) {
      const token = randomBytes(32).toString("base64url");
      const hash = sha256(token).toString("hex");
      const live: Live = {
        userId,
        onLimit,
        onRefused,
        background: background !== undefined,
        told: false,
        betaLogged: false,
        inFlight: 0,
        seen: 0,
        estimated: 0,
        closed: false,
        cuts: new Set(),
        turn: {
          token,
          runId: background?.runId ?? randomUUID(),
          seen: () => live.seen,
          close: () => {
            if (live.closed) return;
            live.closed = true;
            turns.delete(hash);
            for (const cut of live.cuts) cut();
          },
        },
      };
      turns.set(hash, live);
      return live.turn;
    },

    listen(port, host, tls) {
      const options = { headersTimeout: 10_000, requestTimeout: 60_000 };
      const s =
        tls === undefined
          ? http.createServer(options, onRequest)
          : https.createServer(
              {
                ...options,
                cert: readFileSync(tls.cert),
                key: readFileSync(tls.key),
              },
              onRequest,
            );
      s.maxConnections = 256;
      s.on("connect", (_req, socket) => {
        // Node has taken its own listener off this socket, and without one a reset would end the process.
        socket.on("error", () => {});
        const body = errorBody(
          "not_found_error",
          "The meter serves only POST /v1/messages and /v1/messages/count_tokens.",
        );
        socket.end(
          `HTTP/1.1 404 Not Found\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nx-should-retry: false\r\nconnection: close\r\n\r\n${body}`,
        );
      });
      servers.push(s);
      return new Promise((resolve, reject) => {
        s.once("error", reject);
        s.listen(port, host, () => {
          s.off("error", reject);
          // An accept error such as EMFILE must not end the process.
          s.on("error", (e: NodeJS.ErrnoException) =>
            deps.log(`assistant: meter listener failed: ${e.code ?? kind(e)}`),
          );
          resolve((s.address() as AddressInfo).port);
        });
      });
    },

    async close() {
      for (const live of [...turns.values()]) live.turn.close();
      await Promise.all(
        // One that did not open rejects.
        servers.map((s) => closeWithin(s, 0).catch(() => {})),
      );
      await Promise.all(writes.values());
    },
  };
}
