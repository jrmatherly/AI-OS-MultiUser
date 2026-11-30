// Runs against a real SMTP server, Mailpit, when TEST_SMTP_URL and TEST_MAILPIT_API are set:
//
//   podman run -d --rm --name aios-mailpit -p 127.0.0.1:41025:1025 -p 127.0.0.1:48025:8025 \
//     -e MP_SMTP_AUTH="aios:test-smtp-pass" -e MP_SMTP_REQUIRE_STARTTLS=true -e MP_ENABLE_CHAOS=true \
//     -e MP_SMTP_TLS_CERT=sans:localhost -e MP_SMTP_TLS_KEY=sans:localhost \
//     docker.io/axllent/mailpit:v1.34.0
//   TEST_SMTP_URL=smtp://aios:test-smtp-pass@localhost:41025 TEST_MAILPIT_API=http://localhost:48025
//
// Mailpit then requires AUTH and STARTTLS, with a self-signed certificate it makes for localhost
// on each start. One listener cannot also serve implicit TLS, so smtps:// is not covered here.
// Only the case through createInvite touches a database, so only it runs per engine.
import { randomBytes } from "node:crypto";
import { connect, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import {
  getCACertificates,
  setDefaultCACertificates,
  connect as tlsConnect,
} from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forEachServerEngine } from "../testing/kit.js";
import { createInvite } from "./invites.js";
import { createMailer } from "./mail.js";

const SMTP_URL = process.env.TEST_SMTP_URL;
const MAILPIT_API = process.env.TEST_MAILPIT_API;
const FROM = "AIOS <aios@example.com>";

type Address = { Name: string; Address: string };
type Received = { From: Address; To: Address[]; Subject: string; Text: string };

const unique = (tag: string) =>
  `${tag}-${randomBytes(6).toString("hex")}@example.com`;

async function api(path: string, init?: RequestInit): Promise<Response> {
  const r = await fetch(`${MAILPIT_API}${path}`, init);
  if (!r.ok)
    throw new Error(`mailpit: ${init?.method ?? "GET"} ${path}: ${r.status}`);
  return r;
}

/** The one message Mailpit holds for `to`, as it parsed it. */
async function receivedFor(to: string): Promise<Received> {
  const query = encodeURIComponent(`to:"${to}"`);
  for (let i = 0; i < 50; i++) {
    const { messages } = (await (
      await api(`/api/v1/search?query=${query}`)
    ).json()) as { messages: { ID: string }[] };
    if (messages.length > 0) {
      expect(messages).toHaveLength(1);
      return (
        await api(`/api/v1/message/${messages[0]?.ID}`)
      ).json() as Promise<Received>;
    }
    await sleep(100);
  }
  throw new Error(`mailpit: no message for ${to}`);
}

async function countFor(to: string): Promise<number> {
  const query = encodeURIComponent(`to:"${to}"`);
  const body = (await (await api(`/api/v1/search?query=${query}`)).json()) as {
    messages: unknown[];
  };
  return body.messages.length;
}

type Trigger = "Sender" | "Recipient" | "Authentication";

async function chaos(trigger: Trigger, errorCode: number): Promise<void> {
  await api("/api/v1/chaos", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      [trigger]: { ErrorCode: errorCode, Probability: 100 },
    }),
  });
}

async function calm(): Promise<void> {
  const off = { ErrorCode: 451, Probability: 0 };
  await api("/api/v1/chaos", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      Sender: off,
      Recipient: off,
      Authentication: { ...off, ErrorCode: 535 },
    }),
  });
}

/** The reply to the last command: complete once a line has a space after its code. */
function reply(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    const onData = (chunk: Buffer) => {
      text += chunk.toString("latin1");
      if (/(^|\n)\d{3} [^\n]*\r\n$/.test(text)) {
        socket.off("data", onData);
        resolve(text);
      }
    };
    socket.on("data", onData);
    socket.once("error", reject);
  });
}

