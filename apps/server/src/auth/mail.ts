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
  const transport = createTransport({
    url: smtp.url,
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
