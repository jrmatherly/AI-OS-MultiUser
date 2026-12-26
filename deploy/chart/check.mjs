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
  "networkPolicy.ingressNamespace=traefik",
];
const everySecret = [
  ...minimal,
  "secrets.bootstrap=aios-bootstrap",
  "secrets.oidc=aios-oidc",
  "secrets.saml=aios-saml",
  "secrets.scim=aios-scim",
  "env.AUTH_SCIM_PROVIDER=okta",
  "secrets.smtp=aios-smtp",
  "env.SMTP_FROM=aios@aios.example.com",
];

// Vendored, so no download can fail this check: only the kinds the chart renders, unchanged from
// github.com/yannh/kubernetes-json-schema at 7464e8eb55dab7063a4e6cb6cd6e2ed19f399580 (Apache-2.0). A new kind, or a
// new Kubernetes version, needs its files added under schemas/ and fails until they are.
const kubeconform = (manifests) =>
  run(
    "kubeconform",
    [
      "-strict",
      "-summary",
      "-kubernetes-version",
      "1.35.0",
      "-schema-location",
      join(
        chart,
        "schemas/{{.NormalizedKubernetesVersion}}-standalone{{.StrictSuffix}}/{{.ResourceKind}}{{.KindSuffix}}.json",
      ),
      "-",
    ],
    manifests,
  );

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

/** The one resource of this kind, or none when `none` is true. */
function only(sets, kind) {
  const found = docs(sets).filter((d) => d.kind === kind);
  assert.equal(found.length, 1, `one ${kind}`);
  return found[0];
}
const none = (sets, kind) =>
  assert.deepEqual(
    docs(sets).filter((d) => d.kind === kind),
    [],
    `no ${kind}`,
  );
const without = (sets, key) => sets.filter((s) => !s.startsWith(`${key}=`));

