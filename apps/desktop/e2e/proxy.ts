import {
  createServer,
  request as forward,
  type IncomingHttpHeaders,
} from "node:http";
import type { AddressInfo } from "node:net";

export type Recorded = {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
};

/** `value` as a leak could carry it: its bytes, hex in either case, and base64 and base64url at each of the three byte alignments. */
export function formsOf(value: Buffer): { form: string; bytes: Buffer }[] {
  const hex = value.toString("hex");
  const out = [
    { form: "raw", bytes: value },
    { form: "hex", bytes: Buffer.from(hex) },
    { form: "HEX", bytes: Buffer.from(hex.toUpperCase()) },
  ];
  for (const encoding of ["base64", "base64url"] as const)
    for (const shift of [0, 1, 2]) {
      const text = Buffer.concat([Buffer.alloc(shift), value])
        .toString(encoding)
        .replace(/=+$/, "");
      // Only the characters made of the value's own bits.
      const from = [0, 2, 3][shift];
      const to = Math.floor(((shift + value.length) * 8) / 6);
      out.push({
        form: `${encoding}@${shift}`,
        bytes: Buffer.from(text.slice(from, to)),
      });
    }
  return out;
}

/** Each of `values` found in `haystack`, in any of its forms, as "name as form". */
export function leaksIn(
  haystack: Buffer,
  values: Record<string, Buffer>,
): string[] {
  return Object.entries(values).flatMap(([name, value]) =>
    formsOf(value)
      .filter((f) => haystack.includes(f.bytes))
      .map((f) => `${name} as ${f.form}`),
  );
}

/**
 * A local HTTP front that forwards every request to the port last given to
 * `target` and keeps a copy of each: method, URL, headers and body.
 */
export async function recordingProxy(): Promise<{
  port: number;
  origin: string;
  target(port: number): void;
  requests: Recorded[];
  close(): Promise<void>;
}> {
  let to = 0;
  const requests: Recorded[] = [];
  const server = createServer((req, res) => {
    const seen: Recorded = {
      method: req.method ?? "",
      url: req.url ?? "",
      headers: req.headers,
      body: Buffer.alloc(0),
    };
    requests.push(seen);
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.body = Buffer.concat(chunks);
    });
    const up = forward(
      {
        host: "127.0.0.1",
        port: to,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on("error", () => res.destroy());
    req.pipe(up);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    origin: `http://localhost:${port}`,
    target(p) {
      to = p;
    },
    requests,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
