import { execFileSync } from "node:child_process";
import {
  chmodSync,
  constants,
  copyFileSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import type { ElectronApplication } from "@playwright/test";
import { pathOf } from "../src/assistant/program.js";
import { APP_DIR, appListeners } from "./app.js";

export const KEY = "sk-ant-e2e-0123456789";

/** Puts Claude Code where the app on `folder` keeps it, and gives its path. */
export function placeClaude(folder: string): string {
  // The Agent SDK's own copy is the same file as the pinned one, so nothing is downloaded.
  const server = join(APP_DIR, "..", "server");
  const sdk = createRequire(
    createRequire(join(server, "package.json")).resolve(
      "@anthropic-ai/claude-agent-sdk",
    ),
  );
  const claude = pathOf(join(folder, "assistant"));
  mkdirSync(dirname(claude), { recursive: true });
  copyFileSync(
    sdk.resolve("@anthropic-ai/claude-agent-sdk-darwin-arm64/claude"),
    claude,
    constants.COPYFILE_FICLONE,
  );
  chmodSync(claude, 0o500);
  return claude;
}

/** Stands in for Anthropic's list of models and for the download, so that every app started until `close` asks neither. */
export async function fakeAnthropic(
  answer: RequestListener = (req, res) => {
    res.writeHead(req.headers["x-api-key"] === KEY ? 200 : 401).end("{}");
  },
): Promise<{ close(): void }> {
  const server = createServer(answer);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  process.env.AIOS_TEST_KEY_CHECK = `http://127.0.0.1:${port}/v1/models`;
  process.env.AIOS_TEST_DOWNLOAD = `http://127.0.0.1:${port}/none.tgz`;
  return {
    close() {
      server.closeAllConnections();
      server.close();
      delete process.env.AIOS_TEST_KEY_CHECK;
      delete process.env.AIOS_TEST_DOWNLOAD;
    },
  };
}

/** The addresses the app listens on. */
export const listeningOn = async (a: ElectronApplication, folder: string) =>
  (await appListeners(a, folder)).map((line) =>
    line.replace(/^.*TCP (\S+) \(LISTEN\)$/, "$1"),
  );

/** How many disks in memory are mounted for the app on `folder`. */
export const disksOf = (folder: string) =>
  execFileSync("/sbin/mount", { encoding: "utf8" })
    .split("\n")
    .filter((line) =>
      line.includes(` on ${join(folder, "assistant", "memory")} (`),
    ).length;

/** The process ids of Claude Code that the app on `folder` started. */
export const claudesOf = (folder: string) => {
  const claude = pathOf(join(folder, "assistant"));
  return execFileSync("/bin/ps", ["-axww", "-o", "pid=,comm="], {
    encoding: "utf8",
  })
    .split("\n")
    .flatMap((line) => {
      const [, pid, comm] = /^\s*(\d+) (.*)$/.exec(line) ?? [];
      return comm === claude ? [Number(pid)] : [];
    });
};

/** How often the app on `folder` asked to be started again. `start` in connect-helpers.ts writes it down. */
export const relaunched = (folder: string) => {
  try {
    return readFileSync(join(folder, "relaunched"), "utf8").length;
  } catch {
    return 0;
  }
};
