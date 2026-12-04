import { expect, test } from "vitest";
import { checkPassphrase } from "./kdf-params.js";

const email = "Uma.Lee@example.com";

test("a 13-character passphrase is refused and a 14-character one with 6 distinct characters is accepted", () => {
  expect(checkPassphrase("abcdefabcdefa", email)).toEqual(expect.any(String));
  expect(checkPassphrase("abcdefabcdefab", email)).toBeNull();
});

test("fourteen identical characters are refused", () => {
  expect(checkPassphrase("x".repeat(14), email)).toEqual(expect.any(String));
  expect(checkPassphrase("abcdeabcdeabcd", email)).toEqual(expect.any(String));
});

test("a passphrase containing the email name is refused, in any letter case", () => {
  for (const p of [
    "my uma.lee horse battery",
    "my UMA.LEE horse battery",
    "my Uma.Lee horse battery",
  ]) {
    expect(checkPassphrase(p, email)).toEqual(expect.any(String));
  }
  expect(checkPassphrase("my uma lee horse battery", email)).toBeNull();
});

test("the email name counts only from 3 code points, and only before an @", () => {
  const p = "a jolly lee and alice walk";
  expect(checkPassphrase(p, "a@example.com")).toBeNull();
  expect(checkPassphrase(p, "jo@example.com")).toBeNull();
  expect(checkPassphrase(p, "lee@example.com")).toEqual(expect.any(String));
  expect(checkPassphrase(p, "alice")).toBeNull();
});

test("an NFD or upper-case email name still matches", () => {
  const p = "chez josé on the hill";
  expect(checkPassphrase(p, "josé@example.com".normalize("NFD"))).toEqual(
    expect.any(String),
  );
  expect(checkPassphrase(p, "JOSÉ@example.com")).toEqual(expect.any(String));
  expect(checkPassphrase(p.normalize("NFD"), "josé@example.com")).toEqual(
    expect.any(String),
  );
});
