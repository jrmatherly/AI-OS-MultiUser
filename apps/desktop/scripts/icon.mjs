// Renders build/icon.svg to build/icon.png (1024 px, clear corners). electron-builder makes the .icns and .ico from that PNG.
// Usage: node scripts/icon.mjs   (needs Playwright's Chromium: pnpm exec playwright install chromium)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const build = join(import.meta.dirname, "..", "build");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
await page.setContent(
  `<style>html,body{margin:0;background:transparent}svg{display:block}</style>${readFileSync(join(build, "icon.svg"), "utf8")}`,
);
await page.screenshot({ path: join(build, "icon.png"), omitBackground: true });
await browser.close();
