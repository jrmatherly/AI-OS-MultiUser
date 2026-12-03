import { expect, test } from "@playwright/test";
import { CODE, INFO, install, SHARE, type Spike } from "./escrow-steps";

// Chromium: X25519 and a non-extractable key in IndexedDB, at the web origin.

test("an X25519 key derived from bytes opens 33 bytes sealed to it", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await page.evaluate(install);
  const opened = await page.evaluate(
    ([share, info]) =>
      (globalThis as unknown as Spike).spike.derived(share, info),
    [SHARE, INFO] as const,
  );
  expect(opened).toEqual({ length: 93, plain: SHARE });
});

test("a non-extractable key kept in IndexedDB opens what was sealed to it after a reload", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await page.evaluate(install);
  const sealed = await page.evaluate(
    ([share, info, code]) =>
      (globalThis as unknown as Spike).spike.sealToStored(share, info, code),
    [SHARE, INFO, CODE] as const,
  );
  await page.reload();
  await page.evaluate(install);
  const opened = await page.evaluate(
    ([sealed, info]) =>
      (globalThis as unknown as Spike).spike.openStored(sealed, info, true),
    [sealed, INFO] as const,
  );
  expect(opened).toEqual({ extractable: false, plain: SHARE });
});
