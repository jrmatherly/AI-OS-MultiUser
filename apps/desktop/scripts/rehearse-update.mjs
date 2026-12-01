// Rehearses a real update on this Mac: a throwaway build, "AIOS Rehearsal" 0.0.1, signed with a Developer ID,
// finds 0.0.2 on a feed this script serves and installs it. Nothing is published and nothing goes to Apple.
//
//   REHEARSE_IDENTITY="<identity>" node scripts/rehearse-update.mjs [--unsigned-update]
//
//   (none)             0.0.2 is signed the same way. Passes once the app reads 0.0.2 and the log shows the update window opened.
//   --unsigned-update  nobody signed 0.0.2. Passes when the app still reads 0.0.1 at the deadline: the update was refused.
//
// REHEARSE_IDENTITY names a "Developer ID Application" identity in the keychain (security find-identity -v -p codesigning).
// REHEARSE_SECONDS is the deadline after the app opens, 300 by default.
// A person does the clicks the script prints, and answers the keychain if it asks to let codesign use the key.
//
// The build has its own name, bundle, data folder, keychain entry and caches, and the script removes them on the way out.
// One effect on the real app: a packaged build claims the aios: link scheme when it starts. Start the installed AIOS once
// afterwards, before a sign-in through the browser.
import { execFileSync, spawnSync } from "node:child_process";
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const NAME = "AIOS Rehearsal";
const BUNDLE = "net.matherly.aios-rehearsal";
const PORT = 47811;
const FROM = "0.0.1";
const TO = "0.0.2";
const NOTES = `### What this rehearsal shows

- The update window, with **these notes** drawn from the feed.
- A second line.
<img src=x onerror="document.title='pwned'"> stays as characters.
`;

const desktop = join(import.meta.dirname, "..");
const unsignedUpdate = process.argv.includes("--unsigned-update");
const seconds = Number(process.env.REHEARSE_SECONDS ?? 300);
const stop = (why) => {
  console.error(`rehearse: ${why}`);
  process.exit(2);
};
if (process.platform !== "darwin") stop("this runs on macOS only");
if (!process.env.REHEARSE_IDENTITY)
  stop(
    'set REHEARSE_IDENTITY to a "Developer ID Application" identity. security find-identity -v -p codesigning lists them.',
  );
if (!Number.isInteger(seconds) || seconds < 1)
  stop("REHEARSE_SECONDS must be a whole number of seconds");
// electron-builder wants the name without the certificate type in front.
const identity = process.env.REHEARSE_IDENTITY.replace(
  /^Developer ID Application:\s*/,
  "",
);

const library = join(homedir(), "Library");
const dataDirs = [NAME, "aios-rehearsal"].map((n) =>
  join(library, "Application Support", n),
);
// Everything the rehearsal build leaves on this Mac. Each name says "rehearsal", and remove() checks that.
const leftovers = [
  ...dataDirs,
  join(library, "Caches", "aios-rehearsal-updater"),
  join(library, "Caches", BUNDLE),
  join(library, "Caches", `${BUNDLE}.ShipIt`),
  join(library, "HTTPStorages", BUNDLE),
  join(library, "Logs", NAME),
  join(library, "Preferences", `${BUNDLE}.plist`),
  join(library, "Saved Application State", `${BUNDLE}.savedState`),
];
const notesFile = join(desktop, "build", "release-notes.md");
let work;
let server;

function remove(path) {
  if (!/rehearsal/i.test(path) && path !== notesFile)
    throw new Error(`not the rehearsal's to delete: ${path}`);
  const there = existsSync(path);
  rmSync(path, { recursive: true, force: true });
  console.log(`${there ? "removed  " : "not there"} ${path}`);
}

const running = () =>
  spawnSync("pgrep", ["-f", `/${NAME}.app/`], { encoding: "utf8" }).status ===
  0;

async function cleanUp() {
  server?.close();
  spawnSync("pkill", ["-f", `/${NAME}.app/`]);
  for (let i = 0; i < 20 && running(); i++) await sleep(500);
  if (running()) spawnSync("pkill", ["-9", "-f", `/${NAME}.app/`]);
  for (const path of leftovers) remove(path);
  remove(notesFile);
  if (work !== undefined) remove(work);
  const key = spawnSync("security", [
    "delete-generic-password",
    "-s",
    `${NAME} Safe Storage`,
  ]);
  console.log(
    `${key.status === 0 ? "removed  " : "not there"} the keychain entry "${NAME} Safe Storage"`,
  );
  console.log(
    "\nA packaged build claims the aios: link scheme when it starts. Start the installed AIOS once before the next sign-in through the browser.",
  );
}

const run = (command, args, env = process.env) =>
  execFileSync(command, args, { cwd: desktop, stdio: "inherit", env });
const read = (command, args) => {
  const r = spawnSync(command, args, { encoding: "utf8" });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
};
const plist = (app, key) =>
  read("plutil", ["-extract", key, "raw", join(app, "Contents", "Info.plist")]);

function build(version, signWith) {
  // Without these electron-builder would notarize, or sign with a certificate other than the one named.
  const env = { ...process.env };
  for (const name of [
    "APPLE_API_KEY",
    "APPLE_API_KEY_ID",
    "APPLE_API_ISSUER",
    "APPLE_ID",
    "APPLE_APP_SPECIFIC_PASSWORD",
    "APPLE_TEAM_ID",
    "CSC_LINK",
    "CSC_KEY_PASSWORD",
  ])
    delete env[name];
  run(
    "pnpm",
    [
      "exec",
      "electron-builder",
      "--publish",
      "never",
      "--config",
      "scripts/rehearsal-builder.yml",
      `-c.extraMetadata.version=${version}`,
      `-c.directories.output=${join(work, version)}`,
      `-c.mac.identity=${signWith}`,
    ],
    env,
  );
}

