import { randomBytes, randomUUID } from "node:crypto";
import {
  MAX_VAULT_CIPHERTEXT,
  sealNote,
  VAULT_PAGE_BYTES,
} from "@aios/core/device";
import { expect, test, vi } from "vitest";
import type { RequestUpstream } from "../transport/handler.js";
import { RemoteError, RemoteStaleError, remoteOf } from "./remote.js";
import { openStore } from "./store.js";

type Answer = { status: number; json: unknown };
type Call = { method: string; path: string; body: unknown };

/** Answers each request with `answer`, refusing past `maxBytes` before anything is parsed, as the real sender does. */
function fakeUpstream(answer: (call: Call) => Answer) {
  const calls: Call[] = [];
  const request: RequestUpstream = async (
    method,
    path,
    body,
    maxBytes = 1_048_576,
  ) => {
    const call = { method, path, body };
    calls.push(call);
    const a = answer(call);
    if (Buffer.byteLength(JSON.stringify(a.json) ?? "") > maxBytes)
      throw new RangeError("The answer is larger than allowed");
    return a;
  };
  return { request, calls };
}

const NOW = "2026-12-01T00:00:00.000Z";
const b64 = (n: number, fill = 1) => Buffer.alloc(n, fill).toString("base64");
const head = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  revision: 1,
  nonce: b64(12),
  ciphertext: b64(40),
  updatedAt: NOW,
  deleted: false,
  ...over,
});
const page = (notes: unknown[], next: string | null = null) => ({
  status: 200,
  json: { notes, next, now: NOW },
});

// The vault's limit, lowered by one test so that passing twice it takes kilobytes, not 128 MiB.
const limit = vi.hoisted(() => ({ bytes: undefined as number | undefined }));
vi.mock("@aios/core/device", async (actual) => {
  const real = await actual<typeof import("@aios/core/device")>();
  return {
    ...real,
    get MAX_VAULT_BYTES() {
      return limit.bytes ?? real.MAX_VAULT_BYTES;
    },
  };
});

const codeOf = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  return e instanceof RemoteError ? e.code : e;
};

test("a next cursor seen before stops the listing", async () => {
  const [a, b] = [randomUUID(), randomUUID()];
  const up = fakeUpstream(({ path }) =>
    page([head()], path.includes(`after=${a}`) ? b : a),
  );
  expect(await codeOf(remoteOf(up.request).heads())).toBe("BAD_ANSWER");
  expect(up.calls.length).toBe(3);
}, 1000);

test("a listing past 200 pages stops", async () => {
  const up = fakeUpstream(() => page([], randomUUID()));
  expect(await codeOf(remoteOf(up.request).heads())).toBe("BAD_ANSWER");
  expect(up.calls.length).toBe(200);
}, 1000);

test("an answer larger than the page limit is refused before it is parsed", async () => {
  const big = fakeUpstream(() => ({
    status: 200,
    json: { notes: [], next: null, now: NOW, pad: "x".repeat(16 * 1_048_576) },
  }));
  expect(await codeOf(remoteOf(big.request).heads())).toBe("BAD_ANSWER");
  // The server's largest page: heads to one byte short of VAULT_PAGE_BYTES, then one more of the largest size.
  const max = () => head({ ciphertext: b64(MAX_VAULT_CIPHERTEXT) });
  const heads = [
    max(),
    max(),
    max(),
    head({ ciphertext: b64(VAULT_PAGE_BYTES - 1 - 3 * MAX_VAULT_CIPHERTEXT) }),
    max(),
  ];
  const largest = fakeUpstream(() => page(heads));
  expect((await remoteOf(largest.request).heads()).heads.length).toBe(5);
});

test("a listing whose ciphertext passes twice the vault's limit stops", async () => {
  limit.bytes = 1000;
  try {
    const listing = (more: unknown[]) =>
      fakeUpstream(({ path }) => {
        const two = [
          head({ ciphertext: b64(500) }),
          head({ ciphertext: b64(500) }),
        ];
        return path.includes("after=")
          ? page([...two, ...more])
          : page(two, randomUUID());
      });
    // Twice the limit, across two pages, is held; one head more is not.
    expect((await remoteOf(listing([]).request).heads()).heads.length).toBe(4);
    expect(await codeOf(remoteOf(listing([head()]).request).heads())).toBe(
      "BAD_ANSWER",
    );
  } finally {
    limit.bytes = undefined;
  }
});

