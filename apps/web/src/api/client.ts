/** A refused request. `body` is the whole parsed error body, which may carry more than `code`, such as `committed`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type ErrorShape = {
  // Our routes answer { error: { code, message } }; Better Auth answers { code, message }.
  error?: { code?: string; message?: string };
  code?: string;
  message?: string;
};

const CHANGE_PASSWORD = "/change-password";

/**
 * One request to this server, never retried: a retried import or save could
 * apply twice. A body given as a string is sent as JSON. The response is
 * returned unread when it is OK, for a caller that wants its bytes.
 */
export async function send(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (typeof init.body === "string" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const r = await fetch(path, { ...init, headers, credentials: "same-origin" });
  if (r.ok) return r;

  const body = parse(await r.text());
  const shape = (
    typeof body === "object" && body !== null ? body : {}
  ) as ErrorShape;
  const code = shape.error?.code ?? shape.code ?? `HTTP_${r.status}`;
  const message = shape.error?.message ?? shape.message ?? r.statusText;
  if (
    code === "PASSWORD_CHANGE_REQUIRED" &&
    location.pathname !== CHANGE_PASSWORD
  ) {
    location.assign(CHANGE_PASSWORD);
  }
  throw new ApiError(r.status, code, message, body);
}

function parse(text: string): unknown {
  try {
    return text === "" ? null : JSON.parse(text);
  } catch {
    return text;
  }
}

/** `send`, with the body parsed as JSON. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  return parse(await (await send(path, init)).text()) as T;
}

/**
 * What to tell the user about a failed call. A page that was open when its
 * session ended (most often a removal) cannot sign back in, so it says so.
 */
export const errorMessage = (e: unknown) =>
  !(e instanceof ApiError)
    ? "The server could not be reached"
    : e.code === "UNAUTHENTICATED"
      ? "Your access to this organization has ended. Copy anything you typed before you leave this page."
      : e.message;

/** A JSON POST. */
export const post = <T>(path: string, data: unknown) =>
  api<T>(path, { method: "POST", body: JSON.stringify(data) });
