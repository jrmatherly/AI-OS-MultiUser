import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import {
  DecryptError,
  type NoteAad,
  openNote,
  type PersonalPayload,
  seal,
  sealNote,
} from "./aead.js";

const dek = randomBytes(32);
const aad: NoteAad = { ownerId: "alice", noteId: "n-1", revision: 3 };
const payload: PersonalPayload = {
  path: "journal/today.md",
  title: "Today",
  tags: ["home", "draft"],
  body: "Private ✓",
};

it("a sealed note opens with the same key and associated data", async () => {
  expect(await openNote(dek, aad, await sealNote(dek, aad, payload))).toEqual(
    payload,
  );
});

it("a ciphertext moved to another note fails to open", async () => {
  const sealed = await sealNote(dek, aad, payload);
  await expect(
    openNote(dek, { ...aad, noteId: "n-2" }, sealed),
  ).rejects.toBeInstanceOf(DecryptError);
});

it("a ciphertext replayed at another revision fails to open", async () => {
  const sealed = await sealNote(dek, aad, payload);
  await expect(
    openNote(dek, { ...aad, revision: 2 }, sealed),
  ).rejects.toBeInstanceOf(DecryptError);
});

it("another owner's id in the associated data fails to open", async () => {
  const sealed = await sealNote(dek, aad, payload);
  await expect(
    openNote(dek, { ...aad, ownerId: "bob" }, sealed),
  ).rejects.toBeInstanceOf(DecryptError);
});

it("another key fails to open it", async () => {
  const sealed = await sealNote(dek, aad, payload);
  await expect(openNote(randomBytes(32), aad, sealed)).rejects.toBeInstanceOf(
    DecryptError,
  );
});

it("two seals of the same payload have different nonces", async () => {
  const a = await sealNote(dek, aad, payload);
  const b = await sealNote(dek, aad, payload);
  expect([a.nonce.length, b.nonce.length]).toEqual([12, 12]);
  expect(a.nonce.equals(b.nonce)).toBe(false);
  // The ciphertext is the JSON payload's length plus the 16-byte tag.
  expect(a.ciphertext.length).toBe(
    Buffer.byteLength(JSON.stringify(payload)) + 16,
  );
});

it("an id with a newline is refused, so two triples never share associated data", async () => {
  for (const bad of [
    { ...aad, ownerId: "alice\nn-1" },
    { ...aad, noteId: "n-1\n3" },
  ]) {
    await expect(sealNote(dek, bad, payload)).rejects.toThrow(/newline/);
    await expect(
      openNote(dek, bad, await sealNote(dek, aad, payload)),
    ).rejects.toThrow(/newline/);
  }
});

it("a key that is not 32 bytes is refused", async () => {
  await expect(sealNote(randomBytes(16), aad, payload)).rejects.toThrow(
    /32 bytes/,
  );
});

it("associated data with a revision that is not a positive integer, or an empty or malformed id, is refused", async () => {
  const good = await sealNote(dek, aad, payload);
  for (const [bad, message] of [
    [{ ...aad, revision: 3.5 }, /revision must be a positive integer/],
    [{ ...aad, revision: Number.NaN }, /revision must be a positive integer/],
    [{ ...aad, revision: 0 }, /revision must be a positive integer/],
    [{ ...aad, revision: 2 ** 53 }, /revision must be a positive integer/],
    [{ ...aad, ownerId: "\uD800" }, /well-formed/],
    [{ ...aad, noteId: "n-\uDC00" }, /well-formed/],
    [{ ...aad, ownerId: "" }, /non-empty/],
    [{ ...aad, noteId: "" }, /non-empty/],
  ] as const) {
    await expect(sealNote(dek, bad, payload)).rejects.toThrow(RangeError);
    await expect(sealNote(dek, bad, payload)).rejects.toThrow(message);
    await expect(openNote(dek, bad, good)).rejects.toThrow(message);
  }
});

it("a decrypted value that is not a note payload is a DecryptError that carries none of it", async () => {
  const bytes = Buffer.from("alice\nn-1\n3", "utf8");
  for (const plain of [
    "SECRET-PLAINTEXT not json",
    "42",
    JSON.stringify({ ...payload, tags: ["ok", 7] }),
    JSON.stringify({ path: "p", title: "t", body: "SECRET" }),
    "null",
    "[]",
  ]) {
    const sealed = await seal(dek, Buffer.from(plain, "utf8"), bytes);
    const e = await openNote(dek, aad, sealed).catch((x) => x);
    expect(e).toBeInstanceOf(DecryptError);
    expect(e.message).toBe("Decryption failed");
    expect(e.cause).toBeUndefined();
    expect(String(e.stack)).not.toContain("SECRET");
  }
});

it("a DecryptError says only that decryption failed", async () => {
  const sealed = await sealNote(dek, aad, payload);
  const e = await openNote(randomBytes(32), aad, sealed).catch((x) => x);
  expect(e).toBeInstanceOf(DecryptError);
  expect(e.message).toBe("Decryption failed");
  expect(e.cause).toBeUndefined();
});
