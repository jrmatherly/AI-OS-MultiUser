import { expect, it, vi } from "vitest";
import { nextDelay, readEvents, type Sent } from "./stream";

/** A response whose body arrives as these chunks. */
function body(chunks: (string | Uint8Array)[]): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const ch of chunks)
          c.enqueue(typeof ch === "string" ? enc.encode(ch) : ch);
        c.close();
      },
    }),
  );
}

async function all(res: Response): Promise<Sent[]> {
  const out: Sent[] = [];
  for await (const e of readEvents(res)) out.push(e);
  return out;
}

it("reads events, their ids and their data", async () => {
  const events = await all(
    body([
      'id: 1\nevent: text\ndata: {"type":"text","text":"Hi"}\n\n',
      'id: 2\nevent: done\ndata: {"type":"done"}\n\n',
    ]),
  );
  expect(events).toEqual([
    { id: 1, type: "text", data: { type: "text", text: "Hi" } },
    { id: 2, type: "done", data: { type: "done" } },
  ]);
});

it("ignores a comment line", async () => {
  const events = await all(
    body([": keep-alive\n\n", 'id: 3\nevent: text\n: note\ndata: "a"\n\n']),
  );
  expect(events).toEqual([{ id: 3, type: "text", data: "a" }]);
});

it("joins a field split across chunks", async () => {
  const one = 'id: 12\nevent: tool\ndata: {"name":"read_note","ok":true}\n\n';
  const want = [
    { id: 12, type: "tool", data: { name: "read_note", ok: true } },
  ];
  for (let cut = 1; cut < one.length; cut++) {
    expect(await all(body([one.slice(0, cut), one.slice(cut)]))).toEqual(want);
  }
});

it("joins a character split across chunks", async () => {
  const bytes = new TextEncoder().encode(
    'id: 1\nevent: text\ndata: "\u20AC"\n\n',
  );
  const at = bytes.indexOf(0xe2) + 1;
  const events = await all(body([bytes.slice(0, at), bytes.slice(at)]));
  expect(events).toEqual([{ id: 1, type: "text", data: "\u20AC" }]);
});

it("an event with no id carries the last one", async () => {
  const events = await all(
    body(['id: 7\nevent: text\ndata: "a"\n\n', "event: ready\ndata: {}\n\n"]),
  );
  expect(events.at(-1)).toEqual({ id: 7, type: "ready", data: {} });
});

it("data that does not parse throws", async () => {
  await expect(
    all(body(["id: 1\nevent: text\ndata: {nope\n\n"])),
  ).rejects.toThrow();
});

it("ends when the body ends", async () => {
  expect(await all(body([]))).toEqual([]);
  expect(
    await all(body(["id: 1\nevent: a\ndata: 1\n\n", "id: 2\nevent: b\n"])),
  ).toEqual([{ id: 1, type: "a", data: 1 }]);
});

it("the delays are 1, 2, 4 and 8 seconds, then none", () => {
  expect([0, 1, 2, 3, 4, 5].map(nextDelay)).toEqual([
    1000,
    2000,
    4000,
    8000,
    null,
    null,
  ]);
});

it("breaking out of the loop cancels the body", async () => {
  let cancelled = false;
  const res = new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode("id: 1\nevent: a\ndata: 1\n\n"));
      },
      cancel() {
        cancelled = true;
      },
    }),
  );
  for await (const e of readEvents(res)) {
    expect(e.id).toBe(1);
    break;
  }
  expect(cancelled).toBe(true);
});

it("a body quiet for 45 s throws and is cancelled; a comment keeps it open", async () => {
  vi.useFakeTimers();
  try {
    let push = (_: string) => {};
    let cancelled = false;
    const res = new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          push = (s) => c.enqueue(new TextEncoder().encode(s));
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
    let failed: unknown;
    all(res).catch((e) => {
      failed = e;
    });
    await vi.advanceTimersByTimeAsync(44_000);
    push(": keep-alive\n\n");
    await vi.advanceTimersByTimeAsync(44_000);
    expect(failed).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(failed).toBeInstanceOf(Error);
    expect(cancelled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
