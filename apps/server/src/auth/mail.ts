import { createTransport } from "nodemailer";

export type Mailer = {
  send(msg: { to: string; subject: string; text: string }): Promise<void>;
};

/** nodemailer's logger is off by default, so neither the URL nor a body is logged. */
export function createMailer(smtp: { url: string; from: string }): Mailer {
  const transport = createTransport(smtp.url);
  return {
    async send(msg) {
      await transport.sendMail({ ...msg, from: smtp.from });
    },
  };
}
