import { expect, test } from "vitest";
import { VERSION } from "./index.js";

test("core exports a version", () => {
  expect(VERSION).toBe("0.1.0");
});
