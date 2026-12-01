/** The hosts that are this computer, where plain http is allowed. */
export const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const ADDRESS_ERRORS = {
  NOT_A_URL:
    "That is not a web address. Type the address your organization gave you, such as notes.example.com.",
  NOT_HTTPS:
    "AIOS connects to a server only over https. Type the address that starts with https://.",
} as const;

/** The server's origin from what the person typed: https on any host, http only on this computer. */
export function parseAddress(
  typed: string,
): { origin: string } | { error: keyof typeof ADDRESS_ERRORS } {
  const text = typed.trim();
  const url = URL.parse(
    /^[a-z][\w+.-]*:\/\//i.test(text) ? text : `https://${text}`,
  );
  if (url === null || url.hostname === "") return { error: "NOT_A_URL" };
  if (
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOOPBACK.has(url.hostname))
  )
    return { origin: url.origin };
  return { error: "NOT_HTTPS" };
}

/** Whether `origin` answers as an AIOS server does. */
export async function probe(
  origin: string,
  fetchFn: typeof fetch,
): Promise<"ok" | "unreachable" | "not-aios"> {
  const get = (path: string) =>
    fetchFn(`${origin}${path}`, { signal: AbortSignal.timeout(15_000) });
  let ready: Response;
  let options: Response;
  try {
    [ready, options] = await Promise.all([
      get("/readyz"),
      get("/api/sign-in-options"),
    ]);
  } catch {
    return "unreachable";
  }
  void ready.body?.cancel();
  if (ready.status !== 200 || options.status !== 200) return "not-aios";
  const body = (await options.json().catch(() => null)) as {
    providers?: unknown;
  } | null;
  return Array.isArray(body?.providers) ? "ok" : "not-aios";
}

export function probeMessage(
  result: "unreachable" | "not-aios",
  origin: string,
): string {
  const { host } = new URL(origin);
  return result === "unreachable"
    ? `The server at ${host} did not answer.`
    : `${host} answered, but it is not an AIOS server.`;
}
