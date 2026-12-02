// node deploy/chart/check.mjs: renders the chart with no cluster and checks what it renders.
// Prints `chart ok`, or each failed check by name and exits 1.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, parseAllDocuments } from "yaml";

const chart = dirname(fileURLToPath(import.meta.url));
const root = join(chart, "../..");
// Never a cluster: helm and kubeconform get no kubeconfig.
const env = { ...process.env, KUBECONFIG: "/dev/null" };

function run(cmd, args, input) {
  const r = spawnSync(cmd, args, { env, input, encoding: "utf8" });
  if (r.error) throw r.error;
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const helmVersion = run("helm", ["version", "--short"]).out.trim();
if (!helmVersion.startsWith("v4.3.2")) {
  console.error(`refusing: helm is ${helmVersion}, not v4.3.2`);
  process.exit(1);
}

const minimal = [
  "publicUrl=https://aios.example.com",
  "secrets.app=aios-app",
  "secrets.pepper=aios-pepper",
  "secrets.owner=aios-owner",
];
const everySecret = [
  ...minimal,
  "secrets.bootstrap=aios-bootstrap",
  "secrets.oidc=aios-oidc",
  "secrets.smtp=aios-smtp",
  "env.SMTP_FROM=aios@aios.example.com",
];

function render(sets) {
  return run("helm", [
    "template",
    "aios",
    chart,
    ...sets.flatMap((s) => ["--set", s]),
  ]);
}

function rendered(sets) {
  const r = render(sets);
  assert.equal(r.status, 0, r.err);
  return r.out;
}

function docs(sets) {
  return parseAllDocuments(rendered(sets))
    .map((d) => d.toJS())
    .filter(Boolean);
}

function podSpec(sets) {
  const deployments = docs(sets).filter((d) => d.kind === "Deployment");
  assert.equal(deployments.length, 1, "one Deployment");
  return deployments[0].spec.template.spec;
}

function containers(sets) {
  const spec = podSpec(sets);
  const [migrate] = spec.initContainers.filter((c) => c.name === "migrate");
  const [app] = spec.containers.filter((c) => c.name === "app");
  assert.ok(migrate, "an init container named migrate");
  assert.ok(app, "a container named app");
  return { migrate, app, volumes: spec.volumes };
}

const envNames = (c) => (c.env ?? []).map((e) => e.name);
const envValue = (c, name) => c.env.find((e) => e.name === name)?.value;
const mountNames = (c) => (c.volumeMounts ?? []).map((m) => m.name);

// Every key the chart reads from any Secret. A Secret volume with no items list
// makes every key its Secret holds a file, so it counts as all of these.
const everyKey = [
  "app_database_url",
  "auth_database_url",
  "auth_secrets",
  "personal_key_pepper",
  "owner_database_url",
  "bootstrap_admin_email",
  "bootstrap_admin_password",
  "auth_oidc_providers",
  "smtp_url",
];

/** The Secret keys that are files inside container c. */
function secretFiles(c, volumes) {
  return mountNames(c).flatMap((name) => {
    const secret = volumes.find((v) => v.name === name)?.secret;
    if (!secret) return [];
    return secret.items ? secret.items.map((i) => i.key) : everyKey;
  });
}

// The error must name the cause: a chart that fails for any other reason fails the check.
const failed = (sets, message) => {
  const r = render(sets);
  assert.notEqual(r.status, 0, `rendered with ${sets.join(" ")}`);
  assert.match(r.err, new RegExp(message));
};

const checks = {
  "helm lint --strict passes"() {
    const r = run("helm", [
      "lint",
      "--strict",
      chart,
      ...minimal.flatMap((s) => ["--set", s]),
    ]);
    assert.equal(r.status, 0, r.out + r.err);
  },

  "kubeconform -strict passes"() {
    for (const sets of [minimal, everySecret]) {
      const r = run(
        "kubeconform",
        ["-strict", "-summary", "-kubernetes-version", "1.35.0", "-"],
        rendered(sets),
      );
      assert.equal(r.status, 0, r.out + r.err);
    }
  },

  "a missing value fails the render and names itself"() {
    const messages = {
      publicUrl: "publicUrl is required",
      "secrets.app":
        "secrets.app is required: the name of a Secret you created",
      "secrets.pepper":
        "secrets.pepper is required: the name of a Secret you created",
      "secrets.owner":
        "secrets.owner is required: the name of a Secret you created",
    };
    for (const [key, message] of Object.entries(messages)) {
      failed(
        minimal.filter((s) => !s.startsWith(`${key}=`)),
        message,
      );
    }
  },

  "replicas is refused"() {
    failed([...minimal, "replicas=2"], "replicas");
  },

  "the chart renders as a dependency and with free-form maps"() {
    const { migrate, app } = containers([
      ...minimal,
      "global.x=1",
      "nodeSelector.disk=ssd",
      "podAnnotations.a=b",
      "env.PERSONAL_IDLE_SECONDS=600",
    ]);
    for (const c of [migrate, app]) {
      assert.equal(envValue(c, "PERSONAL_IDLE_SECONDS"), "600");
    }
  },

  "the package holds no test file"() {
    const dir = mkdtempSync(join(tmpdir(), "aios-chart-"));
    try {
      const p = run("helm", ["package", chart, "--destination", dir]);
      assert.equal(p.status, 0, p.err);
      const [archive] = readdirSync(dir);
      const listing = run("tar", ["-tzf", join(dir, archive)]);
      assert.equal(listing.status, 0, listing.err);
      const files = listing.out.split("\n");
      assert.deepEqual(
        files.filter((f) => f.endsWith("/check.mjs") || f.includes("/ci/")),
        [],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },

  "an unknown env name is refused"() {
    failed([...minimal, "env.MIGRATE_DATABASE_URL=x"], "MIGRATE_DATABASE_URL");
    failed([...minimal, "env.PERSONAL_KEY_PEPPER=x"], "PERSONAL_KEY_PEPPER");
  },

  "no render holds a Secret"() {
    for (const sets of [minimal, everySecret]) {
      assert.deepEqual(
        docs(sets).filter((d) => d.kind === "Secret"),
        [],
      );
    }
  },

  "two renders are identical"() {
    assert.equal(rendered(everySecret), rendered(everySecret));
  },

  "no template can generate a value"() {
    const dir = join(chart, "templates");
    const banned =
      /\b(lookup|randAlpha\w*|randBytes|randNumeric|genPrivateKey|uuidv4)\b/;
    for (const file of readdirSync(dir, { recursive: true })) {
      const text = readFileSync(join(dir, file), "utf8");
      assert.doesNotMatch(text, banned, file);
    }
  },

  "one replica, recreated"() {
    const [d] = docs(minimal).filter((x) => x.kind === "Deployment");
    assert.equal(d.spec.replicas, 1);
    assert.equal(d.spec.strategy.type, "Recreate");
    assert.ok(!("rollingUpdate" in d.spec.strategy), "no rollingUpdate");
  },

  "an optional Secret reaches both containers"() {
    const { migrate, app } = containers([
      ...minimal,
      "secrets.smtp=aios-smtp",
      "env.SMTP_FROM=aios@aios.example.com",
    ]);
    for (const c of [migrate, app]) {
      assert.ok(
        envNames(c).includes("SMTP_URL_FILE"),
        `${c.name} SMTP_URL_FILE`,
      );
      assert.ok(envNames(c).includes("SMTP_FROM"), `${c.name} SMTP_FROM`);
      assert.ok(mountNames(c).includes("smtp"), `${c.name} mounts smtp`);
    }
  },

  "the three probes"() {
    const { app } = containers(minimal);
    const get = (path) => ({ httpGet: { path, port: "http" } });
    assert.deepEqual(app.startupProbe, {
      ...get("/startupz"),
      periodSeconds: 2,
      failureThreshold: 60,
    });
    assert.deepEqual(app.livenessProbe, {
      ...get("/healthz"),
      periodSeconds: 10,
      timeoutSeconds: 3,
      failureThreshold: 3,
    });
    assert.deepEqual(app.readinessProbe, {
      ...get("/readyz"),
      periodSeconds: 5,
      timeoutSeconds: 6,
      failureThreshold: 2,
    });
  },

  "the app container cannot migrate"() {
    const { app, volumes } = containers(everySecret);
    assert.deepEqual(
      envNames(app).filter((n) => n.startsWith("MIGRATE_")),
      [],
    );
    assert.ok(!mountNames(app).includes("owner"), "app mounts owner");
    assert.ok(
      !secretFiles(app, volumes).includes("owner_database_url"),
      "owner_database_url is a file in app",
    );
    assert.ok(mountNames(app).includes("pepper"), "app mounts pepper");
  },

  "the init container cannot open a personal space"() {
    const { migrate, volumes } = containers(everySecret);
    assert.deepEqual(
      envNames(migrate).filter((n) => n.startsWith("PERSONAL_KEY_PEPPER")),
      [],
    );
    assert.ok(!mountNames(migrate).includes("pepper"), "migrate mounts pepper");
    assert.ok(
      !secretFiles(migrate, volumes).includes("personal_key_pepper"),
      "personal_key_pepper is a file in migrate",
    );
    assert.ok(mountNames(migrate).includes("owner"), "migrate mounts owner");
  },

  "one Secret for everything still keeps the owner URL and the pepper apart"() {
    const { migrate, app, volumes } = containers([
      "publicUrl=https://aios.example.com",
      ...["app", "pepper", "owner", "oidc"].map((s) => `secrets.${s}=aios`),
    ]);
    assert.ok(
      !secretFiles(app, volumes).includes("owner_database_url"),
      "owner_database_url is a file in app",
    );
    assert.ok(
      !secretFiles(migrate, volumes).includes("personal_key_pepper"),
      "personal_key_pepper is a file in migrate",
    );
  },

  "Secret files are read-only 0440 under /run/secrets"() {
    const { migrate, app, volumes } = containers(everySecret);
    const secretVolumes = volumes.filter((v) => v.secret);
    assert.equal(secretVolumes.length, 6, "six Secret volumes");
    for (const v of secretVolumes) {
      assert.equal(v.secret.defaultMode, 0o440, v.name);
    }
    for (const c of [migrate, app]) {
      for (const m of c.volumeMounts) {
        if (secretVolumes.some((v) => v.name === m.name)) {
          assert.equal(m.readOnly, true, `${c.name} ${m.name}`);
        }
      }
      for (const e of c.env.filter((e) => e.name.endsWith("_FILE"))) {
        assert.ok(e.value.startsWith("/run/secrets/"), `${c.name} ${e.name}`);
      }
    }
  },

  "the app runs with core dumps off, the init container migrates"() {
    const { migrate, app } = containers(minimal);
    assert.deepEqual(app.command, [
      "sh",
      "-c",
      "ulimit -c 0 && exec node dist/main.js",
    ]);
    assert.deepEqual(migrate.command, ["node", "dist/migrate-all.js"]);
  },

  "a mistyped key is refused"() {
    failed([...minimal, "secrets.extra=x"], "extra");
    failed([...minimal, "image.extra=x"], "extra");
  },

  "a map value that is not a string is refused"() {
    failed([...minimal, "podAnnotations.a=1"], "podAnnotations");
    failed([...minimal, "nodeSelector.gpu=true"], "nodeSelector");
  },

  "a malformed digest is refused"() {
    failed([...minimal, "image.digest=sha256:abc"], "digest");
  },

  "secrets arrive as files"() {
    const { migrate, app } = containers(everySecret);
    for (const c of [migrate, app]) {
      assert.deepEqual(
        envNames(c).filter(
          (n) =>
            /(URL|SECRETS|PEPPER|PASSWORD|PROVIDERS)$/.test(n) &&
            n !== "PUBLIC_URL",
        ),
        [],
        c.name,
      );
    }
  },

  "both containers are restricted"() {
    const spec = podSpec(minimal);
    assert.equal(spec.automountServiceAccountToken, false);
    assert.equal(spec.enableServiceLinks, false);
    assert.equal(spec.securityContext?.fsGroup, 1000);
    for (const c of [...spec.initContainers, ...spec.containers]) {
      const s = c.securityContext ?? {};
      assert.equal(s.runAsNonRoot, true, c.name);
      assert.equal(s.runAsUser, 1000, c.name);
      assert.equal(s.runAsGroup, 1000, c.name);
      assert.equal(s.readOnlyRootFilesystem, true, c.name);
      assert.equal(s.allowPrivilegeEscalation, false, c.name);
      assert.deepEqual(s.capabilities?.drop, ["ALL"], c.name);
      assert.equal(s.seccompProfile?.type, "RuntimeDefault", c.name);
    }
  },

  "the root is read-only and /tmp is writable"() {
    const { app } = containers(minimal);
    assert.equal(app.securityContext.readOnlyRootFilesystem, true);
    assert.ok(
      app.volumeMounts.some((m) => m.name === "tmp" && m.mountPath === "/tmp"),
      "tmp at /tmp",
    );
  },

  "the image follows appVersion, and a digest wins"() {
    const repo = "ghcr.io/jrmatherly/ai-os-multiuser/server";
    const digest = `sha256:${"0".repeat(64)}`;
    for (const [sets, image] of [
      [minimal, `${repo}:0.1.0`],
      [[...minimal, `image.digest=${digest}`], `${repo}@${digest}`],
    ]) {
      const { migrate, app } = containers(sets);
      assert.equal(migrate.image, image);
      assert.equal(app.image, image);
    }
  },

  "the chart's version is the server's"() {
    const c = parse(readFileSync(join(chart, "Chart.yaml"), "utf8"));
    const server = JSON.parse(
      readFileSync(join(root, "apps/server/package.json"), "utf8"),
    );
    assert.equal(c.version, server.version);
    assert.equal(c.appVersion, server.version);
  },
};

let failures = 0;
for (const [name, check] of Object.entries(checks)) {
  try {
    check();
  } catch (e) {
    failures++;
    console.error(
      `FAILED: ${name}\n  ${String(e.message).replaceAll("\n", "\n  ")}`,
    );
  }
}
if (failures > 0) process.exit(1);
console.log("chart ok");
