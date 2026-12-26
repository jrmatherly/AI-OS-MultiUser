import { describe, expect, it } from "vitest";
import {
  createNetworkLog,
  MAX_REFUSED_DESTINATIONS,
  parseNetLine,
} from "./network.js";

describe("network record", () => {
  it("reads each line form", () => {
    const lines = [
      "NET:OPEN [INFO] ALLOWED /usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe(413) -> host.openshell.internal:62591 [policy:_provider_p5k_model engine:opa]",
      "NET:OPEN [MED] DENIED /usr/bin/curl(385) -> api.anthropic.com:443 [reason:transparent_tcp_policy_denied]",
      "NET:REFUSE [MED] DENIED http-intake.logs.us5.datadoghq.com [reason:policy_dns_ineligible]",
      "HTTP:GET [INFO] ALLOWED GET https://api.anthropic.com/api/directory/server-urls [policy:_provider_p5k_model engine:l7] [http_event_kind:decision request_sequence:1]",
      "HTTP:POST [INFO] ALLOWED POST http://host.openshell.internal:62591/v1/messages?beta=true [policy:_provider_p5k_model engine:l7] [http_event_kind:decision request_sequence:1]",
      "NET:LISTEN [INFO] 127.0.0.1:3128",
      "HTTP:GET [MED] DENIED /usr/bin/curl(385) -> GET http://b.example/x?q=1 [reason:no_policy]",
      "NET:OPEN [MED] DENIED c.example:443 [reason:no_process]",
      "NET:FAIL [MED] DENIED d.example:80 [reason:invalid]",
      "NET:OPEN [MED] DENIED /usr/bin/curl(385) -> 2001:db8::1:443 [reason:x]",
      "NET:OPEN [MED] DENIED /usr/bin/curl(385) -> [2001:db8::1]:443 [reason:x]",
      "HTTP:GET [MED] DENIED GET http://[2001:db8::1]:8080/y [reason:x]",
      "NET:REFUSE [MED] DENIED node(1234) -> 93.184.216.34:443/tcp",
      "HTTP:GET [MED] DENIED GET [reason:credential_refused]",
      "NET:OPEN [INFO] ALLOWED no-port.example [p]",
    ];
    expect(lines.map(parseNetLine)).toEqual([
      {
        kind: "open",
        allowed: true,
        host: "host.openshell.internal",
        port: 62591,
      },
      { kind: "open", allowed: false, host: "api.anthropic.com", port: 443 },
      { kind: "refuse", host: "http-intake.logs.us5.datadoghq.com" },
      {
        kind: "http",
        allowed: true,
        host: "api.anthropic.com",
        port: 443,
        path: "/api/directory/server-urls",
      },
      {
        kind: "http",
        allowed: true,
        host: "host.openshell.internal",
        port: 62591,
        path: "/v1/messages",
      },
      undefined,
      {
        kind: "http",
        allowed: false,
        host: "b.example",
        port: 80,
        path: "/x",
      },
      { kind: "open", allowed: false, host: "c.example", port: 443 },
      { kind: "open", allowed: false, host: "d.example", port: 80 },
      { kind: "open", allowed: false, host: "2001:db8::1", port: 443 },
      { kind: "open", allowed: false, host: "2001:db8::1", port: 443 },
      {
        kind: "http",
        allowed: false,
        host: "2001:db8::1",
        port: 8080,
        path: "/y",
      },
      { kind: "open", allowed: false, host: "93.184.216.34", port: 443 },
      { kind: "unknown" },
      { kind: "unknown" },
    ]);
    expect(parseNetLine("NET:OPEN [INFO] 127.0.0.1:17670")).toBeUndefined();
    expect(
      parseNetLine("HTTP:GET [INFO] ALLOWED GET http://a.example/x"),
    ).toMatchObject({ port: 80 });
  });

  // A program picks the path it runs from, and the log prints it unescaped.
  it.each(["NET:OPEN", "NET:FAIL", "NET:REFUSE", "HTTP:GET"])(
    "a program's path cannot name another destination: %s",
    (event) => {
      const to = (host: string) =>
        event === "HTTP:GET" ? `GET http://${host}:443/v1` : `${host}:443`;
      const line = (path: string) =>
        parseNetLine(
          `${event} [MED] DENIED ${path}(9) -> ${to("bad.example")} [policy:- engine:opa] [reason:no]`,
        );
      const good = to("api.anthropic.com");
      expect(line("/tmp/x")).toMatchObject({ host: "bad.example", port: 443 });
      for (const path of [
        `/tmp/x(1) -> ${good} y`,
        `/tmp/x(1) -> ${good} [policy:- engine:opa] [reason:y`,
        `/tmp/x(1) -> ${good}`,
        "/tmp/a:443 b",
        `${good} b`,
        "/tmp/a b",
      ])
        expect(line(path), path).toEqual({ kind: "unknown" });
      // With no destination the log prints the process alone.
      expect(
        parseNetLine(`${event} [MED] DENIED /tmp/a:443 b(9) [reason:no]`),
      ).toEqual({ kind: "unknown" });
    },
  );

  it("a refusal whose reason lists the program's ancestors is read", () => {
    const reason =
      "[reason:binary '/usr/bin/curl' not allowed in policy 'p' (ancestors: [/usr/bin/bash -> /usr/bin/node], cmdline: [])]";
    expect(
      parseNetLine(
        `NET:OPEN [MED] DENIED /usr/bin/curl(385) -> b.example:443 [policy:- engine:opa] ${reason}`,
      ),
    ).toEqual({ kind: "open", allowed: false, host: "b.example", port: 443 });
  });

  it("counts by destination, and take empties it", () => {
    const log = createNetworkLog();
    expect(log.take()).toBeUndefined();
    log.add({ line: "NET:OPEN [INFO] ALLOWED /bin/x(1) -> a.example:443 [p]" });
    log.add({ line: "NET:OPEN [INFO] ALLOWED /bin/x(2) -> a.example:443 [p]" });
    log.add({ line: "NET:OPEN [MED] DENIED /bin/x(3) -> a.example:443 [r]" });
    log.add({ line: "NET:REFUSE [MED] DENIED b.example [r]" });
    log.add({ line: "NET:LISTEN [INFO] 127.0.0.1:3128" });
    expect(log.take()).toEqual({
      requests: [
        { host: "a.example", port: 443, allowed: 2, denied: 1 },
        { host: "b.example", allowed: 0, denied: 1 },
      ],
      more: false,
      lost: false,
      unparsed: 0,
    });
    expect(log.take()).toBeUndefined();
    log.add({ line: "NET:LISTEN [INFO] 127.0.0.1:3128" });
    expect(log.take()).toBeUndefined();
  });

  it("a fifty-first refused destination sets more and is not kept, and an allowed one is always kept", () => {
    const log = createNetworkLog();
    const refuse = (i: number) => ({
      line: `NET:REFUSE [MED] DENIED r${i}.example [r]`,
    });
    for (let i = 0; i < MAX_REFUSED_DESTINATIONS; i++) log.add(refuse(i));
    log.add(refuse(MAX_REFUSED_DESTINATIONS));
    for (let i = 0; i < 60; i++)
      log.add({
        line: `NET:OPEN [INFO] ALLOWED /bin/x(1) -> a${i}.example:443 [p]`,
      });
    const r = log.take();
    const hosts = r?.requests.map((q) => q.host) ?? [];
    expect(r?.more).toBe(true);
    expect(hosts).not.toContain(`r${MAX_REFUSED_DESTINATIONS}.example`);
    expect(hosts).toHaveLength(MAX_REFUSED_DESTINATIONS + 60);
    for (let i = 0; i < 60; i++) expect(hosts).toContain(`a${i}.example`);
    for (let i = 0; i < MAX_REFUSED_DESTINATIONS; i++)
      expect(hosts).toContain(`r${i}.example`);
  });

  it("a held refused destination that is later allowed stays, and counts as allowed from then", () => {
    const log = createNetworkLog();
    for (let i = 0; i < MAX_REFUSED_DESTINATIONS; i++)
      log.add({
        line: `NET:OPEN [MED] DENIED /bin/x(1) -> r${i}.example:1 [r]`,
      });
    log.add({ line: "NET:OPEN [INFO] ALLOWED /bin/x(1) -> r0.example:1 [p]" });
    log.add({ line: "NET:REFUSE [MED] DENIED late.example [r]" });
    const r = log.take();
    expect(r?.requests[0]).toEqual({
      host: "r0.example",
      port: 1,
      allowed: 1,
      denied: 1,
    });
    expect(r?.requests.map((q) => q.host)).toContain("late.example");
    expect(r?.more).toBe(false);
  });

  it("a decision it cannot read is counted, not dropped", () => {
    expect(parseNetLine("NET:OPEN [MED] DENIED something new")).toEqual({
      kind: "unknown",
    });
    expect(parseNetLine("SSH:OPEN [INFO] ALLOWED")).toBeUndefined();
    const log = createNetworkLog();
    log.add({ line: "NET:OPEN [MED] DENIED something new" });
    expect(log.take()).toEqual({
      requests: [],
      more: false,
      lost: false,
      unparsed: 1,
    });
  });

  it("a lost notice sets lost", () => {
    const log = createNetworkLog();
    log.add({ lost: true });
    expect(log.take()).toEqual({
      requests: [],
      more: false,
      lost: true,
      unparsed: 0,
    });
    expect(log.take()).toBeUndefined();
  });

  it("a path loses its query and is cut at 200 characters", () => {
    const long = "p".repeat(300);
    const r = parseNetLine(
      `HTTP:GET [INFO] ALLOWED GET https://a.example/${long}?q=secret [p]`,
    );
    expect(r).toMatchObject({ kind: "http", path: `/${long}`.slice(0, 200) });
    expect(JSON.stringify(r)).not.toContain("secret");
  });
});
