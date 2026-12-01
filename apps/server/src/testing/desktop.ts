import { createHash, randomBytes } from "node:crypto";
import { DESKTOP_CALLBACK, DESKTOP_ORIGIN } from "@aios/core/desktop";
import type { Kit, NonMemberUser, TestUser } from "./kit.js";

/** What the app makes before it opens the browser: a PKCE pair, a state, and the query it sends. */
export function desktopStart(): {
  verifier: string;
  challenge: string;
  state: string;
  query: string;
} {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(16).toString("base64url");
  const query = new URLSearchParams({
    client_id: "electron",
    code_challenge: challenge,
    state,
  }).toString();
  return { verifier, challenge, state, query };
}

/** An address of its own per call, so the per-address ceiling never mixes tests. */
const anyAddress = () => `10.${[...randomBytes(3)].join(".")}`;

/** The approval page's Approve: the user's cookies, from `origin` (the server's own by default). */
export async function approveDesktop(
  kit: Kit,
  user: TestUser | NonMemberUser,
  start: ReturnType<typeof desktopStart>,
  origin: string = kit.deps.config.publicUrl,
): Promise<Response> {
  const headers = new Headers({
    origin,
    "content-type": "application/json",
    [kit.deps.config.clientIpHeader]: anyAddress(),
  });
  const cookie = user.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);
  return kit.app.request(
    `${kit.deps.config.publicUrl}/api/auth/electron/transfer-user?${start.query}`,
    { method: "POST", headers, body: "{}" },
  );
}

/** The link the approval page builds and hands to the app. */
export function callbackUrl(code: string, state: string): string {
  const token = Buffer.from(
    JSON.stringify({ identifier: code, state }),
  ).toString("base64url");
  return `${DESKTOP_CALLBACK}#token=${token}`;
}

/** The app's exchange: no cookie, its own `Origin`. */
export async function exchangeDesktop(
  kit: Kit,
  start: ReturnType<typeof desktopStart>,
  code: string,
  origin: string = DESKTOP_ORIGIN,
): Promise<Response> {
  return kit.app.request(
    `${kit.deps.config.publicUrl}/api/auth/electron/token`,
    {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        [kit.deps.config.clientIpHeader]: anyAddress(),
      },
      body: JSON.stringify({
        token: code,
        state: start.state,
        code_verifier: start.verifier,
      }),
    },
  );
}
