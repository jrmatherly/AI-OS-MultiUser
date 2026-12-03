import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import {
  CODE,
  INFO,
  install,
  SHARE,
  type Spike,
} from "../../web/e2e/escrow-steps.js";
import { chooseStandalone, launch, windowAt } from "./app.js";

// The desktop window at app://aios: X25519, and a non-extractable key in
// IndexedDB that outlives a reload but not a restart: the window's session is
// in memory. A request lasts 7 days, so its code derives the key again.

test.describe.configure({ mode: "serial" });

let dir: string;
let app: ElectronApplication | undefined;
let page: Page;
let sealed: number[];

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "aios-e2e-escrow-"));
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

test("an X25519 key derived from bytes opens 33 bytes sealed to it", async () => {
  app = await launch(join(dir, "user-data"));
  page = await chooseStandalone(app);
  await page.evaluate(install);
  const opened = await page.evaluate(
    ([share, info]) =>
      (globalThis as unknown as Spike).spike.derived(share, info),
    [SHARE, INFO] as const,
  );
  expect(opened).toEqual({ length: 93, plain: SHARE });
});

test("a non-extractable key kept in IndexedDB opens what was sealed to it after a reload", async () => {
  sealed = await page.evaluate(
    ([share, info, code]) =>
      (globalThis as unknown as Spike).spike.sealToStored(share, info, code),
    [SHARE, INFO, CODE] as const,
  );
  await page.reload();
  await page.evaluate(install);
  const opened = await page.evaluate(
    ([sealed, info]) =>
      (globalThis as unknown as Spike).spike.openStored(sealed, info, false),
    [sealed, INFO] as const,
  );
  expect(opened).toEqual({ extractable: false, plain: SHARE });
});

test("after a quit and a restart the store is empty, and the key derived again from the code opens it", async () => {
  await app?.close();
  app = await launch(join(dir, "user-data"));
  page = await windowAt(app, "app://aios");
  await page.evaluate(install);
  const opened = await page.evaluate(
    ([sealed, info, code]) =>
      (globalThis as unknown as Spike).spike.openFromCode(sealed, info, code),
    [sealed, INFO, CODE] as const,
  );
  expect(opened).toEqual({ stored: false, plain: SHARE });
});
