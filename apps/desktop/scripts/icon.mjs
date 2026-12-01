// Renders a drawing to a PNG with clear corners.
//   node scripts/icon.mjs             build/icon.svg to build/icon.png (1024 px). electron-builder makes the .icns and .ico from that PNG.
//   node scripts/icon.mjs update-dot  src/shell/update-dot.svg to update-dot.png (32 px), the Windows taskbar overlay. It leaves icon.png alone.
// Needs Playwright's Chromium: pnpm exec playwright install chromium
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const root = join(import.meta.dirname, "..");
const [dir, name, size] =
  process.argv[2] === "update-dot"
    ? [join(root, "src", "shell"), "update-dot", 32]
    : [join(root, "build"), "icon", 1024];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: size, height: size } });
await page.setContent(
  `<style>html,body{margin:0;background:transparent}svg{display:block}</style>${readFileSync(join(dir, `${name}.svg`), "utf8")}`,
);
await page.screenshot({ path: join(dir, `${name}.png`), omitBackground: true });
await browser.close();
