import { constants, crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  type ImportEntry,
  ImportTooLargeError,
  InvalidArchiveError,
  planImport,
  readZip,
} from "./import.js";

const MiB = 1024 * 1024;
const file = (path: string, text = "text"): ImportEntry => ({
  path,
  bytes: strToU8(text),
});
const rejected = (entries: ImportEntry[]) => planImport(entries).rejected;
const titleOf = (text: string, path = "n.md") =>
  planImport([file(path, text)]).accepted[0]?.title;

const streamOf = (bytes: Uint8Array) => new Blob([bytes]).stream();

// One MiB of zeros as DEFLATE blocks with no final block, so copies concatenate.
const ZERO_MIB = deflateRawSync(Buffer.alloc(MiB), {
  finishFlush: constants.Z_SYNC_FLUSH,
});
// An empty final block with fixed codes.
const END = Buffer.from([0x03, 0x00]);
const zeros = (mib: number) =>
  Buffer.concat([...Array.from({ length: mib }, () => ZERO_MIB), END]);
// The CRC of `mib` MiB of zeros, without holding them.
const zerosCrc = (mib: number) =>
  Array.from({ length: mib }).reduce<number>(
    (c) => crc32(Buffer.alloc(MiB), c),
    0,
  );
// An empty stored block that is not final: five bytes that inflate to nothing.
const EMPTY_BLOCK = Buffer.from([0x00, 0x00, 0x00, 0xff, 0xff]);

type Local = { name: string; data: Uint8Array; method?: number; crc?: number };

// The CRC of what `l` inflates to, or 0 when it does not inflate.
function crcOf(l: Local): number {
  if (l.crc !== undefined) return l.crc;
  try {
    return crc32(l.method === 0 ? l.data : inflateRawSync(l.data));
  } catch {
    return 0;
  }
}

/**
 * A zip of `locals`, with central records naming them by index, so several
 * records can share one entry. The sizes stored are the compressed ones only:
 * readZip trusts no stated inflated size.
 */
