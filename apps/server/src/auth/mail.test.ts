import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createMailer } from "./mail.js";

/** An SMTP server that offers AUTH and no STARTTLS, and records every line a client sends. */
async function plaintextSmtp(): Promise<{
  port: number;
  lines: string[];
  server: Server;
}> {
  const lines: string[] = [];
  const server = createServer((socket) => {
    let data = false;
    socket.write("220 test ESMTP\r\n");
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      for (const line of chunk.toString().split("\r\n").filter(Boolean)) {
        lines.push(line);
        if (data) {
          if (line === ".") {
            data = false;
            socket.write("250 queued\r\n");
          }
        } else if (/^EHLO/i.test(line)) {
          socket.write("250-test\r\n250 AUTH PLAIN LOGIN\r\n");
        } else if (/^AUTH/i.test(line)) {
          socket.write("235 ok\r\n");
        } else if (/^DATA/i.test(line)) {
          data = true;
          socket.write("354 go\r\n");
        } else if (/^QUIT/i.test(line)) {
          socket.end("221 bye\r\n");
        } else {
          socket.write("250 ok\r\n");
        }
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("port");
  return { port: address.port, lines, server };
}

it("an SMTP URL that cannot be parsed is refused without printing it", () => {
  let message = "";
  try {
    createMailer({
      url: "smtp://user:smtp-pass-canary@host:port",
      from: "AIOS <aios@example.com>",
    });
  } catch (e) {
    message = String(e) + JSON.stringify(e);
  }
  expect(message).toContain("SMTP_URL");
  expect(message).not.toContain("smtp-pass-canary");
});

describe("createMailer on a server with no STARTTLS", () => {
  let server: Server | undefined;
  afterEach(() => server?.close());
  const msg = { to: "to@example.com", subject: "s", text: "secret-link" };
  const from = "AIOS <aios@example.com>";

  it.each(["", "?ignoreTLS=false", "?requireTLS="])(
    "smtp://...%s refuses to send, and neither the password nor the mail leaves",
    async (query) => {
      const smtp = await plaintextSmtp();
      server = smtp.server;
      const mailer = createMailer({
        url: `smtp://user:smtp-pass-canary@127.0.0.1:${smtp.port}${query}`,
        from,
      });
      await expect(mailer.send(msg)).rejects.toThrow();
      const sent = smtp.lines.join("\n");
      expect(sent).not.toMatch(/^AUTH/im);
      expect(sent).not.toContain("secret-link");
      expect(sent).not.toContain(
        Buffer.from("smtp-pass-canary").toString("base64"),
      );
    },
  );

  it.each(["requireTLS=false", "ignoreTLS=true"])(
    "smtp://...?%s sends in the clear, as the URL asks",
    async (query) => {
      const smtp = await plaintextSmtp();
      server = smtp.server;
      const mailer = createMailer({
        url: `smtp://user:smtp-pass-canary@127.0.0.1:${smtp.port}?${query}`,
        from,
      });
      await mailer.send(msg);
      expect(smtp.lines.join("\n")).toContain("secret-link");
    },
  );
});
