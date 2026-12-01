import { describe, expect, it } from "vitest";
import { fromUpstream, toUpstream, type Upstream } from "./forward.js";
import { CookieJar } from "./jar.js";

const socket: Upstream = {
  kind: "socket",
  socketPath: "/tmp/x/s.sock",
  token: "launch-token",
  origin: "http://localhost",
};
const https: Upstream = { kind: "https", origin: "https://notes.example.com" };

const forwarded = (r: ReturnType<typeof toUpstream>) => {
  if (r instanceof Response) throw new Error(`refused: ${r.status}`);
  return r;
};

describe("toUpstream", () => {
  it("a request for another host is refused with 400", () => {
    for (const url of [
      "app://evil/api/me",
      "app://aios.evil/x",
      "app://aios:1/x",
    ]) {
      const r = toUpstream(new Request(url), socket, new CookieJar());
      expect(r).toBeInstanceOf(Response);
      expect((r as Response).status).toBe(400);
    }
  });

  it("the page's cookie, origin, x-launch-token, x-real-ip and x-forwarded-for are replaced", () => {
    const jar = new CookieJar();
    jar.store(["sid=from-jar"]);
    const r = forwarded(
      toUpstream(
        new Request("app://aios/api/me?x=1", {
          headers: {
            cookie: "sid=from-page",
            origin: "https://evil.example.com",
            "x-launch-token": "guessed",
            "x-real-ip": "10.0.0.1",
            "x-forwarded-for": "10.0.0.2",
            "x-forwarded-host": "evil.example.com",
            accept: "application/json",
          },
        }),
        socket,
        jar,
      ),
    );
    expect(r.url).toBe("http://localhost/api/me?x=1");
    expect(r.method).toBe("GET");
    expect(r.headers).toEqual({
      accept: "application/json",
      cookie: "sid=from-jar",
      origin: "http://localhost",
      host: "localhost",
      "x-launch-token": "launch-token",
      "x-real-ip": "127.0.0.1",
    });
  });

  it("an empty jar sends no cookie, not the page's", () => {
    const r = forwarded(
      toUpstream(
        new Request("app://aios/", { headers: { cookie: "sid=page" } }),
        socket,
        new CookieJar(),
      ),
    );
    expect(r.headers.cookie).toBeUndefined();
  });

  it("an https upstream gets no launch token and no x-real-ip", () => {
    const r = forwarded(
      toUpstream(
        new Request("app://aios/api/notes", {
          method: "POST",
          headers: { "x-launch-token": "t", "x-real-ip": "1.2.3.4" },
          body: "{}",
        }),
        https,
        new CookieJar(),
      ),
    );
    expect(r.url).toBe("https://notes.example.com/api/notes");
    expect(r.method).toBe("POST");
    expect(r.headers.origin).toBe("https://notes.example.com");
    expect(r.headers.host).toBe("notes.example.com");
    expect(r.headers["x-launch-token"]).toBeUndefined();
    expect(r.headers["x-real-ip"]).toBeUndefined();
  });
});

describe("fromUpstream", () => {
  it("set-cookie goes to the jar and not to the page", async () => {
    const jar = new CookieJar();
    const res = fromUpstream(
      200,
      {
        "set-cookie": ["sid=abc; HttpOnly", "__Secure-x=1; Secure"],
        "content-type": "text/plain",
        connection: "keep-alive",
        "keep-alive": "timeout=5",
        "transfer-encoding": "chunked",
      },
      new Response("ok").body,
      "GET",
      socket,
      jar,
    );
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("connection")).toBeNull();
    expect(res.headers.get("keep-alive")).toBeNull();
    expect(res.headers.get("transfer-encoding")).toBeNull();
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(jar.header()).toBe("sid=abc; __Secure-x=1");
    expect(await res.text()).toBe("ok");
  });

  const location = (loc: string, upstream: Upstream) =>
    fromUpstream(
      302,
      { location: loc },
      null,
      "GET",
      upstream,
      new CookieJar(),
    ).headers.get("location");

  it("a redirect to the upstream's own origin is rewritten to app://aios", () => {
    expect(location("/notes?a=1#top", socket)).toBe("app://aios/notes?a=1#top");
    expect(location("http://localhost/sign-in", socket)).toBe(
      "app://aios/sign-in",
    );
    expect(location("https://notes.example.com/x?y=1", https)).toBe(
      "app://aios/x?y=1",
    );
  });

  it("a redirect elsewhere is left as sent", () => {
    expect(location("https://idp.example.com/authorize?x=1", https)).toBe(
      "https://idp.example.com/authorize?x=1",
    );
    expect(location("http://localhost:8080/x", socket)).toBe(
      "http://localhost:8080/x",
    );
  });

  it("a redirect to https://notes.example.com.evil.example is left as sent", () => {
    expect(location("https://notes.example.com.evil.example/x", https)).toBe(
      "https://notes.example.com.evil.example/x",
    );
  });

  it("a 204 has no body", async () => {
    const res = fromUpstream(
      204,
      {},
      new Response("x").body,
      "DELETE",
      socket,
      new CookieJar(),
    );
    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
    const head = fromUpstream(
      200,
      { "content-length": "5" },
      new Response("hello").body,
      "HEAD",
      socket,
      new CookieJar(),
    );
    expect(head.body).toBeNull();
  });
});
