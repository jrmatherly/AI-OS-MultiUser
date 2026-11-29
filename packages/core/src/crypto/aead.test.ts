import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import {
  DecryptError,
  type NoteAad,
  openNote,
  type PersonalPayload,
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

it("a DecryptError says only that decryption failed", async () => {
  const sealed = await sealNote(dek, aad, payload);
  const e = await openNote(randomBytes(32), aad, sealed).catch((x) => x);
  expect(e).toBeInstanceOf(DecryptError);
  expect(e.message).toBe("Decryption failed");
  expect(e.cause).toBeUndefined();
});
