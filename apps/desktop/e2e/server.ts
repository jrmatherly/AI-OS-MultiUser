import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const MAIN_JS = join(import.meta.dirname, "../../server/dist/main.js");

// Test-only values, as apps/web/e2e/global-setup.ts gives its servers.
const ENV = {
  BETTER_AUTH_SECRETS: "1:test-only-secret-not-for-deployment-0123456789",
  PERSONAL_KEY_PEPPER: Buffer.alloc(32).toString("base64"),
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

/** The built server on a free port, on the PGlite folder `dir/db`, with only these variables. */
export async function startServer(
  dir: string,
): Promise<{ url: string; stop(): Promise<void> }> {
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const log = createWriteStream(join(dir, `server-${port}.log`), {
    flags: "a",
  });
  const child = spawn(process.execPath, [MAIN_JS], {
    env: {
      PATH: process.env.PATH,
      ...ENV,
      PORT: String(port),
      PUBLIC_URL: url,
      PGLITE_DIR: join(dir, "db"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  const stop = () =>
    new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      child.kill("SIGTERM");
    });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`server exited with ${child.exitCode}; see ${dir}`);
    try {
      if ((await fetch(`${url}/readyz`)).ok) return { url, stop };
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  await stop();
  throw new Error(`server at ${url} not ready in 60 s; see ${dir}`);
}