test("a head with a malformed id, a revision of 0, a short nonce or an oversized ciphertext is dropped and counted", async () => {
  const good = head();
  const up = fakeUpstream(() =>
    page([
      head({ id: "not-a-uuid\n1" }),
      head({ revision: 0 }),
      head({ nonce: b64(11) }),
      head({ ciphertext: b64(MAX_VAULT_CIPHERTEXT + 1) }),
      good,
    ]),
  );
  const listed = await remoteOf(up.request).heads();
  expect(listed.heads.map((h) => h.id)).toEqual([good.id]);
  expect(listed.dropped).toBe(4);
});

test("a deleted head is a mark in a listing since a time and dropped from a full one", async () => {
  const mark = { id: randomUUID(), deleted: true };
  const up = fakeUpstream(() => page([mark]));
  const remote = remoteOf(up.request);
  expect((await remote.heads(NOW)).heads).toMatchObject([
    { id: mark.id, deleted: true },
  ]);
  expect(await remote.heads()).toMatchObject({ heads: [], dropped: 0 });
});

test("each status and code the server answers is the remote's error", async () => {
  const cases: [Answer, unknown][] = [
    [{ status: 401, json: null }, "SIGNED_OUT"],
    [
      { status: 403, json: { error: { code: "NOT_A_MEMBER" } } },
      "NOT_A_MEMBER",
    ],
    [{ status: 403, json: { error: { code: "VAULT_OFF" } } }, "VAULT_OFF"],
    [{ status: 403, json: { error: { code: "ELSE" } } }, "BAD_ANSWER"],
    [{ status: 409, json: { error: { code: "PERSONAL_BUSY" } } }, "BUSY"],
    [{ status: 409, json: { error: { code: "VAULT_FULL" } } }, "VAULT_FULL"],
    [{ status: 404, json: { error: { code: "NOT_FOUND" } } }, "NOT_FOUND"],
    [{ status: 409, json: { error: { code: "constructor" } } }, "BAD_ANSWER"],
    [{ status: 500, json: null }, "BAD_ANSWER"],
    [{ status: 502, json: null }, "UNREACHABLE"],
    [{ status: 503, json: { error: { code: "VAULT_OFF" } } }, "UNREACHABLE"],
    [{ status: 504, json: null }, "UNREACHABLE"],
    [{ status: 200, json: undefined }, "BAD_ANSWER"],
  ];
  for (const [answer, code] of cases) {
    const up = fakeUpstream(() => answer);
    const sealed = { nonce: randomBytes(12), ciphertext: randomBytes(40) };
    expect(
      await codeOf(
        remoteOf(up.request).append(randomUUID(), {
          baseRevision: 1,
          ...sealed,
        }),
      ),
    ).toBe(code);
  }
  const down: RequestUpstream = () => Promise.reject(new Error("offline"));
  expect(await codeOf(remoteOf(down).state())).toBe("UNREACHABLE");
  const stale = fakeUpstream(() => ({
    status: 409,
    json: { error: { code: "STALE_REVISION" }, current: { revision: 7 } },
  }));
  const e = await remoteOf(stale.request)
    .append(randomUUID(), {
      baseRevision: 1,
      nonce: randomBytes(12),
      ciphertext: randomBytes(40),
    })
    .catch((e: unknown) => e);
  expect(e).toBeInstanceOf(RemoteStaleError);
  expect((e as RemoteStaleError).current).toBe(7);
});

test("a vault with 5,001 deleted notes opens, and a refresh that carries 5,001 deleted marks succeeds", async () => {
  const key = randomBytes(32);
  const id = randomUUID();
  const sealed = await sealNote(
    key,
    { ownerId: "u1", noteId: id, revision: 1 },
    { path: "a.md", title: "A", tags: [], body: "kept" },
  );
  const live = head({
    id,
    nonce: sealed.nonce.toString("base64"),
    ciphertext: sealed.ciphertext.toString("base64"),
  });
  const deleted = Array.from({ length: 5001 }, () =>
    head({ deleted: true, nonce: "", ciphertext: "" }),
  ).sort((a, b) => (a.id < b.id ? -1 : 1));
  // As the server pages: 500 heads a page, the cursor the last id.
  const up = fakeUpstream(({ path }) => {
    const q = new URL(`app://aios${path}`).searchParams;
    const rows = (q.has("since") ? [...deleted, live] : [live]).filter(
      (h) => h.id > (q.get("after") ?? ""),
    );
    const taken = rows.slice(0, 500);
    return page(
      taken,
      rows.length > taken.length ? (taken.at(-1)?.id ?? null) : null,
    );
  });
  const store = await openStore(remoteOf(up.request), key, "u1");
  expect(store.list().map((n) => n.title)).toEqual(["A"]);
  await store.refresh();
  expect(store.list().map((n) => n.title)).toEqual(["A"]);
  expect(up.calls.length).toBe(1 + Math.ceil(5002 / 500));
});
