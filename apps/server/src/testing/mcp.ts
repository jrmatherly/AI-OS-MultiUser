import type { Kit } from "./kit.js";

/** POST /mcp as a 2025-protocol client would: a bearer token, no cookie, no Origin. */
export async function postMcp(
  kit: Kit,
  accessToken: string | null,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return kit.app.request(`${kit.deps.config.publicUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(accessToken !== null && { authorization: `Bearer ${accessToken}` }),
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

// The legacy transport answers as an event stream with one `data:` line.
const dataOf = (raw: string) => raw.match(/^data: (.*)$/m)?.[1] ?? raw;

/** One JSON-RPC call of any method: the status, the result if any, and the parsed body. */
export async function rpc<T>(
  kit: Kit,
  accessToken: string | null,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; result: T | undefined; body: unknown }> {
  const r = await postMcp(kit, accessToken, {
    jsonrpc: "2.0",
    id: 1,
    method,
    params,
  });
  const raw = await r.text();
  let body: unknown;
  try {
    body = JSON.parse(dataOf(raw));
  } catch {
    body = raw;
  }
  return {
    status: r.status,
    result: (body as { result?: T } | undefined)?.result,
    body,
  };
}

export const toolCall = (
  id: number,
  name: string,
  args: Record<string, unknown>,
) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

/**
 * One `tools/call`. A tool's result gives `isError`, `structuredContent` and
 * the first text block; any other answer (a refusal before the tool) is an
 * error whose `structured` is the parsed body.
 */
export async function callTool(
  kit: Kit,
  accessToken: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{
  status: number;
  isError: boolean;
  structured: unknown;
  text: string;
}> {
  const r = await postMcp(kit, accessToken, toolCall(1, name, args));
  const raw = await r.text();
  const data = dataOf(raw);
  let body: unknown;
  try {
    body = JSON.parse(data);
  } catch {
    return {
      status: r.status,
      isError: true,
      structured: undefined,
      text: raw,
    };
  }
  const result = (body as { result?: Record<string, unknown> }).result;
  if (result === undefined) {
    return { status: r.status, isError: true, structured: body, text: raw };
  }
  const content = result.content as { text?: string }[] | undefined;
  return {
    status: r.status,
    isError: result.isError === true,
    structured: result.structuredContent,
    text: content?.[0]?.text ?? "",
  };
}
