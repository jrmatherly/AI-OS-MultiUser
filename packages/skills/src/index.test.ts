import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { SKILL_NAMES, SKILLS_ROOT } from "./index.js";

const SIX = ["3d-brain", "audit", "grill-me", "level-up", "link", "onboard"];
const BUILD = join(import.meta.dirname, "../build.mjs");

const scratch = mkdtempSync(join(tmpdir(), "aios-skills-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A source folder holding the six skills, each with a SKILL.md. */
function sixSkills(): string {
  const dir = mkdtempSync(join(scratch, "source-"));
  for (const name of SIX) {
    mkdirSync(join(dir, name));
    writeFileSync(
      join(dir, name, "SKILL.md"),
      `---\nname: ${name}\ndescription: A test skill.\n---\n`,
    );
  }
  return dir;
}

function build(source: string) {
  const output = join(mkdtempSync(join(scratch, "output-")), "skills");
  const r = spawnSync(process.execPath, [BUILD, source, output], {
    encoding: "utf8",
  });
  return { status: r.status, stderr: r.stderr, output };
}

it("the build output holds the six skills, each with a SKILL.md", () => {
  expect(SKILL_NAMES).toEqual(SIX);
  expect(readdirSync(SKILLS_ROOT).sort()).toEqual(SIX);
  for (const name of SIX) {
    expect(existsSync(join(SKILLS_ROOT, name, "SKILL.md"))).toBe(true);
  }
});

it("six folders, each with a SKILL.md, build", () => {
  const r = build(sixSkills());
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  expect(readdirSync(r.output).sort()).toEqual(SIX);
});

it("a seventh folder fails the build", () => {
  const source = sixSkills();
  mkdirSync(join(source, "extra"));
  writeFileSync(join(source, "extra", "SKILL.md"), "---\nname: extra\n---\n");
  const r = build(source);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("extra");
  expect(existsSync(r.output)).toBe(false);
});

it("a symbolic link fails the build", () => {
  const source = sixSkills();
  symlinkSync(
    join(source, "audit", "SKILL.md"),
    join(source, "link", "copy.md"),
  );
  const r = build(source);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("symbolic link");
  expect(existsSync(r.output)).toBe(false);
});

it("a folder without a SKILL.md fails the build", () => {
  const source = sixSkills();
  rmSync(join(source, "grill-me", "SKILL.md"));
  const r = build(source);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("grill-me has no SKILL.md");
});

it("a skill over the extension's limits fails the build", () => {
  const many = sixSkills();
  for (let i = 0; i < 512; i++) {
    writeFileSync(join(many, "onboard", `${i}.md`), "x");
  }
  const r = build(many);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("onboard has 513 files");

  const big = sixSkills();
  writeFileSync(join(big, "audit", "big.bin"), Buffer.alloc(16 * 1024 * 1024));
  const r2 = build(big);
  expect(r2.status).toBe(1);
  expect(r2.stderr).toContain("audit holds");
});
