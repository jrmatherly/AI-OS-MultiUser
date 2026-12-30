import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  statfs,
} from "node:fs/promises";
import { join } from "node:path";
import { codeOf, ownFolder, run, StepError, step } from "./step.js";

/** One version of Claude Code, and what makes a file it. */
export type Pin = {
  version: string;
  url: string;
  /** The archive's bytes. A longer body is cut off. */
  size: number;
  /** Of the archive, in base64, as npm gives it. */
  sha512: string;
  /** Of the program in it, in hex. */
  sha256: string;
  /** Who signed it, in codesign's language. */
  requirement: string;
  /** The bytes that must be free before a download. */
  space: number;
};

const VERSION = "2.1.334";

/**
 * Moves with the Agent SDK: a test holds VERSION to its `claudeCodeVersion`. To make a new one:
 * 1. Fetch `manifest.json` and `manifest.json.sig` from https://downloads.claude.ai/claude-code-releases/<version>/.
 * 2. `gpg --verify manifest.json.sig manifest.json`, with https://downloads.claude.ai/keys/claude-code.asc. The key's
 *    fingerprint must be the one on https://code.claude.com/docs/en/setup.
 * 3. `sha256` is the manifest's checksum for `darwin-arm64`.
 * 4. `sha512` is npm's `dist.integrity`, without `sha512-`, for `@anthropic-ai/claude-code-darwin-arm64@<version>`, and `size` the bytes of
 *    its archive. The program in that archive must have the `sha256` of step 3.
 */
const PIN: Pin = {
  version: VERSION,
  url: `https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-${VERSION}.tgz`,
  size: 181_686_834,
  sha512:
    "azMyWQtTR4f3I5rdlTHXu++Uj/4R0uW6hyZO/S1gD/b2EmTJAOb42wg9kD0ForO8kJJ7quGueTYv9s+sIDGUNw==",
  sha256: "99400f510692e6ff7ce1a5b816c2e88ad5ac8f67e4aac6dfca57d3ac6f6a127d",
  requirement:
    'anchor apple generic and identifier "com.anthropic.claude-code" and certificate leaf[subject.OU] = "Q6L2SF6YDW"',
  space: 1_000_000_000,
};

/** A server that sends nothing for this long has failed. */
const SILENCE_MS = 30_000;

/** `at` is what the settings page tells apart. The message is that word and a code, never a path, so the log may hold it. */
export class ProgramError extends StepError {
  override name = "ProgramError";
  constructor(
    readonly at: "download" | "space" | "check",
    code: string,
  ) {
    super(`${at} ${code}`);
  }
}

/** Electron's `net.fetch`, which follows the Mac's proxy settings. */
type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

/** Where this build's Claude Code is, or would be. */
export const pathOf = (dir: string, pin = PIN) =>
  join(dir, pin.version, "claude");

/** Whether this build's Claude Code is there. It is not checked. */
export const haveProgram = (dir: string, pin = PIN): boolean =>
  existsSync(pathOf(dir, pin));

/** The program's path, after its hash and its signature are checked again. Rejects with a ProgramError at "check". Fetches and removes nothing. */
export async function checkProgram(dir: string, pin = PIN): Promise<string> {
  await verify(pathOf(dir, pin), pin);
  return pathOf(dir, pin);
}

/** Removes every version and what a stopped download left. Rejects with a StepError. */
export async function removeProgram(dir: string): Promise<void> {
  const names = await step(
    "remove",
    readdir(dir).catch((e) => {
      if (e.code === "ENOENT") return [];
      throw e;
    }),
  );
  for (const name of names)
    if (name === "incoming" || /^\d+\.\d+\.\d+$/.test(name))
      await step("remove", rm(join(dir, name), { recursive: true }));
}

/** The path of a checked Claude Code under `dir`, downloaded when there is none. Rejects with a ProgramError, and then nothing is in place. A stop may be one at any `at`, so ask `signal`. Two calls at once break each other. */
export async function ensureProgram(
  dir: string,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
  fetch: Fetch,
  pin = PIN,
): Promise<string> {
  try {
    return await checkProgram(dir, pin);
  } catch {
    // None, or not the one that was put there.
  }
  const incoming = join(dir, "incoming");
  try {
    await ownFolder(dir);
    await removeProgram(dir);
    if ((await free(dir)) < pin.space) throw new ProgramError("space", "FREE");
    await mkdir(incoming);
    const archive = join(incoming, "claude.tgz");
    await download(archive, onProgress, signal, fetch, pin);
    await unpack(archive, incoming);
    const program = join(incoming, "package", "claude");
    await verify(program, pin);
    await chmod(program, 0o500);
    await mkdir(join(dir, pin.version));
    signal.throwIfAborted();
    await rename(program, pathOf(dir, pin));
    return pathOf(dir, pin);
  } catch (e) {
    if (e instanceof ProgramError) throw e;
    const code = codeOf(e);
    throw new ProgramError(
      /\b(ENOSPC|EDQUOT)$/.test(code) ? "space" : "download",
      code,
    );
  } finally {
    await rm(incoming, { recursive: true, force: true }).catch(() => {});
  }
}

async function free(dir: string): Promise<number> {
  const { bavail, bsize } = await statfs(dir);
  return bavail * bsize;
}

async function download(
  to: string,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
  fetch: Fetch,
  pin: Pin,
): Promise<void> {
  const silent = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(() => silent.abort(), SILENCE_MS);
  };
  const file = await open(to, "wx", 0o600);
  onProgress(0, pin.size);
  try {
    heard();
    const res = await fetch(pin.url, {
      signal: AbortSignal.any([signal, silent.signal]),
    });
    if (!res.ok || res.body === null)
      throw new ProgramError("download", `HTTP ${res.status}`);
    const hash = createHash("sha512");
    let done = 0;
    for await (const chunk of res.body) {
      heard();
      done += chunk.byteLength;
      if (done > pin.size) throw new ProgramError("check", "SIZE");
      hash.update(chunk);
      await file.appendFile(chunk);
      onProgress(done, pin.size);
    }
    if (done < pin.size) throw new ProgramError("download", "SHORT");
    if (hash.digest("base64") !== pin.sha512)
      throw new ProgramError("check", "SHA512");
  } finally {
    clearTimeout(timer);
    // Ends a body that was not read.
    silent.abort();
    await file.close();
  }
}

async function unpack(archive: string, into: string): Promise<void> {
  try {
    await run("unpack", 60_000, [
      "/usr/bin/tar",
      "-xzf",
      archive,
      "-C",
      into,
      "package/claude",
    ]);
  } catch (e) {
    // The archive's hash is right, and tar's exit says no more than that it failed. A full APFS disk still says that it
    // has some free: 11 MB of 512 (run).
    if ((await free(into)) < 100_000_000)
      throw new ProgramError("space", codeOf(e));
    throw e;
  }
}

async function verify(program: string, pin: Pin): Promise<void> {
  try {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(program)) hash.update(chunk);
    if (hash.digest("hex") !== pin.sha256)
      throw new ProgramError("check", "SHA256");
    await run("codesign", 30_000, [
      "/usr/bin/codesign",
      "--verify",
      "--strict",
      `-R=${pin.requirement}`,
      program,
    ]);
  } catch (e) {
    throw e instanceof ProgramError ? e : new ProgramError("check", codeOf(e));
  }
}
