import type { CookieJar } from "./jar.js";

export const APP_ORIGIN = "app://aios";

export type Upstream =
  | {
      kind: "socket";
      socketPath: string;
      token: string;
      origin: "http://localhost";
    }
  | { kind: "https"; origin: string };

// The page may not choose who it is or where it came from.
const DROPPED = new Set([
  "cookie",
  "origin",
  "host",
  "x-launch-token",
  "x-real-ip",
]);
const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding"]);
const NULL_BODY = new Set([204, 205, 304]);

/** The request as the upstream gets it, or a refusal. */
export function toUpstream(
  request: Request,
  upstream: Upstream,
  jar: CookieJar,
): { url: string; method: string; headers: Record<string, string> } | Response {
  const url = new URL(request.url);
  if (url.host !== "aios") return new Response(null, { status: 400 });
  const headers: Record<string, string> = {};
  for (const [k, v] of request.headers) {
    if (!DROPPED.has(k) && !k.startsWith("x-forwarded-")) headers[k] = v;
  }
  headers.origin = upstream.origin;
  headers.host = new URL(upstream.origin).host;
  const cookie = jar.header();
  if (cookie !== undefined) headers.cookie = cookie;
  if (upstream.kind === "socket") {
    headers["x-launch-token"] = upstream.token;
    headers["x-real-ip"] = "127.0.0.1";
  }
  return {
    url: upstream.origin + url.pathname + url.search,
    method: request.method,
    headers,
  };
}

/**
 * The upstream's answer as the page gets it: no cookie, and its own redirects
 * pointed back at app://aios. Its cookies go into `jar`, or nowhere without one.
 */
export function fromUpstream(
  status: number,
  headers: Record<string, string | string[]>,
  body: ReadableStream | null,
  method: string,
  upstream: Upstream,
  jar: CookieJar | undefined,
): Response {
  const out = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    const k = key.toLowerCase();
    const values = ([] as string[]).concat(value);
    if (k === "set-cookie") jar?.store(values);
    else if (k === "location") {
      // Origins, not a prefix: https://notes.example.com.evil.example starts with the upstream's.
      const to = URL.parse(values[0] ?? "", upstream.origin);
      out.set(
        k,
        to?.origin === upstream.origin
          ? APP_ORIGIN + to.pathname + to.search + to.hash
          : (values[0] ?? ""),
      );
    } else if (!HOP_BY_HOP.has(k)) for (const v of values) out.append(k, v);
  }
  const empty = NULL_BODY.has(status) || method === "HEAD";
  if (empty) void body?.cancel();
  return new Response(empty ? null : body, { status, headers: out });
}
