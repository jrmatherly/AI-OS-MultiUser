import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { Net, Session } from "electron";
import { fromUpstream, toUpstream, type Upstream } from "./forward.js";
import type { CookieJar } from "./jar.js";
import { fetchOverSocket } from "./socket.js";

type Reply = {
  status: number;
  headers: Record<string, string | string[]>;
  body: ReadableStream | null;
};
export type SendHttps = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: ReadableStream | null;
  },
) => Promise<Reply>;

// Chromium sets these from the URL and the body, and refuses a request that sets them.
const SET_BY_CHROMIUM = new Set(["host", "content-length"]);

/**
 * The https upstream: `net.request` on a session of its own, which sends no
 * stored cookie and follows no redirect. `net.fetch` would not do: it rejects
 * a manual redirect and refuses a set Host or Origin.
 */
export function httpsSender(
  net: Pick<Net, "request">,
  ses: Session,
  jar: CookieJar,
  upstreamOrigin: () => string | undefined,
): SendHttps {
  // A redirect's headers reach the "redirect" event without set-cookie; this
  // sees them, and any other request on the session, so it checks the origin.
  ses.webRequest.onHeadersReceived((details, callback) => {
    if (
      details.statusCode >= 300 &&
      details.statusCode < 400 &&
      URL.parse(details.url)?.origin === upstreamOrigin()
    ) {
      for (const [k, v] of Object.entries(details.responseHeaders ?? {}))
        if (k.toLowerCase() === "set-cookie") jar.store(v);
    }
    callback({});
  });
  return (url, init) =>
    new Promise((resolve, reject) => {
      const req = net.request({
        url,
        method: init.method,
        session: ses,
        credentials: "omit",
        redirect: "manual",
      });
      for (const [k, v] of Object.entries(init.headers))
        if (!SET_BY_CHROMIUM.has(k)) req.setHeader(k, v);
      req.on("redirect", (status, _method, _url, headers) => {
        resolve({ status, headers, body: null });
        req.abort();
      });
      req.on("response", (res) => {
        const headers = { ...res.headers };
        // The body arrives decoded, so these describe bytes the page never gets.
        if (headers["content-encoding"] !== undefined) {
          delete headers["content-encoding"];
          delete headers["content-length"];
        }
        resolve({
          status: res.statusCode,
          headers,
          body: Readable.toWeb(res as unknown as Readable) as ReadableStream,
        });
      });
      req.on("error", reject);
      if (init.body) {
        Readable.fromWeb(init.body as NodeReadableStream)
          // abort() emits "abort" and "close", never "error", so reject here.
          .on("error", (e) => {
            reject(e);
            req.abort();
          })
          .pipe(req as unknown as NodeJS.WritableStream);
      } else req.end();
    });
}

/**
 * Serves app://aios on `ses` alone, so a page on any other session cannot
 * reach the upstream. With `signIn`, a `GET /api/me` that answers 401 signs in
 * once and is sent again. With `signedOut`, a `GET /api/me` that the https
 * upstream answers 401 reports that its session has ended.
 */
export function registerHandler(
  ses: Session,
  getUpstream: () => Upstream | undefined,
  jar: CookieJar,
  sendHttps: SendHttps,
  signIn?: () => Promise<void>,
  signedOut?: () => void,
): void {
  ses.protocol.handle("app", async (request) => {
    const upstream = getUpstream();
    if (upstream === undefined) return new Response(null, { status: 503 });
    const out = toUpstream(request, upstream, jar);
    if (out instanceof Response) return out;
    const init = {
      method: out.method,
      headers: out.headers,
      body: request.body,
    };
    try {
      const { pathname, search } = new URL(out.url);
      const send = () =>
        upstream.kind === "socket"
          ? fetchOverSocket(upstream.socketPath, {
              ...init,
              path: pathname + search,
            })
          : sendHttps(out.url, init);
      let reply = await send();
      if (
        signIn !== undefined &&
        reply.status === 401 &&
        out.method === "GET" &&
        pathname === "/api/me"
      ) {
        await reply.body?.cancel();
        await signIn();
        const cookie = jar.header();
        if (cookie !== undefined) init.headers.cookie = cookie;
        reply = await send();
      }
      // A reply that answers a server the app has since left keeps none of its cookies.
      const current = getUpstream() === upstream;
      if (
        current &&
        upstream.kind === "https" &&
        reply.status === 401 &&
        out.method === "GET" &&
        pathname === "/api/me"
      )
        signedOut?.();
      return fromUpstream(
        reply.status,
        reply.headers,
        reply.body,
        out.method,
        upstream,
        current ? jar : undefined,
      );
    } catch {
      return new Response(null, { status: 502 });
    }
  });
}
