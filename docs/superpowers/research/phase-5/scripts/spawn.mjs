import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { OpenShellClient } from "@ai-openshell/sdk";
const SANDBOX = "p1";
const client = await OpenShellClient.connect({ gateway: "http://127.0.0.1:17670" });
export function spawnInSandbox(opts) {
  console.log("spawn asked for:", opts.command, opts.args.join(" ").slice(0, 400));
  const hostEnvKeys = Object.keys(opts.env).filter((k) => /ANTHROPIC|CLAUDE/.test(k));
  console.log("host env keys the SDK would pass:", hostEnvKeys.join(",") || "(none)");

  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const proc = new EventEmitter();
  Object.assign(proc, { stdin, stdout, killed: false, exitCode: null });
  let session;
  proc.kill = () => {
    proc.killed = true;
    session?.cancel();
    return true;
  };

  // Only what the SDK needs to talk to its process. No key and no host paths.
  const environment = {
    CLAUDE_CODE_ENTRYPOINT: opts.env.CLAUDE_CODE_ENTRYPOINT ?? "sdk-ts",
    ANTHROPIC_BASE_URL: "https://llms.matherly.net",
  };
  client.sandbox
    .execInteractive(SANDBOX, ["claude", ...opts.args], {
      tty: false,
      workdir: "/sandbox",
      environment,
      noLoginShell: true,
      signal: opts.signal,
    })
    .then(async (s) => {
      session = s;
      stdin.on("data", (d) => s.write(d));
      stdin.on("end", () => s.closeInput());
      for await (const ev of s.output) {
        if (ev.type === "exit") break;
        if (ev.stream === "stdout") stdout.write(ev.data);
        else process.stderr.write(`[sandbox stderr] ${ev.data}`);
      }
      const code = await s.done.catch(() => s.exitCode ?? 1);
      stdout.end();
      proc.exitCode = code;
      proc.emit("exit", code, null);
    })
    .catch((e) => {
      console.error("exec failed:", e.message);
      stdout.end();
      proc.exitCode = 1;
      proc.emit("exit", 1, null);
    });
  return proc;
}
export { query, tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
export { z } from "zod";