function rawZip(
  locals: Local[],
  central = locals.map((l, i) => ({ name: l.name, local: i })),
): Uint8Array {
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let at = 0;
  for (const l of locals) {
    const name = Buffer.from(l.name);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(l.method ?? 8, 8);
    h.writeUInt32LE(l.data.length, 18);
    h.writeUInt16LE(name.length, 26);
    offsets.push(at);
    parts.push(h, name, Buffer.from(l.data));
    at += h.length + name.length + l.data.length;
  }
  const cd = at;
  for (const c of central) {
    const l = locals[c.local] as (typeof locals)[number];
    const name = Buffer.from(c.name);
    const r = Buffer.alloc(46);
    r.writeUInt32LE(0x02014b50, 0);
    r.writeUInt16LE(l.method ?? 8, 10);
    r.writeUInt32LE(crcOf(l), 16);
    r.writeUInt32LE(l.data.length, 20);
    r.writeUInt16LE(name.length, 28);
    r.writeUInt32LE(offsets[c.local] as number, 42);
    parts.push(r, name);
    at += r.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(at - cd, 12);
  end.writeUInt32LE(cd, 16);
  return Buffer.concat([...parts, end]);
}

/** Calls `edit` with the offset of each central directory record. */
function patchCentral(
  zip: Uint8Array,
  edit: (view: DataView, at: number) => void,
): Uint8Array {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = zip.length - 22;
  let at = view.getUint32(eocd + 16, true);
  for (let i = 0; i < view.getUint16(eocd + 10, true); i++) {
    edit(view, at);
    at +=
      46 +
      view.getUint16(at + 28, true) +
      view.getUint16(at + 30, true) +
      view.getUint16(at + 32, true);
  }
  return zip;
}

/** `copies` central records, named `n<i>.md`, that all point at one entry of `mib` MiB of zeros. */
const overlapping = (copies: number, mib: number) =>
  rawZip(
    [{ name: "n0.md", data: zeros(mib) }],
    Array.from({ length: copies }, (_, i) => ({ name: `n${i}.md`, local: 0 })),
  );

describe("planImport", () => {
  it.each([
    ["../escape.md", "traversal"],
    ["a/../../b.md", "traversal"],
    ["/etc/passwd.md", "absolute"],
    ["C:\\x.md", "absolute"],
    ["image.png", "not-markdown"],
    ["notes.txt", "not-markdown"],
    [`${"d/".repeat(18)}x.md`, "too-deep"],
    ["a//b.md", "invalid-path"],
    ["a\\b.md", "invalid-path"],
  ])("rejects %s as %s", (path, reason) => {
    expect(rejected([file(path)])).toEqual([{ path, reason }]);
  });

  it("accepts sixteen directory levels", () => {
    const path = `${"d/".repeat(16)}x.md`;
    expect(planImport([file(path)]).accepted).toEqual([
      { path, title: "x", body: "text" },
    ]);
  });

  it("rejects a symbolic link", () => {
    expect(
      rejected([
        { path: "link.md", bytes: new Uint8Array(0), isSymlink: true },
      ]),
    ).toEqual([{ path: "link.md", reason: "symlink" }]);
  });

  it("rejects a file over 1 MiB", () => {
    expect(rejected([file("big.md", "x".repeat(MiB + 1))])).toEqual([
      { path: "big.md", reason: "too-large" },
    ]);
    expect(planImport([file("max.md", "x".repeat(MiB))]).accepted).toHaveLength(
      1,
    );
  });

  it("rejects bytes that are not UTF-8", () => {
    expect(
      rejected([{ path: "bad.md", bytes: new Uint8Array([0x61, 0xff, 0x62]) }]),
    ).toEqual([{ path: "bad.md", reason: "not-utf8" }]);
  });

  it("rejects a NUL in the text and a front matter title past 1,000 characters", () => {
    expect(
      rejected([
        file("nul.md", "a\u0000b"),
        file("long.md", `---\ntitle: ${"t".repeat(1001)}\n---\n`),
      ]),
    ).toEqual([
      { path: "nul.md", reason: "invalid-text" },
      { path: "long.md", reason: "invalid-text" },
    ]);
  });

  it("truncates a heading past 1,000 characters", () => {
    expect(titleOf(`# ${"h".repeat(1200)}`)).toBe("h".repeat(1000));
  });

  it("two paths that normalize to the same NFC string are both duplicates", () => {
    expect(rejected([file("caf\u00e9.md"), file("cafe\u0301.md")])).toEqual([
      { path: "caf\u00e9.md", reason: "duplicate" },
      { path: "cafe\u0301.md", reason: "duplicate" },
    ]);
  });

  it("front matter title is used", () => {
    expect(titleOf("---\ntitle: Hello\n---\n# Other")).toBe("Hello");
  });

  it("front matter with an anchor is ignored and the heading is used", () => {
    expect(titleOf("---\ntitle: &a Hello\n---\n# Other")).toBe("Other");
  });

  it("front matter with a nested map is ignored", () => {
    expect(titleOf("---\ntitle:\n  x: 1\n---\n# Other")).toBe("Other");
  });

  it("a front matter title with a tag, or that continues on an indented line, is ignored", () => {
    expect(titleOf("---\ntitle: !t Hello\n---\n# Other")).toBe("Other");
    expect(titleOf("---\ntitle: [a, b]\n---\n# Other")).toBe("Other");
    expect(titleOf("---\ntitle: Hello\n  world\n---\n# Other")).toBe("Other");
  });

  it.each([
    ["an unclosed flow sequence", "aliases: [a,\ntitle: x]"],
    ["an unclosed flow map", "a: {b: 1,\ntitle: x}"],
    ["a quote that closes on a later line", 'title: "Hello\nworld"'],
    ["a continuation after a blank line", "title: Hello\n\n  world"],
  ])(
    "front matter with %s gives no title, and the heading is used",
    (_, fm) => {
      expect(titleOf(`---\n${fm}\n---\n# Other`)).toBe("Other");
    },
  );

  it("a front matter line it cannot read is skipped, and the title is kept", () => {
    expect(titleOf("---\ntitle: Hello\ntags:\n- a\n---\n# Other")).toBe(
      "Hello",
    );
    expect(
      titleOf(
        "---\n# a comment\naliases: [x]\nmeta:\n  title: Nested\nmy key: v\ntitle: Hello\n---\n# Other",
      ),
    ).toBe("Hello");
  });

  it("a heading's trailing spaces and tabs are not part of the title", () => {
    expect(titleOf("# Title \t \nbody")).toBe("Title");
  });

  it("a 1 MiB heading built to backtrack is planned in well under a second", () => {
    const body = `# a${" ".repeat(MiB - 5)}\u00a0`;
    expect(Buffer.byteLength(body)).toBe(MiB);
    const started = performance.now();
    const plan = planImport([file("slow.md", body)]);
    expect(performance.now() - started).toBeLessThan(500);
    expect(plan.accepted[0]?.title).toBe("a");
  });

  it("without front matter or a heading the file name is the title", () => {
    expect(titleOf("no heading", "dir/My note.md")).toBe("My note");
  });

  it("keeps the front matter in the body as written", () => {
    const text = "---\ntitle: Hello\n---\n# Other\n";
    expect(planImport([file("n.md", text)]).accepted[0]?.body).toBe(text);
  });
});

describe("readZip", () => {
  it("reads Markdown, skips directories, and returns other files without bytes", async () => {
    const zip = zipSync({
      "dir/": {},
      "dir/a.md": strToU8("# A"),
      "img.png": strToU8("png"),
      "inner.zip": zipSync({ "x.md": strToU8("x") }),
      "stored.md": [strToU8("stored"), { level: 0 }],
    });
    const entries = await readZip(streamOf(zip));
    expect(
      entries.map((e) => [e.path, Buffer.from(e.bytes).toString()]),
    ).toEqual([
      ["dir/a.md", "# A"],
      ["img.png", ""],
      ["inner.zip", ""],
      ["stored.md", "stored"],
    ]);
    expect(planImport(entries).rejected).toEqual([
      { path: "img.png", reason: "not-markdown" },
      { path: "inner.zip", reason: "not-markdown" },
    ]);
  });

  it("marks a symbolic link by its Unix mode", async () => {
    const zip = zipSync({
      "link.md": [strToU8("/etc/passwd"), { os: 3, attrs: 0o120777 << 16 }],
    });
    expect(await readZip(streamOf(zip))).toEqual([
      { path: "link.md", bytes: new Uint8Array(0), isSymlink: true },
    ]);
  });

  it("refuses an encrypted entry and a name that is not UTF-8", async () => {
    const encrypted = patchCentral(zipSync({ "a.md": strToU8("a") }), (v, at) =>
      v.setUint16(at + 8, v.getUint16(at + 8, true) | 1, true),
    );
    await expect(readZip(streamOf(encrypted))).rejects.toThrow(
      InvalidArchiveError,
    );
    const badName = patchCentral(zipSync({ "a.md": strToU8("a") }), (v, at) =>
      v.setUint8(at + 46, 0xff),
    );
    await expect(readZip(streamOf(badName))).rejects.toThrow(
      InvalidArchiveError,
    );
  });

  it("refuses bytes that are not a zip", async () => {
    await expect(readZip(streamOf(strToU8("not a zip")))).rejects.toThrow(
      InvalidArchiveError,
    );
  });

  it("more than 5,000 files is refused whole", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 5001 }, (_, i) => [`n${i}.md`, strToU8("x")]),
    );
    await expect(readZip(streamOf(zipSync(files)))).rejects.toThrow(
      ImportTooLargeError,
    );
  });

  it("a zip that inflates past 50 MiB is refused before it is fully inflated", async () => {
    // The last entry is not DEFLATE, so reading it would throw InvalidArchiveError instead.
    const zip = rawZip([
      { name: "a.md", data: zeros(40), crc: zerosCrc(40) },
      { name: "b.md", data: zeros(40), crc: zerosCrc(40) },
      { name: "c.md", data: zeros(1), method: 99 },
    ]);
    expect(zip.length).toBeLessThan(MiB);
    const before = process.memoryUsage().rss;
    await expect(readZip(streamOf(zip))).rejects.toThrow(ImportTooLargeError);
    const peakGrowth = process.resourceUsage().maxRSS * 1024 - before;
    expect(peakGrowth).toBeLessThan(100 * MiB);
  });

  it("central records that overlap one entry past the archive's length are refused", async () => {
    for (const copies of [60, 3]) {
      const zip = overlapping(copies, 1);
      expect(zip.length).toBeLessThan(MiB);
      await expect(readZip(streamOf(zip))).rejects.toThrow(InvalidArchiveError);
    }
  });

  it("two records on one stream that inflates to nothing are refused", async () => {
    const data = Buffer.concat([
      ...Array.from({ length: 200_000 }, () => EMPTY_BLOCK),
      END,
    ]);
    const one = rawZip([{ name: "a.md", data }]);
    expect(
      (await readZip(streamOf(one))).map((e) => [e.path, e.bytes.length]),
    ).toEqual([["a.md", 0]]);
    const two = rawZip(
      [{ name: "a.md", data }],
      [
        { name: "a.md", local: 0 },
        { name: "b.md", local: 0 },
      ],
    );
    await expect(readZip(streamOf(two))).rejects.toThrow(InvalidArchiveError);
  });

  it("refuses an entry whose CRC does not match its bytes", async () => {
    for (const level of [0, 6] as const) {
      const zip = zipSync({ "a.md": [strToU8("text"), { level }] });
      expect(await readZip(streamOf(zip))).toHaveLength(1);
      const bad = patchCentral(zip, (v, at) =>
        v.setUint32(at + 16, v.getUint32(at + 16, true) ^ 1, true),
      );
      await expect(readZip(streamOf(bad))).rejects.toThrow(InvalidArchiveError);
    }
  });

  it("refuses data after the final DEFLATE block", async () => {
    const data = Buffer.concat([deflateRawSync("text"), Buffer.from("junk")]);
    const zip = rawZip([{ name: "a.md", data, crc: crc32("text") }]);
    await expect(readZip(streamOf(zip))).rejects.toThrow(InvalidArchiveError);
    const clean = rawZip([{ name: "a.md", data: deflateRawSync("text") }]);
    expect(await readZip(streamOf(clean))).toHaveLength(1);
  });
});
