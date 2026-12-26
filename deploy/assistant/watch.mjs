// node deploy/assistant/watch.mjs: is there a published advisory on the OpenShell or Agent Sandbox we pin, or is our
// OpenShell over 30 days behind? Prints one line for each finding, an issue's title, a tab and its body.
// Exits 1 when any of its three checks could not find out. The other checks still print theirs, but the failed one
// prints nothing: one bad entry or page hides what else that list held.
// --self-test checks this file and the shell step of openshell-watch.yml, with no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { env } from "node:process";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
const openshell = "ai-openshell/openshell";

const numbers = (text) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text);
  return m?.slice(1).map(Number);
};
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function pinned(pin) {
  const version = numbers(pin);
  if (!version) throw new Error(`the pin is not one version: ${pin}`);
  return version;
}

// The range is free text. One bound, or a lower and then an upper one, is read. Anything else counts as holding the
// pin: two ranges in one text, or bounds the wrong way round, would otherwise hold no version at all.
function holds(range, version) {
  const bounds = String(range)
    .split(",")
    .map((bound) => {
      const [, op, v] = /^\s*([<>]=?|=)\s*(\S+)\s*$/.exec(bound) ?? [];
      return { op, v: numbers(v) };
    });
  const shape = bounds.map(({ op, v }) => (v ? op[0] : "?")).join("");
  if (!["<", ">", "=", "><"].includes(shape)) return true;
  if (shape === "><" && compare(bounds[0].v, bounds[1].v) > 0) return true;
  return bounds.every(({ op, v }) => {
    const order = compare(version, v);
    if (order === 0) return op.includes("=");
    return op[0] === (order < 0 ? "<" : ">");
  });
}

function unfixed(advisories, pin) {
  const version = pinned(pin);
  return advisories.filter(({ ghsa_id, withdrawn_at, vulnerabilities }) => {
    if (!/^GHSA(-[0-9a-z]{4}){3}$/.test(ghsa_id))
      throw new Error("an advisory has no GHSA id");
    if (withdrawn_at) return false;
    return (
      !vulnerabilities?.length ||
      vulnerabilities.some((v) => holds(v.vulnerable_version_range, version))
    );
  });
}

// The newest release's version when the pin's own release came out over 30 days before it, or null.
function behind(releases, pin) {
  const version = pinned(pin);
  // shortcut: a tag not written as v1.2.3 is skipped, so a new form of tag would hide newer releases. Read that form
  // here when OpenShell changes it.
  const stable = releases
    .filter((r) => !r.draft && !r.prerelease && numbers(r.tag_name))
    .map((r) => ({ v: numbers(r.tag_name), at: Date.parse(r.published_at) }))
    .sort((a, b) => compare(b.v, a.v));
  const ours = stable.find((r) => compare(r.v, version) === 0);
  if (!ours) throw new Error(`no release is listed for the pin ${pin}`);
  const days = (stable[0].at - ours.at) / 86_400_000;
  return days <= 30 ? null : stable[0].v.join(".");
}

async function list(path) {
  const token = env.GH_TOKEN;
  const all = [];
  let url = `https://api.github.com/repos/${path}?per_page=100`;
  while (url) {
    const answer = await fetch(url, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(30_000),
    });
    const page = await answer.json().catch(() => null);
    if (!answer.ok || !Array.isArray(page))
      throw new Error(`status ${answer.status}, or not a list`);
    all.push(...page);
    url = /<([^>]+)>; rel="next"/.exec(answer.headers.get("link"))?.[1];
  }
  return all;
}

const openshellPin = () =>
  env.OPENSHELL_PIN ||
  JSON.parse(readFileSync(new URL("apps/server/package.json", root), "utf8"))
    .dependencies["@ai-openshell/sdk"];
const sandboxPin = () =>
  /agent-sandbox\/releases\/download\/v([^/]+)\//.exec(
    readFileSync(new URL("deploy/chart/ci/openshell.sh", root), "utf8"),
  )?.[1];

// Titles and bodies hold our own words, a GHSA id and version numbers, and none of the advisory's text: an issue
// can then neither notify a person nor mislead one.
const move =
  "Move the pin in one pull request: the SDK, the chart, the images and the Agent Sandbox version that OpenShell tests.";

async function advisories(name, repo, pin) {
  const published = await list(`${repo}/security-advisories`);
  if (repo === openshell && published.length === 0)
    throw new Error("the list is empty, and five were published by 2026-12-25");
  const found = unfixed(published, pin);
  return found.map(
    ({ ghsa_id }) =>
      `${ghsa_id} affects ${name} ${pin}\thttps://github.com/${repo}/security/advisories/${ghsa_id} covers the ${name} version we pin, or gives its versions in a form this check cannot read. Read it first. If it touches what we use and a release has the fix, act within two working days. ${move} If no release has the fix, tell operators to turn the assistant off the same day, with \`assistant.enabled=false\` in the chart.`,
  );
}

