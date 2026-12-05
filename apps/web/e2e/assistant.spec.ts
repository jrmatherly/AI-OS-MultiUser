import { expect, test } from "./fixtures";

/** The events of a finished turn: each block's `event:` name and parsed `data:`. */
const events = (body: string) =>
  body
    .split("\n\n")
    .filter((block) => /^data:/m.test(block))
    .map((block) => {
      const field = (name: string) =>
        block
          .split("\n")
          .find((line) => line.startsWith(`${name}:`))
          ?.slice(name.length + 1)
          .trim() ?? "";
      return { event: field("event"), data: JSON.parse(field("data")) };
    });

test("the scripted model answers through the server @assistant", async ({
  page,
  baseURL,
  signInAs,
  script,
  offered,
}) => {
  await signInAs(page, "alice");
  await script([{ text: "hello" }]);
  const turn = await page.request.post("/api/assistant/turns", {
    data: { prompt: "Say hello" },
    headers: { origin: baseURL ?? "" },
  });
  expect(turn.status()).toBe(200);
  const { chat } = (await turn.json()) as { chat: string };
  // The stream ends with the turn.
  const r = await page.request.get(
    `/api/assistant/chats/${chat}/events?after=0`,
  );
  expect(r.status()).toBe(200);
  expect(events(await r.text())).toContainEqual({
    event: "text",
    data: expect.objectContaining({ type: "text", text: "hello" }),
  });
  const tools = await offered();
  expect(tools).toHaveLength(1);
  expect(tools[0]?.sort()).toEqual([
    "DeferredToolPlaceholder",
    "mcp__notes__create_note",
    "mcp__notes__list_notes",
    "mcp__notes__read_note",
    "mcp__notes__search_notes",
    "mcp__notes__update_note",
  ]);
});
