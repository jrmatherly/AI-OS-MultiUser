export type Mailer = {
  send(msg: { to: string; subject: string; text: string }): Promise<void>;
};