async function age(repo, pin) {
  const newest = behind(await list(`${repo}/releases`), pin);
  if (!newest) return [];
  return [
    `OpenShell ${pin} is behind ${newest}\tOpenShell ${newest} came out over 30 days after ${pin}, and only the newest patch gets fixes. Read https://github.com/${repo}/releases for what changed. ${move}`,
  ];
}

async function watch() {
  const sandbox = "kubernetes-sigs/agent-sandbox";
  const checks = {
    [`advisories on ${openshell}`]: () =>
      advisories("OpenShell", openshell, openshellPin()),
    [`the age of our ${openshell}`]: () => age(openshell, openshellPin()),
    // Its age is not checked: it is held at the version OpenShell tests.
    [`advisories on ${sandbox}`]: () =>
      advisories("Agent Sandbox", sandbox, sandboxPin()),
  };
  for (const [what, check] of Object.entries(checks)) {
    try {
      for (const line of await check()) console.log(line);
    } catch (e) {
      console.error(`could not find out: ${what}: ${e.message}`);
      process.exitCode = 1;
    }
  }
}

async function selfTest() {
  // The answers of 2026-12-25, cut to the fields read here. Nobody has withdrawn one yet, so that case is made up.
  const advisory = (ghsa_id, ...ranges) => ({
    ghsa_id,
    withdrawn_at: null,
    vulnerabilities: ranges.map((r) => ({ vulnerable_version_range: r })),
  });
  const published = [
    advisory("GHSA-g344-x5pr-jph6", ">= 0.0.37, <= 0.1.12"),
    advisory("GHSA-3wpq-8cfx-pc7f", ">= 0.0.37, <= 0.1.12"),
    advisory("GHSA-94c7-w546-2p4f", ">= 0.1.0, <= 0.1.7"),
    advisory("GHSA-ph5m-9489-x9qm", ">= 0.1.5, <= 0.1.7"),
    advisory("GHSA-rh98-cmrc-mr4w", "= 0.1.6"),
  ];
  const ids = (advisories, pin) =>
    unfixed(advisories, pin).map((a) => a.ghsa_id.slice(5, 9));
  assert.deepEqual(ids(published, "0.1.11"), ["g344", "3wpq"]);
  assert.deepEqual(ids(published, "0.1.14"), []);
  assert.deepEqual(ids(published, "0.1.6"), [
    "g344",
    "3wpq",
    "94c7",
    "ph5m",
    "rh98",
  ]);

  const affects = (pin, ...ranges) =>
    ids([advisory("GHSA-aaaa-aaaa-aaaa", ...ranges)], pin).length === 1;
  for (const [range, pin, want] of [
    ["<= 0.1.14", "0.1.14", true],
    ["< 0.1.14", "0.1.14", false],
    ["> 0.1.14", "0.1.14", false],
    [">= 0.1.14", "0.1.14", true],
    ["= 0.1.14", "0.1.14", true],
    ["<=0.1.9", "0.1.14", false], // by number, not by letter
    ["< 1.0.0", "0.1.14", true],
    [">= 0.2.0, < 0.3.0", "0.1.14", false],
  ])
    assert.equal(affects(pin, range), want, `${range} on ${pin}`);
  // Unreadable: kata-containers' "v3.4.0 - v3.28.0", none at all, and two ranges in one, which no version is inside.
  for (const range of [
    "v3.4.0 - v3.28.0",
    "",
    null,
    "< 0.2",
    "< 0.1.3-rc1",
    ">= 0.0.1, < 0.0.9, >= 0.1.0, < 0.1.20",
  ])
    assert.ok(affects("0.1.14", range), `unreadable: ${range}`);
  assert.ok(affects("0.1.14", ">= 0.2.0, <= 0.1.3"), "bounds the wrong way");
  assert.ok(affects("0.1.14"), "an advisory that names no package");
  // More than one affected package: any of them counts.
  assert.ok(affects("0.1.14", "<= 0.1.2", "<= 0.1.14"));
  assert.ok(!affects("0.1.14", "<= 0.1.2", "<= 0.1.13"));
  assert.deepEqual(
    unfixed(
      [{ ...published[0], withdrawn_at: "2026-12-20T00:00:00Z" }],
      "0.1.11",
    ),
    [],
  );
  assert.throws(() => unfixed(published, "^0.1.14"), /not one version/);

  const release = (tag_name, published_at, more) => ({
    tag_name,
    published_at,
    draft: false,
    prerelease: false,
    ...more,
  });
  const releases = [
    release("dev", "2026-03-18T21:11:50Z", { prerelease: true }),
    release("v0.1.14", "2026-12-22T16:02:49Z"),
    release("v0.1.10", "2026-11-24T15:12:52Z"),
    release("v0.1.9", "2026-11-17T19:12:37Z"),
    release("v0.0.116", "2026-08-28T09:10:23Z"),
  ];
  assert.equal(behind(releases, "0.1.14"), null);
  assert.equal(behind(releases, "0.1.10"), null); // 28 days
  assert.equal(behind(releases, "0.1.9"), "0.1.14"); // 34 days
  // A fix on the old line, a preview and a draft are not the newest.
  const later = "2027-03-01T00:00:00Z";
  const noise = [
    release("v0.0.117", later),
    release("v0.2.0", later, { prerelease: true }),
    release("v0.3.0", later, { draft: true }),
  ];
  assert.equal(behind([...noise, ...releases], "0.1.14"), null);
  assert.throws(() => behind(releases, "0.1.8"), /0\.1\.8/); // a pin that is not listed
  assert.throws(() => behind([], "0.1.14"));

  // The script itself, with GitHub's answers by path. An array of arrays is an answer in pages.
  const file = fileURLToPath(import.meta.url);
  const run = (answers, more = {}) => {
    const stub = `const answers = ${JSON.stringify(answers)};
      globalThis.fetch = async (url, { headers }) => {
        if (headers.authorization !== "Bearer t") return new Response("[]", { status: 401 });
        const u = new URL(url);
        const page = Number(u.searchParams.get("page") ?? 0);
        const { status = 200, pages } = answers[u.pathname];
        const link = page + 1 < pages.length ? { link: '<' + u.origin + u.pathname + '?page=' + (page + 1) + '>; rel="next", <x>; rel="last"' } : {};
        return new Response(pages[page], { status, headers: link });
      };`;
    const r = spawnSync(
      process.execPath,
      ["--import", `data:text/javascript,${encodeURIComponent(stub)}`, file],
      {
        encoding: "utf8",
        env: { ...env, GH_TOKEN: "t", OPENSHELL_PIN: "", ...more },
      },
    );
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  const text = (...pages) => ({ pages: pages.map((p) => JSON.stringify(p)) });
  const api = `/repos/${openshell}`;
  const sandbox = "/repos/kubernetes-sigs/agent-sandbox/security-advisories";
  const answers = {
    [`${api}/security-advisories`]: text(
      published.slice(0, 1),
      published.slice(1),
    ),
    [`${api}/releases`]: text(releases.slice(0, 2), releases.slice(2)),
    [sandbox]: text([]),
  };
  const old = { OPENSHELL_PIN: "0.1.9" };
  const titles = (r) =>
    r.out
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\t")[0]);
  const three = [
    "GHSA-g344-x5pr-jph6 affects OpenShell 0.1.9",
    "GHSA-3wpq-8cfx-pc7f affects OpenShell 0.1.9",
    "OpenShell 0.1.9 is behind 0.1.14",
  ];

  // All pages are read: the second advisory and the pin's own release are on page two.
  const found = run(answers, old);
  assert.deepEqual(titles(found), three);
  assert.equal(found.status, 0, found.err);
  assert.match(
    found.out,
    /\thttps:\/\/github\.com\/ai-openshell\/openshell\/security\/advisories\/GHSA-g344-x5pr-jph6 /,
  );

  // The pins the repository holds: with every version affected, each project is named with its own.
  const all = text([advisory("GHSA-aaaa-aaaa-aaaa", ">= 0.0.1")]);
  const pinned = run({
    ...answers,
    [`${api}/security-advisories`]: all,
    [sandbox]: all,
  });
  assert.match(
    titles(pinned).join("\n"),
    /^GHSA-aaaa-aaaa-aaaa affects OpenShell \d+\.\d+\.\d+$/m,
  );
  assert.match(
    titles(pinned).join("\n"),
    /^GHSA-aaaa-aaaa-aaaa affects Agent Sandbox \d+\.\d+\.\d+$/m,
  );

  // What could not be found out is an exit 1 that names it, and hides no finding.
  for (const [what, answer, why = /or not a list$/m] of [
    ["an object", text({ message: "::error::Not Found" })],
    ["not JSON", { pages: ["<html>\n::error::x"] }],
    ["an error with a list", { ...text([]), status: 500 }],
    [
      "an advisory with no id",
      text([{ ...published[0], ghsa_id: "a\n@b" }]),
      /no GHSA id$/m,
    ],
  ]) {
    const r = run({ ...answers, [sandbox]: answer }, old);
    assert.equal(r.status, 1, what);
    assert.deepEqual(titles(r), three, what);
    assert.match(r.err, /^could not find out: .*agent-sandbox/i, what);
    assert.match(r.err, why, what);
    assert.doesNotMatch(r.err, /^::|@b/m, what);
  }
  // Five are published, so an empty list is a check that sees nothing. Agent Sandbox's is empty today.
  const blind = run(
    { ...answers, [`${api}/security-advisories`]: text([]) },
    old,
  );
  assert.equal(blind.status, 1);
  assert.deepEqual(titles(blind), three.slice(2));
  assert.match(blind.err, /^could not find out: advisories on ai-openshell/);

  // The workflow's own shell step, as GitHub runs it, with a fake gh and the watch's lines from above. yaml is
  // imported here because the workflow runs this file with nothing installed.
  const { parse } = await import("yaml");
  const workflow = new URL(".github/workflows/openshell-watch.yml", root);
  const { on, permissions, jobs } = parse(readFileSync(workflow, "utf8"));
  const script = jobs.watch.steps.at(-1).run;
  // Each day, able to open an issue, and red when it fails.
  assert.match(on.schedule[0].cron, /^\d+ \d+ \* \* \*$/);
  assert.equal(permissions.issues, "write");
  for (const part of [jobs.watch, ...jobs.watch.steps])
    assert.ok(!("if" in part || "continue-on-error" in part));
  const bin = mkdtempSync(join(tmpdir(), "watch-"));
  try {
    const fake = (name, body) =>
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}`, { mode: 0o755 });
    fake(
      "node",
      '[ "$1" = deploy/assistant/watch.mjs ] || exit 1\nprintf %s "$FINDINGS"; exit "$WATCH_EXIT"\n',
    );
    fake(
      "gh",
      `case "$1" in
api)
  [ -z "$LIST_FAILS" ] || exit 1
  pages='.[0]'; state='map(select(.state == "open"))'
  for arg; do
    case "$arg" in --paginate) pages='.[]' ;; *state=all*) state=. ;; esac
    filter="$arg"
  done
  printf %s "$ISSUES" | jq "$pages | $state" | jq -r "$filter" ;;
