import { crc32, createInflateRaw } from "node:zlib";
import type { Tx } from "../db/tx.js";
import {
  type DekSource,
  MAX_BODY_BYTES,
  normalizePath,
  type PathCache,
  saveByPath,
} from "../notes/repo.js";
import type { Actor } from "../policy/actor.js";
import type { Target } from "../policy/policy.js";

export const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
export const MAX_IMPORT_FILES = 5000;
const MAX_DEPTH = 16;
// The note routes' cap on a title.
const MAX_TITLE = 1000;

export type ImportEntry = {
  path: string;
  bytes: Uint8Array;
  isSymlink?: boolean;
};

export type ImportPlan = {
  accepted: { path: string; title: string; body: string }[];
  rejected: {
    path: string;
    reason:
      | "traversal"
      | "absolute"
      | "symlink"
      | "too-deep"
      | "too-large"
      | "not-markdown"
      | "not-utf8"
      | "duplicate"
      | "invalid-path"
      | "invalid-text";
  }[];
};

type Reason = ImportPlan["rejected"][number]["reason"];

/** The archive, or its Markdown inflated, passes 50 MiB, or it holds more than 5,000 files. */
export class ImportTooLargeError extends Error {
  constructor() {
    super("An import is at most 50 MiB inflated and 5,000 files");
  }
}

/** Not a zip this server reads: malformed, ZIP64, encrypted, or a name that is not UTF-8. */
export class InvalidArchiveError extends Error {
  constructor() {
    super(
      "The file is not a zip archive this server can read. Encrypted archives are refused.",
    );
  }
}

/** The path's own reason, or the normalized path. */
function checkPath(path: string): Reason | { path: string } {
  if (/^([\\/]|[A-Za-z]:)/.test(path)) return "absolute";
  const names = path.split(/[\\/]/);
  if (names.includes("..")) return "traversal";
  if (!path.endsWith(".md")) return "not-markdown";
  if (names.length - 1 > MAX_DEPTH) return "too-deep";
  try {
    return { path: normalizePath(path) };
  } catch {
    return "invalid-path";
  }
}

/** The lines between a leading `---` and the next `---`, and the text after. */
function splitFrontMatter(body: string): { block?: string[]; rest: string } {
  const lines = body.split(/\r?\n/);
  if (lines[0]?.trimEnd() !== "---") return { rest: body };
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
  if (end < 0) return { rest: body };
  return { block: lines.slice(1, end), rest: lines.slice(end + 1).join("\n") };
}

/**
 * `title` from a `title: scalar` line. Every other line is skipped, and so is
 * a title whose value starts an anchor, alias, tag, block scalar or flow
 * collection, opens a quote it does not close, or continues on the next
 * indented line past any blank ones. A flow collection a line leaves open
 * voids the block. Matching outer quotes are dropped; nothing is unescaped.
 */
