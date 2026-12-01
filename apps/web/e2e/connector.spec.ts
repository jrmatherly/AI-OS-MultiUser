import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { EXPIRED_CONNECTION } from "../src/copy";
import { expect, test } from "./fixtures";
import { RETIRED_CLIENT } from "./seed";

// The client global-setup.ts seeds through AUTH_OAUTH_CLIENTS. Its redirect is loopback, so any port matches.
const CLIENT_ID = "e2e-app";
const ALL = [
  "notes:org:read",
  "notes:team:read",
  "notes:write",
  "offline_access",
];
const VERIFIER = randomBytes(32).toString("base64url");
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const HEADING = "Connect an app to your notes";

/** A loopback listener standing in for the client: resolves with the first callback's query. */
function listen(): Promise<{
  redirectUri: string;
  received: Promise<URLSearchParams>;
  close(): void;
}> {
  return new Promise((ready) => {
    let resolve: (q: URLSearchParams) => void = () => {};
    const received = new Promise<URLSearchParams>((r) => {
      resolve = r;
    });
    const server = createServer((req, res) => {
      resolve(new URL(req.url ?? "/", "http://127.0.0.1").searchParams);
      res.writeHead(200, { "content-type": "text/plain" }).end("done");
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      ready({
        redirectUri: `http://127.0.0.1:${port}/callback`,
        received,
        close: () => server.close(),
      });
    });
  });
}

const authorizeUrl = (
  baseURL: string,
  clientId: string,
  redirectUri: string,
  scopes = ALL,
) =>
  `/api/auth/oauth2/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: scopes.join(" "),
    state: "e2e-state",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: `${baseURL}/mcp`,
  })}`;

const consentShown = (page: Page) =>
  expect(page.getByRole("heading", { name: HEADING })).toBeVisible();

let client: Awaited<ReturnType<typeof listen>>;
test.beforeEach(async () => {
  client = await listen();
});
test.afterEach(() => client.close());

test("signed out: sign-in then consent then back to the client", async ({
  page,
  seedInfo,
  baseURL,
}) => {
  await page.goto(authorizeUrl(baseURL ?? "", CLIENT_ID, client.redirectUri));
  await expect(page).toHaveURL(/\/sign-in\?/);
  await page.getByLabel("Email").fill(seedInfo.users.alice.email);
  await page
    .getByLabel("Password", { exact: true })
    .fill(seedInfo.users.alice.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await consentShown(page);
  await expect(
    page.getByText("Registered by your administrator as e2e-app"),
  ).toBeVisible();
  await expect(page.getByRole("note")).toHaveText(
    "This app runs on your computer. Any program on this computer could show you this page. Approve only if you started this connection yourself, just now.",
  );
  await page.getByRole("button", { name: "Approve" }).click();
  const query = await client.received;
  expect(query.get("code")).toBeTruthy();
  expect(query.get("state")).toBe("e2e-state");
});

test("cancel returns an error to the client", async ({
  page,
  signInAs,
  baseURL,
}) => {
  await signInAs(page, "alice");
  await page.goto(authorizeUrl(baseURL ?? "", CLIENT_ID, client.redirectUri));
  await consentShown(page);
  await page.getByRole("button", { name: "Cancel" }).click();
  const query = await client.received;
  expect(query.get("error")).toBe("access_denied");
  expect(query.get("code")).toBeNull();
});

test("unticking write narrows the grant", async ({
  page,
  signInAs,
  baseURL,
  request,
}) => {
  await signInAs(page, "alice");
  await page.goto(authorizeUrl(baseURL ?? "", CLIENT_ID, client.redirectUri));
  await consentShown(page);
  // The last ticked read scope cannot be unticked.
  await page.getByLabel("Read organization notes").uncheck();
  await expect(page.getByLabel("Read your teams' notes")).toBeDisabled();
  await page.getByLabel("Read organization notes").check();
  await page.getByLabel("Create and change notes you may edit").uncheck();
  await page.getByRole("button", { name: "Approve" }).click();
  const code = (await client.received).get("code") ?? "";
  const token = await request.post("/api/auth/oauth2/token", {
    form: {
      grant_type: "authorization_code",
      code,
      code_verifier: VERIFIER,
      redirect_uri: client.redirectUri,
      client_id: CLIENT_ID,
      resource: `${baseURL}/mcp`,
    },
  });
  expect(token.status()).toBe(200);
  const { access_token } = (await token.json()) as { access_token: string };
  const claims = JSON.parse(
    Buffer.from(access_token.split(".")[1] ?? "", "base64url").toString(),
  ) as { scope: string };
  expect(claims.scope.split(" ").sort()).toEqual(
    ["notes:org:read", "notes:team:read", "offline_access"].sort(),
  );
});

test("a note the connector writes shows the app in its revisions", async ({
  page,
  signInAs,
  baseURL,
  request,
}) => {
  await signInAs(page, "alice");
  await page.goto(authorizeUrl(baseURL ?? "", CLIENT_ID, client.redirectUri));
  await consentShown(page);
  await page.getByRole("button", { name: "Approve" }).click();
  const code = (await client.received).get("code") ?? "";
  const token = await request.post("/api/auth/oauth2/token", {
    form: {
      grant_type: "authorization_code",
      code,
      code_verifier: VERIFIER,
      redirect_uri: client.redirectUri,
      client_id: CLIENT_ID,
      resource: `${baseURL}/mcp`,
    },
  });
  const { access_token } = (await token.json()) as { access_token: string };
  const call = await request.post("/mcp", {
    headers: {
      authorization: `Bearer ${access_token}`,
      accept: "application/json, text/event-stream",
    },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "create_note",
        arguments: {
          scope: "org",
          path: "connector/written.md",
          title: "Written by an app",
          body: "From the connector.",
        },
      },
    },
  });
  const raw = await call.text();
  const { result } = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw) as {
    result: { structuredContent: { id: string } };
  };
  await page.goto(`/notes/${result.structuredContent.id}`);
  await expect(
    page.getByRole("list", { name: "Revisions" }).getByRole("listitem"),
  ).toHaveText([/^Revision 1, .*, by you via e2e-app$/]);
});