/** The certificate the server shows after STARTTLS, read without trusting it. */
async function startTlsCertificate(
  host: string,
  port: number,
): Promise<string> {
  const socket = connect(port, host);
  await reply(socket);
  socket.write("EHLO test\r\n");
  await reply(socket);
  socket.write("STARTTLS\r\n");
  expect(await reply(socket)).toMatch(/^220 /);
  const tls = tlsConnect({
    socket,
    servername: host,
    rejectUnauthorized: false,
  });
  await new Promise((resolve, reject) => {
    tls.once("secureConnect", resolve);
    tls.once("error", reject);
  });
  const pem = tls.getPeerX509Certificate()?.toString();
  tls.destroy();
  if (pem === undefined) throw new Error("mailpit: no certificate");
  return pem;
}

/** `JSON.stringify` drops an Error's own non-enumerable fields, so name them. */
const allOf = (e: unknown) =>
  JSON.stringify(
    e,
    e instanceof Error ? Object.getOwnPropertyNames(e) : undefined,
  );

/** SMTP carries CRLF line ends; the mailer is given LF. */
const lf = (text: string) => text.replaceAll("\r\n", "\n").trimEnd();

const failureOf = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );

// CI sets both, so a variable lost from ci.yml or turbo.json fails the run there.
if (process.env.CI && !(SMTP_URL && MAILPIT_API)) {
  throw new Error("CI must set TEST_SMTP_URL and TEST_MAILPIT_API");
}
const gated = SMTP_URL && MAILPIT_API ? describe : describe.skip;
const reason =
  SMTP_URL && MAILPIT_API ? "" : " (TEST_SMTP_URL or TEST_MAILPIT_API not set)";

