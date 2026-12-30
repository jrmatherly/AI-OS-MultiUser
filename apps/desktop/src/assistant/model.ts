import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import type { AssistantModel } from "../settings.js";
import { codeOf } from "./step.js";

const MODELS = "https://api.anthropic.com/v1/models";
/** Said to the person before the assistant reads their personal notes. */
const OPERATOR =
  "It goes to Anthropic, through your own Anthropic account. Anthropic keeps text for 30 days, and for up to 2 years if it flags it.";

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Asks Anthropic for its list of models with `key`. `fetch` is Node's, which goes the meter's way and past the Mac's
 * proxy settings, so a network that the meter cannot use is found here.
 */
export async function checkKey(
  key: string,
  fetch: Fetch,
  url = MODELS,
  /** Hears why it is "unreachable", by a code. */
  failed: (code: string) => void = () => {},
): Promise<"ok" | "refused" | "unreachable"> {
  // No header can carry it, so it is no key.
  if (!/^[\x21-\x7e]+$/.test(key)) return "refused";
  try {
    const res = await fetch(url, {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      // A redirect would take the key to another address.
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    await res.body?.cancel();
    if (res.ok) return "ok";
    if (res.status === 401 || res.status === 403) return "refused";
    failed(`HTTP ${res.status}`);
    return "unreachable";
  } catch (e) {
    failed(codeOf(e));
    return "unreachable";
  }
}

/** The server's settings with the assistant on. They go in the start message, never in a process's environment. */
export const assistantEnv = (a: {
  program: string;
  /** Where the disk in memory is mounted. */
  dir: string;
  model: AssistantModel;
  key: string;
  port: number;
}): Record<string, string> => ({
  ASSISTANT_MAC_PROGRAM: a.program,
  ASSISTANT_MAC_DIR: a.dir,
  ASSISTANT_MODEL: a.model,
  ASSISTANT_MODEL_KEY: a.key,
  ASSISTANT_METER_KEY: randomBytes(32).toString("base64url"),
  ASSISTANT_METER_URL: `http://127.0.0.1:${a.port}`,
  ASSISTANT_METER_PORT: String(a.port),
  ASSISTANT_MAX_SANDBOXES: "1",
  ASSISTANT_PERSONAL_NOTES: "true",
  ASSISTANT_MODEL_OPERATOR: OPERATOR,
});

/** A port nothing listens on now. Another program may take it before the server does, and then the start fails. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await once(server.listen(0, "127.0.0.1"), "listening");
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** For tests of the app: other addresses for the download, the key check and the model, and the meter's port. A packaged build never reads the variables. */
export function testOverrides(
  packaged: boolean,
  env: NodeJS.ProcessEnv,
): {
  download?: string;
  keyCheck?: string;
  port?: number;
  /** Beside `assistantEnv`: where the meter sends a question, and the certificate it trusts there. */
  server?: Record<string, string>;
} {
  if (packaged) return {};
  const {
    AIOS_TEST_DOWNLOAD: download,
    AIOS_TEST_KEY_CHECK: keyCheck,
    AIOS_TEST_METER_PORT: port,
    AIOS_TEST_MODEL_URL: url,
    AIOS_TEST_MODEL_CA: ca,
  } = env;
  return {
    ...(download !== undefined && { download }),
    ...(keyCheck !== undefined && { keyCheck }),
    ...(port !== undefined && { port: Number(port) }),
    ...(url !== undefined &&
      ca !== undefined && {
        server: { ASSISTANT_MODEL_BASE_URL: url, ASSISTANT_MODEL_CA: ca },
      }),
  };
}
