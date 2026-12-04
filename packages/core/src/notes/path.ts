export class InvalidPathError extends Error {
  constructor() {
    super(
      "A path is at most 1024 bytes of names joined by /, ends in .md, and has no backslash, no NUL, no .. and no empty or . name",
    );
  }
}

export const MAX_PATH_BYTES = 1024;

/** The path as stored: NFC, or InvalidPathError. */
export function normalizePath(raw: string): string {
  const path = raw.normalize("NFC");
  const names = path.split("/");
  if (
    !path.endsWith(".md") ||
    Buffer.byteLength(path, "utf8") > MAX_PATH_BYTES ||
    path.includes("..") ||
    path.includes("\\") ||
    path.includes("\u0000") ||
    names.some((n) => n === "" || n === ".")
  ) {
    throw new InvalidPathError();
  }
  return path;
}
