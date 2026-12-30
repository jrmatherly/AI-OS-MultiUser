import { execFile } from "node:child_process";
import { chmod, mkdir } from "node:fs/promises";

/** An error's code or class, which is all the log may hold of it. */
export function codeOf(e: unknown): string {
  if (e instanceof StepError) return e.message;
  const { code, cause, name, message } = e as NodeJS.ErrnoException;
  if (typeof code === "string") return code;
  // Electron's net.fetch gives its code in the message alone.
  const [, net] = /^net::(\w+)$/.exec(message) ?? [];
  if (net !== undefined) return net;
  return cause instanceof Error ? codeOf(cause) : name;
}

/** A step that failed. Its message is a fixed word and a code, never a path, so the log may hold it. */
export class StepError extends Error {
  override name = "StepError";
}

/** What `made` gives, or a StepError in place of an error whose message may name a path. */
export const step = <T>(word: string, made: Promise<T>): Promise<T> =>
  made.catch((e) => {
    throw new StepError(`${word} ${codeOf(e)}`);
  });

/** What `work` gives, or a StepError after `ms`. The work goes on. */
export function limited<T>(
  word: string,
  ms: number,
  work: Promise<T>,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new StepError(`${word} TIMEOUT`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Runs a program of macOS's own, by its full path, gives it `input` to read, and gives what it printed. After `ms` it is killed, and given up whether or not it ends. */
export const run = (
  word: string,
  ms: number,
  [file, ...args]: readonly [string, ...string[]],
  input = "",
): Promise<string> =>
  new Promise((resolve, reject) => {
    // ps writes a path's accents as escapes in any other locale, and an app opened from the Finder has none.
    const env = { LC_ALL: "en_US.UTF-8" };
    const child = execFile(file, args, { env }, (e, out) => {
      clearTimeout(timer);
      if (e) reject(new StepError(`${word} ${e.code ?? e.signal}`));
      else resolve(out);
    });
    // One that ends without reading it is told by its exit.
    child.stdin?.on("error", () => {}).end(input);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new StepError(`${word} TIMEOUT`));
    }, ms);
  });

/** Makes the assistant's folder, or closes the one that is there to other accounts. */
export async function ownFolder(dir: string): Promise<void> {
  await step("folder", mkdir(dir, { recursive: true }));
  await step("folder", chmod(dir, 0o700));
}
