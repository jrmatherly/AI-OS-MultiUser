import { createTransport } from "nodemailer";

export type Mailer = {
  send(msg: { to: string; subject: string; text: string }): Promise<void>;
};

/** nodemailer's defaults (2 min to connect, 10 min idle) would hold a request open on a dead host. */
export const MAIL_TIMEOUT_MS = 10_000;

/** nodemailer's logger is off by default, so neither the URL nor a body is logged. */
export function createMailer(
  smtp: { url: string; from: string },
  timeoutMs = MAIL_TIMEOUT_MS,
): Mailer {
  // Node's own error for an unparsable URL prints it, password included.
  if (!URL.canParse(smtp.url)) {
    throw new Error(
      "SMTP_URL is not a valid URL. Percent-encode special characters in the user name and password.",
    );
  }
  const url = new URL(smtp.url);
  // nodemailer upgrades smtp:// only when the server offers STARTTLS, and
  // otherwise sends the password and the mail in the clear. Only requireTLS=false
  // or ignoreTLS=true on the URL turns that off, for a relay that has no TLS.
  // Written into the URL, because nodemailer lets the URL's values win.
  if (
    url.protocol === "smtp:" &&
    url.searchParams.get("requireTLS") !== "false" &&
    url.searchParams.get("ignoreTLS") !== "true"
  ) {
    url.searchParams.set("requireTLS", "true");
    url.searchParams.delete("ignoreTLS");
  }
  const transport = createTransport({
    url: url.href,
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
  });
  return {
    async send(msg) {
      await transport.sendMail({ ...msg, from: smtp.from });
    },
  };
}
