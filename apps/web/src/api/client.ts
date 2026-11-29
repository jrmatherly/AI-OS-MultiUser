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
 * apply twice. A body given as a string is sent as JSON.
 */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === "string" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const r = await fetch(path, { ...init, headers, credentials: "same-origin" });
  const text = await r.text();
  let body: unknown = null;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    body = text;
  }
  if (r.ok) return body as T;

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

/** What to tell the user about a failed call. */
export const errorMessage = (e: unknown) =>
  e instanceof ApiError ? e.message : "The server could not be reached";

/** A JSON POST. */
export const post = <T>(path: string, data: unknown) =>
  api<T>(path, { method: "POST", body: JSON.stringify(data) });
