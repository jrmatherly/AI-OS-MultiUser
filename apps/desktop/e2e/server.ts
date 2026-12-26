import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { FakeTurn } from "@aios/server/testing";

const DIST = join(import.meta.dirname, "../../server/dist");

// Test-only values, as apps/web/e2e/global-setup.ts gives its servers.
const ENV = {
  BETTER_AUTH_SECRETS: "1:test-only-secret-not-for-deployment-0123456789",
  PERSONAL_KEY_PEPPER: Buffer.alloc(32).toString("base64"),
};

// Same as ASSISTANT_ENV in apps/web/e2e/global-setup.ts except the control and meter ports, set per run.
const ASSISTANT_ENV = {
  ASSISTANT_PERSONAL_NOTES: "true",
  ASSISTANT_MODEL_OPERATOR: "Example Operator, e2e",
  ASSISTANT_OPENSHELL_URL: "https://openshell.invalid",
  ASSISTANT_IMAGE: "registry.invalid/aios-sandbox:e2e",
  ASSISTANT_MODEL: "e2e-model",
  ASSISTANT_IDLE_SECONDS: "600",
  ASSISTANT_APPROVAL_SECONDS: "300",
  ASSISTANT_BACKGROUND_RUNS: "2",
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

/**
 * The built server on a free port, on the PGlite folder `dir/db`, with only
 * these variables and `env` over them. With `publicPort` its public address is
 * that port's, where a front in the test forwards to `port`. With `assistant`
 * it is the assistant server of apps/web's tests, and `script` replaces its
 * model's turns.
 */
export async function startServer(
  dir: string,
  {
    publicPort,
    env,
    assistant,
  }: {
    publicPort?: number;
    env?: Record<string, string>;
    assistant?: boolean;
  } = {},
): Promise<{
  url: string;
  port: number;
  stop(): Promise<void>;
  script(turns: FakeTurn[]): Promise<void>;
}> {
  const port = await freePort();
  const modelPort = assistant ? await freePort() : 0;
  const meterPort = assistant ? await freePort() : 0;
  const own = `http://localhost:${port}`;
  const url = `http://localhost:${publicPort ?? port}`;
  const log = createWriteStream(join(dir, `server-${port}.log`), {
    flags: "a",
  });
  const child = spawn(
    process.execPath,
    [join(DIST, assistant ? "testing/e2e-assistant.js" : "main.js")],
    {
      env: {
        PATH: process.env.PATH,
        // Winsock cannot open a socket without it.
        ...(process.platform === "win32" && {
          SystemRoot: process.env.SystemRoot,
          windir: process.env.windir,
        }),
        ...ENV,
        ...(assistant && {
          ...ASSISTANT_ENV,
          E2E_MODEL_CONTROL_PORT: String(modelPort),
          ASSISTANT_METER_URL: `http://127.0.0.1:${meterPort}`,
          ASSISTANT_METER_PORT: String(meterPort),
        }),
        PORT: String(port),
        PUBLIC_URL: url,
        PGLITE_DIR: join(dir, "db"),
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  const stop = () =>
    new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      child.kill("SIGTERM");
    });
  const script = async (turns: FakeTurn[]) => {
    if (!assistant) throw new Error("started without the assistant");
    const r = await fetch(`http://127.0.0.1:${modelPort}/script`, {
      method: "POST",
      body: JSON.stringify(turns),
    });
    if (r.status !== 204) throw new Error(`script failed: ${r.status}`);
  };
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`server exited with ${child.exitCode}; see ${dir}`);
    try {
      if ((await fetch(`${own}/readyz`)).ok) return { url, port, stop, script };
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  await stop();
  throw new Error(`server at ${url} not ready in 60 s; see ${dir}`);
}
