import { createHash } from "node:crypto";
import { KDF_FLOOR } from "@aios/core/kdf-params";
import { argon2id } from "hash-wasm";
import { describe, expect, test, vi } from "vitest";
import { showKey } from "../standalone/backup.js";
import {
  bindOf,
  checkValueOf,
  keyOfRecovery,
  MistypedRecoveryKeyError,
  RecoveryKeyError,
  recoveryKeyOf,
  unwrapKey,
  VAULT_KDF,
  WrongPassphraseError,
  wrapKey,
} from "./key.js";

// So a test can see that no derivation ran.
vi.mock("hash-wasm", async (original) => {
  const real = await original<typeof import("hash-wasm")>();
  return { ...real, argon2id: vi.fn(real.argon2id) };
});

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const VECTOR = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
const VECTOR_KEY =
  "000G-40R4-0M30-E209-185G-R38E-1W81-24GK-2GAH-C5RR-34D1-P70X-3RFP";
const PASSPHRASE = "violet harbour lantern 42";
const bind = bindOf("https://aios.example.com", "u1");
// More than two real Argon2id derivations: a CI runner takes longer than the default 5 s.
const SLOW = 30_000;
// Every test here may run real Argon2id at 64 MiB, which a CI runner takes seconds over.
vi.setConfig({ testTimeout: SLOW });

const seeded = (i: number) => createHash("sha256").update(`seed ${i}`).digest();

describe("the vault recovery key", () => {
  test("a recovery key is 13 groups of 4 and reads back to the same 32 bytes", () => {
    for (let i = 0; i < 50; i++) {
      const key = seeded(i);
      const text = recoveryKeyOf(key);
      expect(text).toMatch(
        /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){12}$/,
      );
      expect(keyOfRecovery(text)).toEqual(key);
    }
  });

  test("a recovery key reads back in lower case, with spaces, and with O, I and L typed for 0 and 1", () => {
    expect(VECTOR_KEY).toContain("0");
    expect(VECTOR_KEY).toContain("1");
    const typed = VECTOR_KEY.toLowerCase()
      .replaceAll("-", " ")
      .replace("0", "o")
      .replace("0", "O")
      .replace("1", "i")
      .replace("1", "L");
    expect(keyOfRecovery(typed)).toEqual(VECTOR);
    expect(keyOfRecovery(` ${VECTOR_KEY.replaceAll("-", "")} `)).toEqual(
      VECTOR,
    );
  });

  test("a recovery key of 51 characters and one with a U in it are refused", () => {
    const short = VECTOR_KEY.replaceAll("-", "").slice(0, 51);
    const withU = `U${VECTOR_KEY.slice(1)}`;
    for (const text of [short, withU]) {
      let caught: unknown;
      try {
        keyOfRecovery(text);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(RecoveryKeyError);
      const message = (caught as Error).message.toUpperCase();
      expect(message).not.toContain(short.slice(0, 8));
      expect(message).not.toContain(withU.slice(0, 4));
    }
  });

  test("a recovery key with one character changed is refused as mistyped", () => {
    const plain = VECTOR_KEY.replaceAll("-", "");
    let tried = 0;
    let mistyped = 0;
    for (let at = 0; at < plain.length; at++) {
      for (const c of ALPHABET) {
        if (c === plain[at]) continue;
        tried += 1;
        const changed = plain.slice(0, at) + c + plain.slice(at + 1);
        try {
          expect(keyOfRecovery(changed)).not.toEqual(VECTOR);
        } catch (e) {
          if (!(e instanceof MistypedRecoveryKeyError)) throw e;
          mistyped += 1;
        }
      }
    }
    expect(tried).toBe(52 * 31);
    expect(mistyped / tried).toBeGreaterThanOrEqual(0.9);
  });

  test("a standalone backup key is not read as a vault recovery key", () => {
    let refused = 0;
    for (let i = 0; i < 100; i++) {
      try {
        keyOfRecovery(showKey(seeded(i)));
      } catch (e) {
        if (
          e instanceof RecoveryKeyError ||
          e instanceof MistypedRecoveryKeyError
        ) {
          refused += 1;
        } else throw e;
      }
    }
    expect(refused).toBeGreaterThanOrEqual(90);
  });

  test("the fixed vector", () => {
    expect(recoveryKeyOf(VECTOR)).toBe(VECTOR_KEY);
    expect(checkValueOf(VECTOR, "u1").toString("hex")).toBe(
      "d1e3fd7662b1094e83d8e28934a18bf2d4964d4228522c696a3e31e138ea9ed3",
    );
  });

  test("the check value differs for another user and for another key", () => {
    const a = checkValueOf(VECTOR, "u1");
    expect(a).toHaveLength(32);
    expect(checkValueOf(VECTOR, "u2")).not.toEqual(a);
    expect(checkValueOf(seeded(1), "u1")).not.toEqual(a);
  });
});

describe("the wrap", () => {
  test("a wrapped key opens with its passphrase and bind", async () => {
    const w = await wrapKey(VECTOR, PASSPHRASE, bind);
    expect(w.v).toBe(1);
    expect(w.kdf).toEqual(VAULT_KDF);
    expect(Buffer.from(w.salt, "base64")).toHaveLength(16);
    expect(JSON.stringify(w)).not.toContain(VECTOR.toString("base64"));
    expect(await unwrapKey(w, PASSPHRASE, bind)).toEqual(VECTOR);
  });

  test("a passphrase typed in a different Unicode form opens the same wrap", async () => {
    const nfc = "Crème brûlée à la façon de Zoë";
    const w = await wrapKey(VECTOR, nfc.normalize("NFD"), bind);
    expect(await unwrapKey(w, nfc, bind)).toEqual(VECTOR);
  });

  test("a wrong passphrase is refused", async () => {
    const w = await wrapKey(VECTOR, PASSPHRASE, bind);
    await expect(unwrapKey(w, `${PASSPHRASE}!`, bind)).rejects.toThrow(
      WrongPassphraseError,
    );
  });

  test(
    "a wrap does not open under another origin or another user",
    async () => {
      const w = await wrapKey(VECTOR, PASSPHRASE, bind);
      for (const other of [
        bindOf("https://other.example.com", "u1"),
        bindOf("https://aios.example.com", "u2"),
      ]) {
        await expect(unwrapKey(w, PASSPHRASE, other)).rejects.toThrow(
          WrongPassphraseError,
        );
      }
    },
    SLOW,
  );

  test("a wrap whose stored settings are below the floor is refused before any derivation", async () => {
    const w = await wrapKey(VECTOR, PASSPHRASE, bind);
    vi.mocked(argon2id).mockClear();
    for (const field of ["memoryKiB", "iterations", "parallelism"] as const) {
      const kdf = { ...KDF_FLOOR, [field]: KDF_FLOOR[field] - 1 };
      await expect(
        unwrapKey({ ...w, kdf }, PASSPHRASE, bind),
      ).rejects.toThrow();
    }
    expect(argon2id).not.toHaveBeenCalled();
  });
});
