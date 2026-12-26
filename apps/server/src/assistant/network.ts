export type NetLine =
  | { kind: "open"; allowed: boolean; host: string; port: number }
  | { kind: "refuse"; host: string }
  | { kind: "http"; allowed: boolean; host: string; port: number; path: string }
  | { kind: "unknown" }; // begins NET: or HTTP:, holds ALLOWED or DENIED, and fits no form above or could name a false host

export type NetworkRecord = {
  requests: {
    host: string;
    port?: number;
    path?: string;
    allowed: number;
    denied: number;
  }[];
  /** A destination that was only refused was left out. */
  more: boolean;
  /** Lines are missing, or may be. */
  lost: boolean;
  /** Lines of kind "unknown". */
  unparsed: number;
};

export const MAX_REFUSED_DESTINATIONS = 50;
/** How long a stop waits for the sandbox's log: lines arrive about four seconds after their request. */
export const LOG_DRAIN_MS = 5_000;

const MAX_HOST = 253;
const MAX_PATH = 200;

/** Up to the destination. The process is there only when the proxy knows it. */
const HEAD = /^\w+:\w+ \[\w+\] \w+ (?:\S+\(\d+\) -> )?/;
/** Ends the process, `<path>(<pid>)`. */
const PROCESS_END = /\(\d+\) -> /;
const NET =
  /^NET:(?:OPEN|REFUSE|FAIL) \[\w+\] (ALLOWED|DENIED) (?:\S+\(\d+\) -> )?([^\s/]+?)(?::(\d+))?(?:\/\w+)?(?:\s|$)/;
const HTTP =
  /^HTTP:\w+ \[\w+\] (ALLOWED|DENIED) (?:\S+\(\d+\) -> )?\w+ (\S+)(?:\s|$)/;

/** An IPv6 address loses its brackets, so one host has one name. */
const hostOf = (s: string) => s.replace(/^\[(.*)\]$/, "$1").slice(0, MAX_HOST);

/** Undefined for a line that is not a decision about a request. */
export function parseNetLine(message: string): NetLine | undefined {
  if (!/^(NET|HTTP):/.test(message) || !/\b(ALLOWED|DENIED)\b/.test(message))
    return undefined;
  // A program picks its own path, so one with a space, or with a process and a destination in it, could name a false host.
  // Only the process's end counts, as a real reason may list ancestors: `(ancestors: [/bin/bash -> /bin/node])`.
  if (PROCESS_END.test(message.replace(HEAD, ""))) return { kind: "unknown" };
  const [, verdict, host = "", port] = NET.exec(message) ?? [];
  if (port !== undefined)
    return {
      kind: "open",
      allowed: verdict === "ALLOWED",
      host: hostOf(host),
      port: Number(port),
    };
  // Only a name refused at DNS has no port.
  if (verdict === "DENIED" && message.startsWith("NET:REFUSE"))
    return { kind: "refuse", host: hostOf(host) };
  const [http, said, target = ""] = HTTP.exec(message) ?? [];
  const url = http && URL.parse(target);
  if (url && (url.protocol === "http:" || url.protocol === "https:"))
    return {
      kind: "http",
      allowed: said === "ALLOWED",
      host: hostOf(url.hostname),
      port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
      path: url.pathname.slice(0, MAX_PATH),
    };
  return { kind: "unknown" };
}

type Request = NetworkRecord["requests"][number];

/** What a sandbox's log showed, by destination, between two takes. */
export function createNetworkLog() {
  let byKey = new Map<string, Request>();
  let refusedOnly = 0;
  let more = false;
  let lost = false;
  let ended = false;
  let unparsed = 0;
  return {
    /** The log ended while the sandbox lives: every row from here on is lost. */
    end() {
      ended = lost = true;
    },
    add(item: { line: string } | { lost: true }) {
      if ("lost" in item) {
        lost = true;
        return;
      }
      const n = parseNetLine(item.line);
      if (n === undefined) return;
      if (n.kind === "unknown") {
        unparsed += 1;
        return;
      }
      const allowed = n.kind !== "refuse" && n.allowed;
      const port = n.kind === "refuse" ? undefined : n.port;
      const path = n.kind === "http" ? n.path : undefined;
      const key = JSON.stringify([n.host, port, path]);
      let r = byKey.get(key);
      if (r === undefined) {
        // Every allowed destination is kept; only refused ones are capped.
        if (!allowed && refusedOnly >= MAX_REFUSED_DESTINATIONS) {
          more = true;
          return;
        }
        r = {
          host: n.host,
          ...(port !== undefined && { port }),
          ...(path !== undefined && { path }),
          allowed: 0,
          denied: 0,
        };
        byKey.set(key, r);
        if (!allowed) refusedOnly += 1;
      } else if (allowed && r.allowed === 0) refusedOnly -= 1;
      if (allowed) r.allowed += 1;
      else r.denied += 1;
    },
    take(): NetworkRecord | undefined {
      if (byKey.size === 0 && !more && !lost && unparsed === 0)
        return undefined;
      const record = { requests: [...byKey.values()], more, lost, unparsed };
      byKey = new Map();
      refusedOnly = 0;
      more = false;
      lost = ended;
      unparsed = 0;
      return record;
    },
  };
}