// Each render that succeeds in the checks below; kubeconform validates them all.
const proxies = "clientAddress.trustedProxies={10.42.0.0/16,192.0.2.7}";
const rawPeer = [
  ...without(minimal, "networkPolicy.ingressNamespace"),
  "networkPolicy.from[0].ipBlock.cidr=192.0.2.0/24",
];
const assistant = [
  ...minimal,
  "assistant.enabled=true",
  "assistant.image=registry.example.com/aios-assistant:1",
  "assistant.model=claude-haiku-5-5",
  "assistant.openshell.url=https://openshell.openshell.svc.cluster.local:8080",
  "assistant.openshell.tlsSecretName=aios-openshell-tls",
  "assistant.meter.from[0].ipBlock.cidr=198.51.100.0/24",
  "assistant.meter.tlsSecretName=aios-meter-tls",
  "secrets.assistant=aios-assistant",
];
const modelCa = [...assistant, "assistant.modelCa.configMapName=model-ca"];
const assistantNoPolicy = [
  ...without(assistant, "assistant.meter.from[0].ipBlock.cidr"),
  "networkPolicy.enabled=false",
];
const succeeding = [
  minimal,
  everySecret,
  assistant,
  modelCa,
  assistantNoPolicy,
  [...minimal, "ingress.tlsSecretName=aios-tls"],
  [...minimal, "ingress.enabled=false"],
  [...minimal, "publicUrl=http://localhost:8080"],
  [...minimal, "publicUrl=https://aios.example.com:8443"],
  [...minimal, "publicUrl=https://192.0.2.10", "ingress.enabled=false"],
  [...minimal, "publicUrl=http://127.0.0.1:8080", "ingress.enabled=false"],
  [...minimal, "publicUrl=http://[::1]:8080", "ingress.enabled=false"],
  [...minimal, proxies],
  rawPeer,
  [...minimal, "networkPolicy.enabled=false"],
];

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
  "auth_saml_providers",
  "auth_scim_tokens",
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
    for (const sets of succeeding) {
      const r = kubeconform(rendered(sets));
      assert.equal(r.status, 0, r.out + r.err);
    }
  },

  "a kind with no vendored schema fails kubeconform"() {
    const r = kubeconform(
      "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: x\n",
    );
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /could not find schema for ConfigMap/);
  },

  "the SAML Secret reaches both containers"() {
    const { migrate, app, volumes } = containers([
      ...minimal,
      "secrets.saml=aios-saml",
    ]);
    for (const c of [migrate, app]) {
      assert.equal(
        envValue(c, "AUTH_SAML_PROVIDERS_FILE"),
        "/run/secrets/saml/auth_saml_providers",
        c.name,
      );
      assert.ok(mountNames(c).includes("saml"), `${c.name} mounts saml`);
      assert.deepEqual(
        secretFiles(c, volumes).filter((k) => k === "auth_saml_providers"),
        ["auth_saml_providers"],
        c.name,
      );
    }
  },

  "the SCIM Secret reaches both containers"() {
    const { migrate, app, volumes } = containers([
      ...minimal,
      "secrets.scim=aios-scim",
    ]);
    for (const c of [migrate, app]) {
      assert.equal(
        envValue(c, "AUTH_SCIM_TOKENS_FILE"),
        "/run/secrets/scim/auth_scim_tokens",
        c.name,
      );
      assert.ok(mountNames(c).includes("scim"), `${c.name} mounts scim`);
      assert.deepEqual(
        secretFiles(c, volumes).filter((k) => k === "auth_scim_tokens"),
        ["auth_scim_tokens"],
        c.name,
      );
    }
  },

  "AUTH_SCIM_PROVIDER is an accepted env name"() {
    const { migrate, app } = containers([
      ...minimal,
      "env.AUTH_SCIM_PROVIDER=okta",
    ]);
    for (const c of [migrate, app]) {
      assert.equal(envValue(c, "AUTH_SCIM_PROVIDER"), "okta", c.name);
    }
  },

  "AUTH_PASSKEYS is an accepted env name"() {
    const { migrate, app } = containers([...minimal, "env.AUTH_PASSKEYS=true"]);
    for (const c of [migrate, app]) {
      assert.equal(envValue(c, "AUTH_PASSKEYS"), "true", c.name);
    }
  },

  "VAULT is an accepted env name"() {
    const { migrate, app } = containers([...minimal, "env.VAULT=false"]);
    for (const c of [migrate, app]) {
      assert.equal(envValue(c, "VAULT"), "false", c.name);
    }
  },

  "the recovery settings reach both containers"() {
    const custodians =
      "user-a:CC6WTAB6RGSPD48JAH4BQCJV9Z user-b:CC6WTAB6RGSPD48JAH4BQCJV9Z";
    const { migrate, app } = containers([
      ...minimal,
      "env.RECOVERY_MODE=escrow",
      "env.RECOVERY_THRESHOLD=2",
      `env.RECOVERY_CUSTODIANS=${custodians}`,
    ]);
    for (const c of [migrate, app]) {
      assert.equal(envValue(c, "RECOVERY_MODE"), "escrow", c.name);
      assert.equal(envValue(c, "RECOVERY_THRESHOLD"), "2", c.name);
      assert.equal(envValue(c, "RECOVERY_CUSTODIANS"), custodians, c.name);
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
    const ingress = only(
      [...minimal, "ingress.annotations.a=b", "ingress.className=example"],
      "Ingress",
    );
    assert.deepEqual(ingress.metadata.annotations, { a: "b" });
    assert.equal(ingress.spec.ingressClassName, "example");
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
        files.filter((f) => /\/(check\.mjs$|ci\/|schemas\/)/.test(f)),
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
      "networkPolicy.ingressNamespace=traefik",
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
    assert.equal(secretVolumes.length, 8, "eight Secret volumes");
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

  "the Ingress serves the host in publicUrl"() {
    const { spec } = only(minimal, "Ingress");
    const service = only(minimal, "Service");
    assert.equal(spec.rules.length, 1, "one rule");
    assert.equal(spec.rules[0].host, "aios.example.com");
    assert.deepEqual(spec.rules[0].http.paths, [
      {
        path: "/",
        pathType: "Prefix",
        backend: {
          service: { name: service.metadata.name, port: { name: "http" } },
        },
      },
    ]);
    assert.ok(
      service.spec.ports.some((p) => p.name === "http"),
      "the Service has a port named http",
    );
  },

  "TLS names the given Secret"() {
    const { spec } = only(
      [...minimal, "ingress.tlsSecretName=aios-tls"],
      "Ingress",
    );
    assert.deepEqual(spec.tls, [
      { hosts: ["aios.example.com"], secretName: "aios-tls" },
    ]);
    assert.ok(!("tls" in only(minimal, "Ingress").spec), "no tls key");
  },

  "no Ingress when it is turned off"() {
    none([...minimal, "ingress.enabled=false"], "Ingress");
  },

  "an http publicUrl is refused off localhost"() {
    failed(
      [...minimal, "publicUrl=http://aios.example.com"],
      "publicUrl must be https",
    );
    const { spec } = only(
      [...minimal, "publicUrl=http://localhost:8080"],
      "Ingress",
    );
    assert.equal(spec.rules[0].host, "localhost");
  },

  "a publicUrl with no host is refused"() {
    for (const url of ["https://", "https:///x", "https:aios.example.com"]) {
      for (const ingress of ["true", "false"]) {
        failed(
          [...minimal, `publicUrl=${url}`, `ingress.enabled=${ingress}`],
          "publicUrl has no host",
        );
      }
    }
  },

  "http is allowed on each local address"() {
    for (const url of ["http://127.0.0.1:8080", "http://[::1]:8080"]) {
      const { app } = containers([
        ...minimal,
        `publicUrl=${url}`,
        "ingress.enabled=false",
      ]);
      assert.equal(envValue(app, "PUBLIC_URL"), url);
    }
  },

  "the Ingress host carries no port"() {
    const { spec } = only(
      [...minimal, "publicUrl=https://aios.example.com:8443"],
      "Ingress",
    );
    assert.equal(spec.rules[0].host, "aios.example.com");
  },

  "an address as host is refused with an Ingress"() {
    failed(
      [...minimal, "publicUrl=https://192.0.2.10"],
      "an Ingress host must be a name",
    );
    failed(
      [...minimal, "publicUrl=https://[2001:db8::1]"],
      "an Ingress host must be a name",
    );
    none(
      [...minimal, "publicUrl=https://192.0.2.10", "ingress.enabled=false"],
      "Ingress",
    );
  },

  "no trusted proxy is the default"() {
    const { migrate, app } = containers(minimal);
    for (const c of [migrate, app]) {
      assert.ok(
        !envNames(c).includes("CLIENT_IP_TRUSTED_PROXIES"),
        `${c.name} CLIENT_IP_TRUSTED_PROXIES`,
      );
    }
  },

  "a trusted proxy that is not a range is refused"() {
    failed(
      [...minimal, "clientAddress.trustedProxies={example.com}"],
      "trustedProxies",
    );
  },

  "the app is told where its proxies are"() {
    const { migrate, app } = containers([...minimal, proxies]);
    assert.equal(envValue(app, "CLIENT_IP_HEADER"), "x-forwarded-for");
    assert.equal(
      envValue(app, "CLIENT_IP_TRUSTED_PROXIES"),
      "10.42.0.0/16,192.0.2.7",
    );
    assert.deepEqual(
      envNames(migrate).filter((n) => n.startsWith("CLIENT_IP_")),
      [],
    );
  },

  "only the ingress namespace reaches the app"() {
    const policy = only(minimal, "NetworkPolicy");
    const deployment = only(minimal, "Deployment");
    assert.deepEqual(
      policy.spec.podSelector.matchLabels,
      deployment.spec.selector.matchLabels,
    );
    assert.deepEqual(policy.spec.policyTypes, ["Ingress"]);
    assert.ok(!("egress" in policy.spec), "no egress rule");
    assert.deepEqual(policy.spec.ingress, [
      {
        from: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "traefik" },
            },
          },
        ],
        ports: [{ protocol: "TCP", port: 8787 }],
      },
    ]);
  },

  "raw peers replace the namespace"() {
    const { spec } = only(rawPeer, "NetworkPolicy");
    assert.equal(spec.ingress.length, 1, "one ingress rule");
    assert.deepEqual(spec.ingress[0].from, [
      { ipBlock: { cidr: "192.0.2.0/24" } },
    ]);
  },

  "a policy with no source is refused"() {
    failed(
      without(minimal, "networkPolicy.ingressNamespace"),
      "networkPolicy.ingressNamespace or networkPolicy.from.*networkPolicy.enabled=false",
    );
    none([...minimal, "networkPolicy.enabled=false"], "NetworkPolicy");
  },

  "with the assistant off nothing about it is rendered"() {
    const text = rendered(minimal);
    assert.doesNotMatch(text, /8788|ASSISTANT_|assistant|meter|openshell/i);
    const { migrate, app, volumes } = containers(minimal);
    const base = ["app", "pepper", "owner", "tmp"];
    assert.deepEqual(
      volumes.map((v) => v.name),
      base,
    );
    for (const name of [...mountNames(app), ...mountNames(migrate)]) {
      assert.ok(base.includes(name), `mounts ${name}`);
    }
  },

  "with the assistant on the app container, the Service and the policy each gain the meter's port, and the init container gains neither key"() {
    const { migrate, app, volumes } = containers(assistant);
    assert.deepEqual(app.ports, [
      { name: "http", containerPort: 8787 },
      { name: "meter", containerPort: 8788 },
    ]);
    assert.equal(envValue(app, "ASSISTANT_METER_PORT"), "8788");
    assert.equal(envValue(app, "ASSISTANT_METER_HOST"), "0.0.0.0");
    assert.equal(
      envValue(app, "ASSISTANT_MODEL_KEY_FILE"),
      "/run/secrets/assistant/assistant_model_key",
    );
    assert.equal(
      envValue(app, "ASSISTANT_METER_KEY_FILE"),
      "/run/secrets/assistant/assistant_meter_key",
    );
    assert.equal(
      envValue(app, "ASSISTANT_METER_TLS_CERT"),
      "/run/secrets/meter-tls/tls.crt",
    );
    assert.equal(
      envValue(app, "ASSISTANT_METER_TLS_KEY"),
      "/run/secrets/meter-tls/tls.key",
    );
    const vol = (name) => volumes.find((v) => v.name === name)?.secret;
    assert.equal(vol("assistant")?.secretName, "aios-assistant");
    assert.deepEqual(
      vol("assistant").items.map((i) => i.key),
      ["assistant_model_key", "assistant_meter_key"],
    );
    assert.equal(vol("meter-tls")?.secretName, "aios-meter-tls");
    assert.deepEqual(
      vol("meter-tls").items.map((i) => i.key),
      ["tls.crt", "tls.key"],
    );
    for (const name of ["assistant", "meter-tls"]) {
      assert.ok(mountNames(app).includes(name), `app mounts ${name}`);
      assert.ok(!mountNames(migrate).includes(name), `migrate mounts ${name}`);
    }
    assert.deepEqual(
      envNames(migrate).filter((n) => n.startsWith("ASSISTANT_")),
      [],
    );
    const service = only(assistant, "Service");
    assert.deepEqual(service.spec.ports, [
      { name: "http", port: 80, targetPort: "http" },
      { name: "meter", port: 8788, targetPort: "meter" },
    ]);
    const policy = only(assistant, "NetworkPolicy");
    assert.ok(
      policy.spec.ingress.some((r) => r.ports[0].port === 8788),
      "a rule for 8788",
    );
  },

  "each file the assistant's settings name is mounted there"() {
    const { app, volumes } = containers(modelCa);
    const files = app.volumeMounts.flatMap((m) => {
      const v = volumes.find((x) => x.name === m.name);
      const items = (v.secret ?? v.configMap)?.items ?? [];
      return items.map((i) => `${m.mountPath}/${i.path}`);
    });
    const named = app.env.filter(
      (e) => e.name.startsWith("ASSISTANT_") && e.value.startsWith("/run/"),
    );
    assert.equal(named.length, 8);
    for (const e of named) assert.ok(files.includes(e.value), e.name);
  },

  "a changed meter port reaches the listener, the container, the Service and the policy"() {
    const sets = [...assistant, "assistant.meter.port=9443"];
    const { app } = containers(sets);
    assert.equal(envValue(app, "ASSISTANT_METER_PORT"), "9443");
    const meter = (ports) => ports.find((p) => p.name === "meter");
    assert.equal(meter(app.ports).containerPort, 9443);
    assert.equal(meter(only(sets, "Service").spec.ports).port, 9443);
    const { ingress } = only(sets, "NetworkPolicy").spec;
    assert.equal(ingress[1].ports[0].port, 9443);
  },

  "the meter's port is not the server's or the Service's own"() {
    for (const port of [80, 8787]) {
      failed(
        [...assistant, `assistant.meter.port=${port}`],
        "/assistant/meter/port",
      );
    }
  },

  "the meter's rule admits only its own peers, on its own port"() {
    const { spec } = only(assistant, "NetworkPolicy");
    assert.deepEqual(spec.ingress, [
      {
        from: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "traefik" },
            },
          },
        ],
        ports: [{ protocol: "TCP", port: 8787 }],
      },
      {
        from: [{ ipBlock: { cidr: "198.51.100.0/24" } }],
        ports: [{ protocol: "TCP", port: 8788 }],
      },
    ]);
  },

  "with the assistant on, each required value is named when it is missing"() {
    const what = {
      "secrets.assistant":
        "the name of a Secret you created, with keys assistant_model_key and assistant_meter_key",
      "assistant.image": "the sandbox image you built",
      "assistant.model": "the model's name",
      "assistant.openshell.url": "the https address of OpenShell's gateway",
      "assistant.openshell.tlsSecretName":
        "the name of a Secret you created, with keys ca.crt, tls.crt and tls.key",
      "assistant.meter.from[0].ipBlock.cidr":
        "the NetworkPolicy peers that reach the meter",
      "assistant.meter.tlsSecretName":
        "the name of a kubernetes.io/tls Secret you created",
    };
    for (const [key, words] of Object.entries(what)) {
      const [name] = key.split("[");
      failed(
        without(assistant, key),
        `${name} is required when assistant.enabled is true: ${words}`,
      );
    }
    rendered(assistantNoPolicy);
  },

  "assistant settings with the assistant off fail the render"() {
    for (const set of [
      "env.ASSISTANT_IDLE_SECONDS=600",
      ...assistant.filter(
        (s) => !minimal.includes(s) && s !== "assistant.enabled=true",
      ),
      "assistant.meter.url=https://aios.example.com",
      "assistant.modelCa.configMapName=model-ca",
    ]) {
      const [name] = set.split(/[=[]/);
      failed(
        [...minimal, set],
        `assistant.enabled is false and these are set: ${name}\\. Set`,
      );
    }
    // With no policy the peers are not required, and are named all the same.
    failed(
      [
        ...minimal,
        "networkPolicy.enabled=false",
        "assistant.meter.from[0].ipBlock.cidr=198.51.100.0/24",
      ],
      "these are set: assistant.meter.from\\. Set",
    );
    // All of them at once, each named once.
    failed(
      [
        ...without(modelCa, "assistant.enabled").filter(
          (s) => !s.startsWith("assistant.model="),
        ),
        "env.ASSISTANT_IDLE_SECONDS=600",
      ],
      "these are set: secrets.assistant, assistant.image, assistant.openshell.url, assistant.openshell.tlsSecretName, assistant.meter.tlsSecretName, assistant.meter.from, assistant.modelCa.configMapName, env.ASSISTANT_IDLE_SECONDS\\. Set",
    );
  },

  "the switch alone turns a working install off"() {
    const off = [
      ...without(modelCa, "assistant.enabled"),
      "assistant.enabled=false",
      "assistant.meter.url=https://aios.example.com",
      "env.ASSISTANT_IDLE_SECONDS=600",
      "env.ASSISTANT_PERSONAL_NOTES=true",
    ];
    assert.equal(rendered(off), rendered(minimal));
    // With no policy, no peers are needed.
    const noPolicy = "networkPolicy.enabled=false";
    assert.equal(
      rendered([
        ...without(assistantNoPolicy, "assistant.enabled"),
        "assistant.enabled=false",
      ]),
      rendered([...minimal, noPolicy]),
    );
    for (const set of assistant.filter((s) => !minimal.includes(s))) {
      const [key] = set.split("=");
      if (key === "assistant.enabled") continue;
      failed(without(off, key), "assistant.enabled is false and these are set");
    }
    const notes = (sets) => {
      const r = run("helm", [
        "install",
        "aios",
        chart,
        "--dry-run=client",
        ...sets.flatMap((s) => ["--set", s]),
      ]);
      assert.equal(r.status, 0, r.err);
      return r.out.slice(r.out.indexOf("NOTES:"));
    };
    const line =
      /The assistant is off\. Set assistant\.enabled to true to turn it on\./;
    assert.match(notes(off), line);
    assert.doesNotMatch(notes(minimal), line);
    assert.doesNotMatch(notes(assistant), line);
  },

  "personal notes without the model's operator fail the render"() {
    const personal = [...assistant, "env.ASSISTANT_PERSONAL_NOTES=true"];
    const message =
      "env.ASSISTANT_MODEL_OPERATOR is required when env.ASSISTANT_PERSONAL_NOTES is true";
    failed(personal, message);
    failed([...personal, "env.ASSISTANT_MODEL_OPERATOR=  "], message);
    // Helm reads 0 and false as a number and a boolean. The server gets text.
    for (const name of ["Example", "0", "false"]) {
      rendered([...personal, `env.ASSISTANT_MODEL_OPERATOR=${name}`]);
    }
    rendered([...assistant, "env.ASSISTANT_PERSONAL_NOTES=false"]);
  },

  "an operator line the server would refuse fails the render"() {
    const name = "env.ASSISTANT_MODEL_OPERATOR";
    const personal = [...assistant, "env.ASSISTANT_PERSONAL_NOTES=true"];
    for (const sets of [assistant, personal]) {
      // The first is what YAML's folded block, >, gives.
      for (const line of ["Example runs it.\n", "a\tb", "é".repeat(201)]) {
        failed([...sets, `${name}=${line}`], `${name} must be one line`);
      }
      rendered([...sets, `${name}=${"é".repeat(200)}`]);
    }
    failed([...assistant, `${name}=  `], `${name} must be one line`);
    rendered([...assistant, `${name}=`]);
  },

  "a model address the server would refuse fails the render"() {
    const name = "env.ASSISTANT_MODEL_BASE_URL";
    for (const url of [
      "http://llm.example.com",
      "llm.example.com",
      "false",
      "https://canary@llm.example.com",
      "https://canary:canary@llm.example.com/anthropic",
      "https://llm.example.com?canary=1",
      "https://llm.example.com/anthropic/v1/messages?canary=1",
      "https://llm.example.com/anthropic#canary",
      "https://llm canary",
    ]) {
      const sets = [...assistant, `${name}=${url}`];
      failed(sets, `${name} must be an https address with no user name`);
      // It may hold a password.
      assert.doesNotMatch(render(sets).err, /canary/);
    }
    for (const path of [
      "/v1",
      "/v1//",
      "/anthropic/v1/",
      "/v1/messages",
      "/v1/messages/count_tokens/",
    ]) {
      failed(
        [...assistant, `${name}=https://llm.example.com${path}`],
        `${name} must stop before /v1`,
      );
    }
    for (const url of [
      "https://v1",
      "https://llm.example.com/anthropic",
      "https://llm.example.com/xv1",
      "https://llm.example.com:8443/a@b",
      "https://gateway.ai.cloudflare.com/v1/account/gateway/anthropic",
    ]) {
      rendered([...assistant, `${name}=${url}`]);
    }
  },

  "env takes the assistant's other settings"() {
    const { app } = containers([
      ...assistant,
      "env.ASSISTANT_IDLE_SECONDS=900",
    ]);
    assert.equal(envValue(app, "ASSISTANT_IDLE_SECONDS"), "900");
  },

  "background runs outside 0 to 16 fail the render"() {
    const name = "ASSISTANT_BACKGROUND_RUNS";
    for (const n of [0, 1, 9, 10, 16]) {
      const { app } = containers([...assistant, `env.${name}=${n}`]);
      assert.equal(envValue(app, name), `${n}`);
    }
    // A values file may give the number in quotes.
    const quoted = (value) =>
      run("helm", [
        "template",
        "aios",
        chart,
        ...assistant.flatMap((s) => ["--set", s]),
        "--set-string",
        `env.${name}=${value}`,
      ]);
    assert.equal(quoted("16").status, 0, quoted("16").err);
    for (const value of ["-1", "17", "100", "1.5", "true", "two"]) {
      failed([...assistant, `env.${name}=${value}`], `/env/${name}`);
      assert.match(quoted(value).err, new RegExp(`/env/${name}`), value);
    }
  },

  "env refuses what the assistant's values set"() {
    for (const name of [
      "ASSISTANT_OPENSHELL_URL",
      "ASSISTANT_IMAGE",
      "ASSISTANT_MODEL",
      "ASSISTANT_METER_URL",
      "ASSISTANT_MODEL_CA",
      "ASSISTANT_MODEL_KEY",
      "ASSISTANT_METER_KEY",
    ]) {
      failed([...assistant, `env.${name}=x`], `properties '${name}'`);
    }
  },

  "the gateway's address, the image and the model reach the app container"() {
    const { app } = containers(assistant);
    assert.equal(
      envValue(app, "ASSISTANT_OPENSHELL_URL"),
      "https://openshell.openshell.svc.cluster.local:8080",
    );
    assert.equal(
      envValue(app, "ASSISTANT_IMAGE"),
      "registry.example.com/aios-assistant:1",
    );
    assert.equal(envValue(app, "ASSISTANT_MODEL"), "claude-haiku-5-5");
  },

  "the gateway's certificate reaches the app container and not the init container"() {
    const { migrate, app, volumes } = containers(assistant);
    const [volume] = volumes.filter(
      (v) => v.secret?.secretName === "aios-openshell-tls",
    );
    assert.equal(volume?.secret.defaultMode, 0o440);
    assert.deepEqual(
      volume.secret.items.map((i) => i.key),
      ["ca.crt", "tls.crt", "tls.key"],
    );
    // A whole folder: Kubernetes never renews a file mounted with subPath.
    assert.deepEqual(
      app.volumeMounts.filter((m) => m.name === volume.name),
      [
        {
          name: volume.name,
          mountPath: "/run/secrets/openshell-tls",
          readOnly: true,
        },
      ],
    );
    assert.ok(!mountNames(migrate).includes(volume.name), "migrate mounts it");
    for (const [name, file] of [
      ["ASSISTANT_OPENSHELL_CA", "ca.crt"],
      ["ASSISTANT_OPENSHELL_CERT", "tls.crt"],
      ["ASSISTANT_OPENSHELL_KEY", "tls.key"],
    ]) {
      assert.equal(envValue(app, name), `/run/secrets/openshell-tls/${file}`);
    }
  },

  "the meter's address is the Service's full name, or the one given"() {
    const url = (sets, ...args) => {
      const r = run("helm", [
        "template",
        "aios",
        chart,
        ...sets.flatMap((s) => ["--set", s]),
        ...args,
      ]);
      assert.equal(r.status, 0, r.err);
      const all = parseAllDocuments(r.out).map((d) => d.toJS());
      const [app] = all.find((d) => d?.kind === "Deployment").spec.template.spec
        .containers;
      const service = all.find((d) => d?.kind === "Service").metadata.name;
      return { url: envValue(app, "ASSISTANT_METER_URL"), service };
    };
    const made = url(
      [...assistant, "assistant.meter.port=9443"],
      "--namespace",
      "team",
    );
    assert.equal(
      made.url,
      `https://${made.service}.team.svc.cluster.local:9443`,
    );
    const given = "https://meter.example.com:8788";
    assert.equal(
      url([...assistant, `assistant.meter.url=${given}`]).url,
      given,
    );
  },

  "the model's authority is mounted and named only when set"() {
    const { migrate, app, volumes } = containers(modelCa);
    assert.equal(
      envValue(app, "ASSISTANT_MODEL_CA"),
      "/run/config/model-ca/ca.crt",
    );
    assert.deepEqual(volumes.find((v) => v.name === "model-ca")?.configMap, {
      name: "model-ca",
      items: [{ key: "ca.crt", path: "ca.crt" }],
    });
    assert.deepEqual(
      app.volumeMounts.filter((m) => m.name === "model-ca"),
      [{ name: "model-ca", mountPath: "/run/config/model-ca", readOnly: true }],
    );
    assert.ok(!mountNames(migrate).includes("model-ca"), "migrate mounts it");
    assert.doesNotMatch(rendered(assistant), /model-ca|ASSISTANT_MODEL_CA/);
  },

  // Each case was compared with parseAssistant in packages/core/src/config/assistant.ts. The chart is
  // stricter: https alone, and no user name, query, space or IPv6 address.
  "a value the server would refuse fails the render"() {
    const digest = `sha256:${"0".repeat(64)}`;
    const cases = {
      "assistant.openshell.url": {
        good: [
          "https://openshell",
          "https://openshell.openshell.svc.cluster.local.:8080",
          "https://openshell.1team:65535",
          "https://192.0.2.7:8080/path/",
        ],
        bad: [
          "http://openshell.example.com",
          "http://localhost:8080",
          "openshell.example.com:8080",
          "https://",
          "https://:8080",
          "https://openshell.example.com:65536",
          "https://openshell.example.com:port",
          "https://192.0.2.700",
          "https://a b",
          "https://[::1",
          "https://openshell.example.com ",
        ],
      },
      "assistant.meter.url": {
        good: ["https://aios.example.com", "https://192.0.2.7:8788/"],
        bad: [
          "http://aios.example.com",
          "http://localhost:8788",
          "http://host.openshell.internal:8788",
          "https://aios.example.com/v1",
          "https://aios.example.com?a=b",
          "https://aios.example.com:65536",
        ],
      },
      "assistant.image": {
        good: [
          "aios-assistant:1",
          "registry.example.com:5000/a/aios-assistant:1.0",
          `registry.example.com/aios-assistant@${digest}`,
          `aios-assistant:1@${digest}`,
          "aios-assistant:latest-1",
        ],
        bad: [
          "aios-assistant",
          "registry.example.com:5000/aios-assistant",
          "aios-assistant:",
          "aios-assistant:latest",
          "registry.example.com:5000/aios-assistant:latest",
        ],
      },
    };
    for (const [key, { good, bad }] of Object.entries(cases)) {
      const path = `/${key.replaceAll(".", "/")}`;
      for (const value of good) rendered([...assistant, `${key}=${value}`]);
      for (const value of bad) failed([...assistant, `${key}=${value}`], path);
    }
  },

  "CI's public log leaves out the gateway's command preview"() {
    // A line of OpenShell 0.1.14's gateway as run 51831651232 printed it, with another token.
    const before =
      "2026-12-25T18:52:02.483222Z  INFO openshell_server::grpc::sandbox: ExecSandboxInteractive (relay): command started sandbox_id=8ddebd42-7d96-40b4-b966-7b64c16f3c4a channel_id=d12f63c3-1402-4908-8c26-5c30d5161875 command_len=568 ";
    const preview = String.raw`command_preview=cd /sandbox && ANTHROPIC_BASE_URL=\'http://host.openshell.internal:41287\' ANTHROPIC_CUSTOM_HEADERS=\'x-aios-turn: t0ken`;
    const longer = String.raw`${preview}-and_more\' A=\"b c\" command_len=t0ken sh -c \'echo t0ken\'`;
    const after =
      " stdin_len=12 channel_id=d12f63c3-1402-4908-8c26-5c30d5161875";
    const other = "a line with no preview: command_len=5 x\n";
    const { status, out } = run(
      join(chart, "ci/public-log.pl"),
      [],
      `${before}${preview}\n${before}${longer}\n${before}${longer}${after}\n${other}${before}${preview}`,
    );
    assert.equal(status, 0);
    const kept = `${before}command_preview=[removed]`;
    assert.equal(out, `${kept}\n${kept}\n${kept}${after}\n${other}${kept}`);
  },

  "the chart's version is the server's"() {
    const c = parse(readFileSync(join(chart, "Chart.yaml"), "utf8"));
    const server = JSON.parse(
      readFileSync(join(root, "apps/server/package.json"), "utf8"),
    );
    assert.equal(c.version, server.version);
    assert.equal(c.appVersion, server.version);
  },

  "OpenShell gives a sandbox longer to start than the server waits"() {
    const values = parse(
      readFileSync(
        join(root, "deploy/assistant/openshell/values.yaml"),
        "utf8",
      ),
    );
    const grace =
      values.gatewayConfig["openshell.drivers.kubernetes"]
        .runtime_bootstrap_grace_seconds;
    const [, wait] =
      /api\.sandbox\.waitReady\(name, (\d+)/.exec(
        readFileSync(
          join(root, "apps/server/src/assistant/openshell.ts"),
          "utf8",
        ),
      ) ?? [];
    assert.ok(
      grace > Number(wait),
      `runtime_bootstrap_grace_seconds is ${grace}, and the server waits ${wait}`,
    );
  },

  "the example pins PostgreSQL 18"() {
    const example = readFileSync(
      join(root, "deploy/examples/cloudnative-pg.yaml"),
      "utf8",
    );
    const cluster = parseAllDocuments(example)
      .map((d) => d.toJS())
      .find((d) => d.kind === "Cluster");
    assert.ok(
      cluster.spec.imageName.includes(":18"),
      `imageName is ${cluster.spec.imageName}`,
    );
  },

  "the guide's commands are the kind job's"() {
    // The scripts as an operator would type them: kubectl and helm written out, and their folders as the guide's names.
    const job = ["openshell.sh", "assistant-test.sh"]
      .map((f) => readFileSync(join(chart, "ci", f), "utf8"))
      .join("\n")
      // A command left in a comment is not run.
      .replace(/^\s*#.*$/gm, "")
      .replace(/\\\n\s*/g, "")
      .replace(/(^|[\s(])k (?=\S)/gm, "$1kubectl ")
      .replace(/(^|[\s(])h (?=\S)/gm, "$1helm ")
      .replace(/^put (\S+) (".*")$/gm, "printf '%s' $2 >$1")
      .replace(
        /^secret (\S+) (.+)$/gm,
        (_, name, keys) =>
          `kubectl -n aios create secret generic ${name} ${keys
            .split(" ")
            .map((k) => `--from-file=${k}`)
            .join(" ")}`,
      )
      .replace(/\$\{1:\+-f "\$1"\} /g, "")
      .replace(/"\$tmp"\//g, "")
      .replace(/"\$tmp"/g, ".")
      .replace(/\$(tmp|s)\//g, "")
      .replace(/\$root\//g, "$checkout/")
      .replace(/\$openshell\//g, "$checkout/deploy/assistant/openshell/")
      // What the scripts put round a command an operator types bare.
      .replace(/^\s*\(umask 077 && (.*)\)$/gm, "$1")
      .replace(/^\s*if names="\$\((.*?)\)"; then .*$/gm, "$1")
      .replace(/ \| sed .*$/gm, "")
      .replace(/ >\/dev\/null$/gm, "");
    // The same file under the same name, quotes that hold no space, and spacing do not make two commands differ.
    const plain = (text) =>
      text
        .replace(/--from-file=([\w.-]+)="?\1"?/g, "--from-file=$1")
        .replace(/"([\w$./*-]+)"/g, "$1")
        .replace(/>\s+/g, ">")
        .replace(/[ \t]+/g, " ");
    // The secret function above is written out by hand, so it must still be what it was.
    assert.ok(
      job.includes('kubectl -n aios create secret generic "$name" ') &&
        job.includes('args+=("--from-file=$key=$key")'),
      "assistant-test.sh makes its Secrets another way now",
    );
    const guide = readFileSync(join(root, "deploy/ASSISTANT.md"), "utf8");
    const commands = [
      ...guide.matchAll(/<!-- kind-job -->\n\s*```sh\n([\s\S]*?)```/g),
    ]
      .flatMap(([, block]) => block.replace(/\\\n\s*/g, "").split("\n"))
      .map((line) => line.trim())
      .filter((line) => line !== "");
    // Exact, so a block that loses its marker is noticed. Change the number with the guide.
    assert.equal(commands.length, 27, "the guide's marked commands");
    // Whole lines: a flag or a key that only one of the two has makes a command another one.
    const lines = new Set(
      plain(job)
        .split("\n")
        .map((line) => line.trim()),
    );
    const missing = commands.filter((c) => !lines.has(plain(c)));
    assert.deepEqual(missing, [], "in the guide and not in the scripts");
  },

  "the OpenShell the guide installs is the SDK's version"() {
    // watch.mjs reads the SDK's version as the pin, so a chart left behind would run with nobody watching it.
    const { dependencies } = JSON.parse(
      readFileSync(join(root, "apps/server/package.json"), "utf8"),
    );
    const [, version] =
      /charts\/openshell:([^@\s]+)@/.exec(
        readFileSync(join(chart, "ci/openshell.sh"), "utf8"),
      ) ?? [];
    assert.ok(version, "no OpenShell chart version in openshell.sh");
    assert.equal(version, dependencies["@ai-openshell/sdk"]);
  },

  "the guide's values are the kind job's, and render"() {
    const guide = readFileSync(join(root, "deploy/ASSISTANT.md"), "utf8");
    const [, block] =
      /<!-- kind-job-values -->\n```yaml\n([\s\S]*?)```/.exec(guide) ?? [];
    assert.ok(block, "no values block in the guide");
    const text = block
      .replace("<image>", "registry.example.com/aios-assistant:1")
      .replace("<model>", "claude-haiku-5-5");
    // The test's own file, up to what only the test needs.
    const [operators] = readFileSync(
      join(chart, "ci/assistant-values.yaml"),
      "utf8",
    ).split("  # From here on, only what the test needs");
    const theirs = parse(operators);
    delete theirs.secrets.bootstrap;
    Object.assign(theirs.assistant, {
      image: "registry.example.com/aios-assistant:1",
      model: "claude-haiku-5-5",
    });
    assert.deepEqual(parse(text), theirs);
    const r = run(
      "helm",
      [
        "template",
        "aios",
        chart,
        ...minimal.flatMap((s) => ["--set", s]),
        "-f",
        "-",
      ],
      text,
    );
    assert.equal(r.status, 0, r.err);
    assert.match(r.out, /ASSISTANT_OPENSHELL_URL/);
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