gated(`createMailer against Mailpit${reason}`, () => {
  const url = new URL(SMTP_URL ?? "smtp://unset");
  const password = decodeURIComponent(url.password);
  const withUrl = (change: (u: URL) => void) => {
    const u = new URL(url);
    change(u);
    return u.toString();
  };
  const mailer = createMailer({ url: url.toString(), from: FROM });

  beforeAll(calm);
  afterAll(calm);

  it("an untrusted certificate fails closed and nothing is delivered", async () => {
    const to = unique("untrusted");
    const error = await failureOf(mailer.send({ to, subject: "s", text: "t" }));
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toMatch(/self[- ]signed certificate/);
    expect(await countFor(to)).toBe(0);
  });

  describe("with Mailpit's certificate trusted, as NODE_EXTRA_CA_CERTS would", () => {
    const defaults = getCACertificates("default");
    beforeAll(async () => {
      const pem = await startTlsCertificate(url.hostname, Number(url.port));
      setDefaultCACertificates([...defaults, pem]);
    });
    afterAll(() => setDefaultCACertificates(defaults));

    it("delivers over STARTTLS with AUTH: recipient, From name, subject and body", async () => {
      const to = unique("plain");
      const text = "First line.\n\nSecond line.";
      await mailer.send({ to, subject: "Hello from AIOS", text });
      const m = await receivedFor(to);
      expect(m.To.map((a) => a.Address)).toEqual([to]);
      expect(m.From).toEqual({ Name: "AIOS", Address: "aios@example.com" });
      expect(m.Subject).toBe("Hello from AIOS");
      expect(lf(m.Text)).toBe(text);
    });

    it("with STARTTLS turned off the server refuses the session, so the delivery above used it", async () => {
      const to = unique("no-starttls");
      const plain = createMailer({
        url: withUrl((u) => u.searchParams.set("ignoreTLS", "true")),
        from: FROM,
      });
      const error = await failureOf(
        plain.send({ to, subject: "s", text: "t" }),
      );
      expect(error).toMatchObject({ responseCode: 530 });
      expect(allOf(error)).not.toContain(password);
      expect(await countFor(to)).toBe(0);
    });

    it("a wrong password is refused and the error holds neither password", async () => {
      const to = unique("wrong-pass");
      const wrong = "wrong-smtp-pass-xyz";
      const bad = createMailer({
        url: withUrl((u) => {
          u.password = wrong;
        }),
        from: FROM,
      });
      const error = await failureOf(bad.send({ to, subject: "s", text: "t" }));
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).toMatch(/\b535\b|authentication/i);
      expect(allOf(error)).not.toContain(wrong);
      expect(allOf(error)).not.toContain(password);
      expect(await countFor(to)).toBe(0);
    });

    it("without credentials nothing is delivered", async () => {
      const to = unique("no-auth");
      const anonymous = createMailer({
        url: withUrl((u) => {
          u.username = "";
          u.password = "";
        }),
        from: FROM,
      });
      expect(
        await failureOf(anonymous.send({ to, subject: "s", text: "t" })),
      ).toBeInstanceOf(Error);
      expect(await countFor(to)).toBe(0);
    });

    it("a long link with a token arrives byte for byte after MIME encoding", async () => {
      const to = unique("long-link");
      const token = randomBytes(48).toString("base64url");
      // Longer than a 76-character MIME line, with the `=`, `&` and `%` that quoted-printable escapes.
      const link = `https://aios.example.com/reset-password/${token}?callbackURL=%2Fsettings%3Ftab%3Dsecurity&state=${token.slice(0, 20)}`;
      expect(link.length).toBeGreaterThan(152);
      await mailer.send({
        to,
        subject: "Link",
        text: `Open this link:\n\n${link}\n\nIt expires soon.`,
      });
      const m = await receivedFor(to);
      expect(m.Text.match(/https:\/\/\S+/)?.[0]).toBe(link);
    });

    it("a non-ASCII subject, sender name and recipient name round-trip", async () => {
      const to = unique("utf8");
      const subject = "Einladung für Zoë: 招待状 ✓";
      const accented = createMailer({
        url: url.toString(),
        from: "Ærøskøbing AIOS <aios@example.com>",
      });
      await accented.send({
        to: `Zoë Ålund <${to}>`,
        subject,
        text: "Grüße, 你好",
      });
      const m = await receivedFor(to);
      expect(m.Subject).toBe(subject);
      expect(m.From.Name).toBe("Ærøskøbing AIOS");
      expect(m.To).toEqual([{ Name: "Zoë Ålund", Address: to }]);
      expect(lf(m.Text)).toBe("Grüße, 你好");
    });

    for (const [trigger, code, stage] of [
      ["Recipient", 451, "RCPT"],
      ["Recipient", 550, "RCPT"],
      ["Sender", 554, "MAIL FROM"],
    ] as const) {
      it(`a ${code} reply at ${stage} rejects send, and the error holds no password`, async () => {
        const to = unique(`chaos-${code}`);
        await chaos(trigger, code);
        let error: unknown;
        try {
          error = await failureOf(mailer.send({ to, subject: "s", text: "t" }));
        } finally {
          await calm();
        }
        expect(error).toBeInstanceOf(Error);
        expect(error).toMatchObject({ responseCode: code });
        expect(allOf(error)).not.toContain(password);
        expect(await countFor(to)).toBe(0);
      });
    }

    forEachServerEngine("an invitation mailed through Mailpit", (get) => {
      it("arrives with the link createInvite returned, and that link accepts it", async () => {
        const kit = get();
        const email = unique("invitee");
        const deps = { ...kit.deps, mail: mailer };
        const r = await createInvite(deps, kit.users.admin, {
          email,
          role: "member",
        });
        expect(r.mailed).toBe(true);
        const m = await receivedFor(email);
        expect(m.Subject).toBe("You have been invited");
        const link = m.Text.match(/https?:\/\/\S+/)?.[0];
        expect(link).toBe(r.link);
        const accepted = await kit.request(
          null,
          "POST",
          `/api${new URL(link ?? "").pathname}`,
          { name: "Invitee", password: "invitee-secret-1" },
        );
        expect(accepted.status).toBe(200);
        expect(accepted.headers.getSetCookie().length).toBeGreaterThan(0);
      });
    });
  });
});
