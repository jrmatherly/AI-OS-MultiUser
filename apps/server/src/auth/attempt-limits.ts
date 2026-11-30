import { createHmac, hkdfSync, randomBytes } from "node:crypto";
import { type Db, sql, withSystem } from "@aios/core";

export type Rule = { kind: string; max: number; windowMs: number };

const TEN_MINUTES = 10 * 60_000;
/** Failed password checks per account from clients without its device cookie. */
export const ACCOUNT: Rule = {
  kind: "account",
  max: 10,
  windowMs: TEN_MINUTES,
};
/** Failed password checks per device cookie. */
export const DEVICE: Rule = { kind: "device", max: 10, windowMs: TEN_MINUTES };
/** Reset mails per submitted email. */
export const RESET: Rule = { kind: "reset", max: 3, windowMs: 60 * 60_000 };

export const DEVICE_COOKIE = "aios.device";
export const DEVICE_TTL_SECONDS = 90 * 24 * 60 * 60;

/**
 * Fixed-window counters in `app.attempt_counts`, on `now`. Keys hold a keyed
 * hash of the email, so the table never holds what an attacker typed and a
 * dump does not say which addresses were tried.
 */
export function createAttemptLimits(deps: {
  db: Db;
  /** The current auth secret; a rotation starts every count afresh. */
  secret: string;
  now: () => number;
}) {
  const hashKey = Buffer.from(
    hkdfSync("sha256", deps.secret, "", "aios attempt-limit email", 32),
  );
  return {
    /** Trim, NFC and lower case. Plus tags and dots are kept: they can name different mailboxes. */
    emailHash: (email: string): string =>
      createHmac("sha256", hashKey)
        .update(email.trim().normalize("NFC").toLowerCase())
        .digest("hex"),

    /** Counts one attempt; returns the window's count, this attempt included. */
    consume(rule: Rule, id: string): Promise<number> {
      const now = new Date(deps.now());
      const expires = new Date(deps.now() + rule.windowMs);
      return withSystem(deps.db, async (trx) => {
        const r = await sql<{ count: number }>`
          insert into app.attempt_counts as a (key, count, expires_at)
          values (${`${rule.kind}:${id}`}, 1, ${expires})
          on conflict (key) do update set
            count = case when a.expires_at <= ${now} then 1 else a.count + 1 end,
            expires_at = case when a.expires_at <= ${now}
              then excluded.expires_at else a.expires_at end
          returning count`.execute(trx);
        // Last and skipping locked rows, so this transaction never waits while
        // holding a lock another one wants: no deadlock between two attempts.
        await sql`
          delete from app.attempt_counts where key in (
            select key from app.attempt_counts where expires_at <= ${now}
            for update skip locked)`.execute(trx);
        const count = r.rows[0]?.count;
        if (count === undefined) throw new Error("attempt count: no row");
        return count;
      });
    },

    async clear(rule: Rule, id: string): Promise<void> {
      await withSystem(deps.db, (trx) =>
        sql`delete from app.attempt_counts where key = ${`${rule.kind}:${id}`}`.execute(
          trx,
        ),
      );
    },

    /** A device cookie's value for the account: `<email hash>.<id>.<expiry ms>`, signed by the caller. */
    newDevice(emailHash: string): string {
      const expires = deps.now() + DEVICE_TTL_SECONDS * 1000;
      return `${emailHash}.${randomBytes(16).toString("base64url")}.${expires}`;
    },

    /** The id in a verified cookie value, if it names this account and has not expired. */
    deviceId(value: string | null | false, emailHash: string): string | null {
      if (typeof value !== "string") return null;
      const [hash, id, expires, ...rest] = value.split(".");
      if (rest.length > 0 || hash !== emailHash || !id) return null;
      return Number(expires) > deps.now() ? id : null;
    },
  };
}

export type AttemptLimits = ReturnType<typeof createAttemptLimits>;