test("connecting a second time asks again", async ({
  page,
  signInAs,
  baseURL,
}) => {
  await signInAs(page, "alice");
  const url = authorizeUrl(baseURL ?? "", CLIENT_ID, client.redirectUri);
  await page.goto(url);
  await consentShown(page);
  await page.getByRole("button", { name: "Approve" }).click();
  expect((await client.received).get("code")).toBeTruthy();
  // The listener answers before the browser has finished arriving there.
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/callback/);
  await page.goto(url);
  await expect(page).toHaveURL(/\/consent\?/);
  await consentShown(page);
});

test("connect, see it under Connected apps, disconnect it", async ({
  page,
  signInAs,
  baseURL,
  request,
}) => {
  await signInAs(page, "alice");
  await page.goto(authorizeUrl(baseURL ?? "", CLIENT_ID, client.redirectUri));
  await consentShown(page);
  await page.getByRole("button", { name: "Approve" }).click();
  const code = (await client.received).get("code") ?? "";
  const token = await request.post("/api/auth/oauth2/token", {
    form: {
      grant_type: "authorization_code",
      code,
      code_verifier: VERIFIER,
      redirect_uri: client.redirectUri,
      client_id: CLIENT_ID,
      resource: `${baseURL}/mcp`,
    },
  });
  const { refresh_token } = (await token.json()) as { refresh_token: string };

  await page.goto("/");
  await page.getByRole("link", { name: "Connected apps" }).click();
  const app = page
    .getByRole("list", { name: "Connected apps" })
    .getByRole("listitem")
    .filter({ hasText: "Test App" });
  await expect(app).toContainText(
    "Registered by your administrator as e2e-app",
  );
  await expect(app).toContainText("Read organization notes");
  await expect(app).toContainText("Stay connected until you disconnect it");
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations).toEqual([]);

  await app.getByRole("button", { name: "Disconnect" }).click();
  await expect(
    page.getByText("It can keep working for up to 5 minutes."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Disconnect Test App" }).click();
  await expect(page.getByRole("status")).toHaveText("Disconnected Test App.");
  await expect(
    page.getByText("No app is connected to your notes."),
  ).toBeVisible();
  const refreshed = await request.post("/api/auth/oauth2/token", {
    form: {
      grant_type: "refresh_token",
      refresh_token,
      client_id: CLIENT_ID,
      resource: `${baseURL}/mcp`,
    },
  });
  expect(refreshed.status()).toBe(400);
});

test("the consent page passes axe", async ({ page, signInAs, baseURL }) => {
  await signInAs(page, "alice");
  await page.goto(authorizeUrl(baseURL ?? "", CLIENT_ID, client.redirectUri));
  await consentShown(page);
  await expect(page.getByText("Test App")).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations).toEqual([]);
});