issue)
  echo "$4" >>"$CREATED"
  [ "$4" != "$REFUSED" ] && [ "$5" = --body ] && [ -n "$6" ] ;;
esac
`,
    );
    let runs = 0;
    const step = (pages, more = {}) => {
      const created = join(bin, `created-${runs++}`);
      writeFileSync(created, "");
      const r = spawnSync("bash", ["-e", "-c", script], {
        cwd: bin,
        encoding: "utf8",
        env: {
          ...env,
          PATH: `${bin}:${env.PATH}`,
          GH_REPO: "x/y",
          CREATED: created,
          FINDINGS: found.out,
          WATCH_EXIT: "0",
          ISSUES: JSON.stringify(pages),
          LIST_FAILS: "",
          REFUSED: "",
          ...more,
        },
      });
      return {
        status: r.status,
        out: r.stdout,
        created: readFileSync(created, "utf8").split("\n").filter(Boolean),
      };
    };
    const issue = (title, more) => ({
      title,
      state: "open",
      user: { login: "github-actions[bot]" },
      ...more,
    });
    const [first, second, third] = three;
    const closed = { state: "closed" };
    for (const [what, pages, want] of [
      ["no issue yet", [[]], three],
      ["our own, open", [[issue(first)]], [second, third]],
      ["our own, closed", [[issue(first, closed)]], [second, third]],
      ["on the second page", [[], [issue(first)]], [second, third]],
      ["a stranger's", [[issue(first, { user: { login: "x" } })]], three],
      ["a pull request", [[issue(first, { pull_request: {} })]], three],
      ["a longer title", [[issue(`${first}0`)]], three],
      ["dots in a title", [[issue(first.replaceAll(".", "x"))]], three],
      ["all of them", [three.map((title) => issue(title, closed))], []],
    ]) {
      const r = step(pages);
      assert.deepEqual(r.created, want, what);
      assert.equal(r.status, 0, what);
    }
    const failed = step([[]], { WATCH_EXIT: "1" });
    assert.deepEqual(failed.created, three, "a failed check hides no finding");
    assert.equal(failed.status, 1, "a failed check is red");
    const refused = step([[]], { REFUSED: first });
    assert.deepEqual(refused.created, three, "a refused issue stops no other");
    assert.equal(refused.status, 1, "a refused issue is red");
    const unlisted = step([[]], { LIST_FAILS: "1" });
    assert.deepEqual(unlisted.created, [], "no list, no issue");
    assert.equal(unlisted.status, 1, "no list is red");
    for (const title of three)
      assert.ok(unlisted.out.includes(title), "the log has what was found");
  } finally {
    rmSync(bin, { recursive: true });
  }
  console.log("watch ok");
}

if (process.argv[2] === "--self-test") await selfTest();
else await watch();