async function portFree() {
  const probe = createServer();
  return new Promise((resolve) => {
    probe.once("error", () => resolve(false));
    probe.listen(PORT, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

/** The feed: the files of the 0.0.2 build, by name only. */
function serve(dir) {
  server = createServer((req, res) => {
    const name = basename(decodeURIComponent((req.url ?? "").split("?")[0]));
    const file = join(dir, name);
    const found = name !== "" && existsSync(file);
    console.log(`feed: ${req.method} ${name} ${found ? 200 : 404}`);
    if (!found) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200);
    createReadStream(file).pipe(res);
  });
  server.listen(PORT, "127.0.0.1");
}

async function main() {
  if (running()) stop(`${NAME} is running. Quit it first.`);
  if (!(await portFree()))
    stop(`port ${PORT} is in use, and the feed needs it`);
  const before = [...leftovers, notesFile].filter(existsSync);
  if (before.length > 0)
    stop(
      `left from an earlier run, delete these first:\n  ${before.join("\n  ")}`,
    );

  work = mkdtempSync(join(tmpdir(), "aios-rehearsal-"));
  writeFileSync(notesFile, NOTES);
  run("pnpm", [
    "-w",
    "turbo",
    "run",
    "build",
    "--filter=@aios/desktop...",
    "--filter=@aios/web",
  ]);
  run("pnpm", ["run", "stage"]);
  build(FROM, identity);
  build(TO, unsignedUpdate ? "null" : identity);

  const app = join(work, FROM, "mac-arm64", `${NAME}.app`);
  run("codesign", ["--verify", "--deep", "--strict", app]);
  const signature = read("codesign", ["-dv", "--verbose=2", app]);
  if (!/^Authority=Developer ID Application:/m.test(signature))
    throw new Error(`${FROM} is not signed with a Developer ID`);
  if (plist(app, "CFBundleIdentifier") !== BUNDLE)
    throw new Error(
      `the build's bundle is ${plist(app, "CFBundleIdentifier")}, not ${BUNDLE}: rehearsal-builder.yml was not applied`,
    );
  const feed = readFileSync(
    join(app, "Contents", "Resources", "app-update.yml"),
    "utf8",
  );
  if (!feed.includes(`http://127.0.0.1:${PORT}`))
    throw new Error(`the build does not read the local feed:\n${feed}`);
  const offered = readFileSync(join(work, TO, "latest-mac.yml"), "utf8");
  console.log(
    `\nlatest-mac.yml offers ${TO} ${offered.includes("releaseNotes:") ? "with" : "WITHOUT"} release notes`,
  );

  serve(join(work, TO));
  run("open", [app]);
  console.log(`
${NAME} ${FROM} is open. Now, in the app:
  1. Choose "On this computer only".
  2. The update window appears by itself once the notes window is open. Read the notes: a heading, two list items, bold words, and one line of markup shown as characters.
  3. Click "Restart and install"${unsignedUpdate ? " if it becomes available. The update should be refused." : "."}
Waiting up to ${seconds} seconds.
`);

  const log = () =>
    dataDirs
      .map((dir) => join(dir, "logs", "app.log"))
      .filter(existsSync)
      .map((file) => readFileSync(file, "utf8"))
      .join("");
  const wanted = [
    `update found: ${TO}`,
    `update download started: ${TO}`,
    `update ready: ${TO}`,
    `update window: opened ${TO}`,
  ];
  let printed = 0;
  let version = FROM;
  for (let waited = 0; waited < seconds; waited += 2) {
    await sleep(2000);
    const lines = log()
      .split("\n")
      .filter((line) => line.includes("update"));
    for (const line of lines.slice(printed)) console.log(`log: ${line}`);
    printed = lines.length;
    version = plist(app, "CFBundleShortVersionString");
    if (!unsignedUpdate && version === TO) break;
    // The refusal is in the log: no need to wait out the deadline.
    if (unsignedUpdate && log().includes("the update did not install")) break;
  }

  const text = log();
  const missing = wanted.filter((line) => !text.includes(line));
  if (unsignedUpdate) {
    console.log(
      `\nThe app reads ${version}. The log ${text.includes(`update ready: ${TO}`) ? "reached" : "never reached"} "update ready".`,
    );
    for (const line of text.split("\n"))
      if (line.includes("update failed:")) console.log(`log: ${line}`);
    if (version !== FROM)
      throw new Error("an update nobody signed was INSTALLED");
    // Still 0.0.1 proves a refusal only if the app was offered the update, and was told to install one it called ready.
    if (!text.includes(`update found: ${TO}`))
      throw new Error("inconclusive: the app never found the update");
    if (
      text.includes(`update ready: ${TO}`) &&
      !text.includes("update install asked")
    )
      throw new Error(
        'inconclusive: the update became ready and nobody clicked "Restart and install"',
      );
    console.log("PASS: the unsigned update was not installed.");
    return;
  }
  if (version !== TO)
    throw new Error(`the app still reads ${version} after ${seconds} seconds`);
  if (missing.length > 0)
    throw new Error(`the log lacks: ${missing.join("; ")}`);
  run("codesign", ["--verify", "--deep", "--strict", app]);
  console.log(
    `PASS: the app updated itself to ${TO}, and its signature holds.`,
  );
}

let code = 0;
// Ctrl-C still removes what the run made.
process.on("SIGINT", async () => {
  if (work !== undefined) await cleanUp();
  process.exit(130);
});
try {
  await main();
} catch (e) {
  console.error(`\nFAIL: ${e instanceof Error ? e.message : e}`);
  code = 1;
} finally {
  if (work !== undefined) await cleanUp();
}
process.exit(code);