test("a client the server cannot read shows the reason", async ({
  page,
  baseURL,
}) => {
  await page.goto(
    authorizeUrl(
      baseURL ?? "",
      "https://unreachable.invalid/metadata.json",
      client.redirectUri,
    ),
  );
  await expect(
    page.getByText(
      "This app could not be identified. The server could not read unreachable.invalid.",
    ),
  ).toBeVisible();
});

test("a client from an unlisted host shows the reason", async ({
  page,
  baseURL,
}) => {
  await page.goto(
    authorizeUrl(
      baseURL ?? "",
      "https://other.example.com/c.json",
      client.redirectUri,
    ),
  );
  await expect(
    page.getByText(
      "This server does not accept apps from other.example.com. Ask your administrator.",
    ),
  ).toBeVisible();
});

/** The page's address with its signature altered, as an expired or forged one is refused. */
const tampered = (url: string) => {
  const u = new URL(url);
  u.searchParams.set("sig", `x${u.searchParams.get("sig")}`);
  return u.toString();
};

test("a tampered connection link says it expired and sign-in still works", async ({
  page,
  seedInfo,
  baseURL,
}) => {
  await page.goto(authorizeUrl(baseURL ?? "", CLIENT_ID, client.redirectUri));
  await expect(page).toHaveURL(/\/sign-in\?.*sig=/);
  await page.goto(tampered(page.url()));
  const signIn = async () => {
    await page.getByLabel("Email").fill(seedInfo.users.alice.email);
    await page
      .getByLabel("Password", { exact: true })
      .fill(seedInfo.users.alice.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  };
  await signIn();
  await expect(page.getByRole("alert")).toHaveText(EXPIRED_CONNECTION);
  await expect(page).toHaveURL(/\/sign-in$/);
  await signIn();
  await expect(
    page.getByRole("navigation").getByText("Organization"),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

test("a tampered connection link says it expired on single sign-on too", async ({
  page,
  baseURL,
}) => {
  await page.goto(authorizeUrl(baseURL ?? "", CLIENT_ID, client.redirectUri));
  await expect(page).toHaveURL(/\/sign-in\?.*sig=/);
  await page.goto(tampered(page.url()));
  await page
    .getByRole("button", { name: "Sign in with Identity provider one" })
    .click();
  await expect(page.getByRole("alert")).toHaveText(EXPIRED_CONNECTION);
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("an expired consent says so", async ({ page, signInAs, baseURL }) => {
  await signInAs(page, "alice");
  await page.goto(authorizeUrl(baseURL ?? "", CLIENT_ID, client.redirectUri));
  await consentShown(page);
  await page.goto(tampered(page.url()));
  await consentShown(page);
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("alert")).toHaveText(EXPIRED_CONNECTION);
});

for (const [name, clientId, redirectUri, sentence] of [
  [
    "a disabled app says so",
    RETIRED_CLIENT,
    undefined,
    "This app has been turned off by your administrator.",
  ],
  [
    "an app asking for an unregistered return address says so",
    CLIENT_ID,
    "https://elsewhere.example.com/callback",
    "This app asked to return to an address it is not registered for. Ask your administrator.",
  ],
  [
    "an app this server does not know says so",
    "no-such-app",
    undefined,
    "This server does not know this app. Ask your administrator.",
  ],
] as const) {
  test(name, async ({ page, signInAs, baseURL }) => {
    await signInAs(page, "alice");
    await page.goto(
      authorizeUrl(baseURL ?? "", clientId, redirectUri ?? client.redirectUri),
    );
    await expect(page).toHaveURL(/\/sign-in\?error=/);
    await expect(page.getByRole("alert")).toHaveText(sentence);
  });
}
