import { ApiError, post } from "../api/client";

const MAX_TRIES = 20;

/** Where the `n`th save of an answer in a conversation called `title` goes on `day` (`yyyy-mm-dd`). */
export function savePath(title: string, day: string, n: number): string {
  const slug =
    Array.from(title)
      .slice(0, 40)
      .join("")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "") || "answer";
  return `assistant/${day}-${slug}${n === 1 ? "" : `-${n}`}.md`;
}

const today = () => {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

/** Saves `body` as a personal note under the first free path. */
export async function saveAnswer(
  title: string,
  body: string,
): Promise<{ path: string } | "locked" | "signedOut" | "failed"> {
  const day = today();
  for (let n = 1; n <= MAX_TRIES; n++) {
    const path = savePath(title, day, n);
    try {
      await post("/api/notes", { scope: "personal", path, title, body });
      return { path };
    } catch (e) {
      if (!(e instanceof ApiError)) return "failed";
      if (e.status === 409 && e.code === "PATH_TAKEN") continue;
      if (e.code === "UNAUTHENTICATED") return "signedOut";
      if (
        e.status === 423 ||
        (e.status === 409 && e.code === "PERSONAL_NOT_CONFIGURED")
      )
        return "locked";
      return "failed";
    }
  }
  return "failed";
}