function frontMatterTitle(block: string[]): string | undefined {
  let title: string | undefined;
  // The last title line's value, until the next line that is not blank shows it does not continue.
  let pending: string | undefined;
  for (const line of block) {
    if (/^[ \t]*$/.test(line)) continue;
    // An open flow runs on to later lines, so a `title:` among them is not a key.
    if (
      /^(?:[^:#]*:|[ \t]*-)[ \t]+[[{]/.test(line) &&
      !/[\]}]$/.test(line.trimEnd())
    ) {
      return undefined;
    }
    if (/^[ \t]/.test(line)) {
      pending = undefined;
      continue;
    }
    title = pending ?? title;
    pending = undefined;
    const v = /^title:[ \t]+(\S(?:.*\S)?)[ \t]*$/.exec(line)?.[1];
    if (v === undefined || /^[&*!|>[{]/.test(v)) continue;
    const quoted = /^(".*"|'.*')$/.test(v);
    if (/^["']/.test(v) && !quoted) continue;
    pending = quoted ? v.slice(1, -1) : v;
  }
  return pending ?? title;
}

// A UTF-16 cut that does not split a surrogate pair.
const truncate = (s: string) =>
  s.length <= MAX_TITLE
    ? s
    : s.slice(
        0,
        (s.codePointAt(MAX_TITLE - 1) ?? 0) > 0xffff
          ? MAX_TITLE - 1
          : MAX_TITLE,
      );

/**
 * The title an import gives `body` at `path`: the front matter title, else the
 * first `#` heading, else the file name without `.md`. A heading or file name
 * past 1,000 characters is truncated; a front matter title past it is
 * undefined, and the file is refused.
 */
export function titleOf(path: string, body: string): string | undefined {
  const { block, rest } = splitFrontMatter(body);
  const explicit = block && frontMatterTitle(block);
  if (explicit !== undefined) {
    return explicit.length > MAX_TITLE ? undefined : explicit;
  }
  // No lazy capture and no trailing-space pattern: either backtracks quadratically on a long line.
  const heading = /^#[ \t]+(\S.*)$/m.exec(rest)?.[1]?.trimEnd();
  return truncate(heading ?? (path.split("/").pop() as string).slice(0, -3));
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * Sorts entries into notes to save and refusals, by the repository's own path,
 * size and text rules, so nothing accepted fails when saved. Two entries that
 * normalize to one path are both refused. A front matter block stays in the
 * body as written.
 */
export function planImport(entries: ImportEntry[]): ImportPlan {
  const rejected: ImportPlan["rejected"] = [];
  const byPath = new Map<string, ImportEntry[]>();
  for (const entry of entries) {
    const checked = entry.isSymlink ? "symlink" : checkPath(entry.path);
    if (typeof checked === "string") {
      rejected.push({ path: entry.path, reason: checked });
    } else {
      byPath.set(checked.path, [...(byPath.get(checked.path) ?? []), entry]);
    }
  }
  const accepted: ImportPlan["accepted"] = [];
  for (const [path, group] of byPath) {
    const reject = (reason: Reason) => {
      for (const e of group) rejected.push({ path: e.path, reason });
    };
    const entry = group[0] as ImportEntry;
    if (group.length > 1) {
      reject("duplicate");
      continue;
    }
    if (entry.bytes.length > MAX_BODY_BYTES) {
      reject("too-large");
      continue;
    }
    let body: string;
    try {
      body = utf8.decode(entry.bytes);
    } catch {
      reject("not-utf8");
      continue;
    }
    const title = titleOf(path, body);
    if (title === undefined || body.includes("\u0000")) {
      reject("invalid-text");
      continue;
    }
    accepted.push({ path, title, body });
  }
  return { accepted, rejected };
}

async function collect(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_IMPORT_BYTES) throw new ImportTooLargeError();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/**
 * The archive's file entries, read from its central directory. Directories are
 * skipped, a symbolic link (by the Unix mode in its external attributes) comes
 * back with no bytes, and so does a file that is not `.md`, which is never
 * inflated. Markdown is inflated as a stream and every byte produced
 * counts. Records whose data overlap past the archive's length, a CRC that
 * does not match, and data after the final DEFLATE block are InvalidArchiveError.
 * Throws ImportTooLargeError past 50 MiB or 5,000 files, before inflating
 * further. A file's bytes stop one past 1 MiB, which is enough to refuse it.
 */
export async function readZip(
  stream: ReadableStream<Uint8Array>,
): Promise<ImportEntry[]> {
  const zip = await collect(stream);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const need = (at: number, length: number) => {
    if (at < 0 || at + length > zip.length) throw new InvalidArchiveError();
  };
  const u16 = (at: number) => {
    need(at, 2);
    return view.getUint16(at, true);
  };
  const u32 = (at: number) => {
    need(at, 4);
    return view.getUint32(at, true);
  };

  let eocd = -1;
  for (
    let i = zip.length - 22;
    i >= Math.max(0, zip.length - 22 - 0xffff);
    i--
  ) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new InvalidArchiveError();
  const count = u16(eocd + 10);
  let at = u32(eocd + 16);
  // ZIP64: no archive within the caps needs it.
  if (count === 0xffff || at === 0xffffffff) throw new InvalidArchiveError();

  const files: {
    name: string;
    method: number;
    crc: number;
    size: number;
    offset: number;
    link: boolean;
  }[] = [];
  for (let i = 0; i < count; i++) {
    if (u32(at) !== 0x02014b50) throw new InvalidArchiveError();
    const nameLength = u16(at + 28);
    need(at + 46, nameLength);
    let name: string;
    try {
      name = utf8.decode(zip.subarray(at + 46, at + 46 + nameLength));
    } catch {
      throw new InvalidArchiveError();
    }
    const entry = {
      name,
      method: u16(at + 10),
      crc: u32(at + 16),
      size: u32(at + 20),
      offset: u32(at + 42),
      link: ((u32(at + 38) >>> 16) & S_IFMT) === S_IFLNK,
    };
    if (u16(at + 8) & 1) throw new InvalidArchiveError();
    at += 46 + nameLength + u16(at + 30) + u16(at + 32);
    if (name.endsWith("/")) continue;
    if (files.push(entry) > MAX_IMPORT_FILES) throw new ImportTooLargeError();
  }

  let inflated = 0;
  // Disjoint entries read at most the archive's length, so more means overlapping records.
  let consumed = 0;
  const entries: ImportEntry[] = [];
  for (const f of files) {
    if (f.link || !f.name.endsWith(".md")) {
      entries.push({
        path: f.name,
        bytes: new Uint8Array(0),
        ...(f.link && { isSymlink: true }),
      });
      continue;
    }
    consumed += f.size;
    if (consumed > zip.length) throw new InvalidArchiveError();
    if (u32(f.offset) !== 0x04034b50) throw new InvalidArchiveError();
    const start = f.offset + 30 + u16(f.offset + 26) + u16(f.offset + 28);
    need(start, f.size);
    const data = zip.subarray(start, start + f.size);
    const kept: Uint8Array[] = [];
    let keptSize = 0;
    let crc = 0;
    const take = (chunk: Uint8Array) => {
      inflated += chunk.length;
      if (inflated > MAX_IMPORT_BYTES) throw new ImportTooLargeError();
      crc = crc32(chunk, crc);
      const room = MAX_BODY_BYTES + 1 - keptSize;
      if (room > 0) {
        kept.push(chunk.subarray(0, room));
        keptSize += Math.min(room, chunk.length);
      }
    };
    if (f.method === 0) {
      take(data);
    } else if (f.method === 8) {
      // node:zlib, not fflate: on a 50 MiB bomb fflate's Inflate peaked at 77 MiB of garbage, this at 9.
      const inflater = createInflateRaw();
      inflater.end(data);
      try {
        for await (const chunk of inflater) take(chunk);
      } catch (e) {
        throw e instanceof ImportTooLargeError ? e : new InvalidArchiveError();
      } finally {
        inflater.destroy();
      }
      // zlib stops at the final block and counts only the input it read.
      if (inflater.bytesWritten !== data.length) {
        throw new InvalidArchiveError();
      }
    } else {
      throw new InvalidArchiveError();
    }
    if (crc !== f.crc) throw new InvalidArchiveError();
    entries.push({ path: f.name, bytes: Buffer.concat(kept, keptSize) });
  }
  return entries;
}

/** Saves one batch of a plan's accepted notes through the repository. Pass one `paths` to every batch of an import. */
export function runImport(
  trx: Tx,
  actor: Actor,
  target: Target,
  plan: ImportPlan,
  dek?: DekSource,
  paths?: PathCache,
): Promise<{ created: number; revised: number }> {
  return saveByPath(trx, actor, target, plan.accepted, dek, paths);
}
