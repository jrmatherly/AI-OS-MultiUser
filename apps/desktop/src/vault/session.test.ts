import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { expect, test, vi } from "vitest";
import type { Keychain } from "../secrets.js";
import {
  checkValueOf,
  MistypedRecoveryKeyError,
  recoveryKeyOf,
  WrongPassphraseError,
  WrongRecoveryKeyError,
} from "./key.js";
import { keyFilePath } from "./keyfile.js";
import { memoryRemote } from "./memory-remote.js";
import { RemoteError } from "./remote.js";
import {
  createVaultSession,
  KeyNotThisVaultError,
  PassphraseRuleError,
} from "./session.js";
import { VaultLockedError } from "./store.js";

const PASS = "a long vault passphrase";
const PASS2 = "another long passphrase";
const ORIGIN = "https://aios.example.com";
// More than two real Argon2id derivations: a CI runner takes longer than the default 5 s.
const SLOW = 30_000;
// Every test here may run real Argon2id at 64 MiB, which a CI runner takes seconds over.
vi.setConfig({ testTimeout: SLOW });

const reversed = (b: Buffer) => Buffer.from(b).reverse();
const keychain: Keychain = {
  available: () => true,
  seal: (text) => reversed(Buffer.from(text)),
  open: (sealed) => reversed(sealed).toString(),
};

/** A server, and a function that makes a device of it: its own folder, origin and keys. */
function setUp() {
  const { remote, server } = memoryRemote();
  const device = (o: { origin?: () => string | undefined } = {}) => {
    const userData = mkdtempSync(join(tmpdir(), "aios-vault-session-"));
    const keys: Buffer[] = [];
    const reasons: string[] = [];
    const session = createVaultSession({
      remote,
      keychain,
      userData,
      origin: o.origin ?? (() => ORIGIN),
      newKey: () => {
        const k = randomBytes(32);
        keys.push(k);
        return k;
      },
    });
    session.locked((r) => reasons.push(r));
    const file = keyFilePath(userData, ORIGIN, "u1");
    const files = () =>
      existsSync(join(userData, "vault"))
        ? readdirSync(join(userData, "vault")).sort()
        : [];
    return { session, keys, reasons, file, files, userData };
  };
  return { remote, server, device };
}

/** A device with a vault set up and open. */
async function opened(t = setUp()) {
  const d = t.device();
  const { recoveryKey } = await d.session.begin(PASS);
  await d.session.confirm(recoveryKey);
  return { ...t, d, recoveryKey };
}

const noteAt = (path: string, body = "body") => ({
  path,
  title: path,
  tags: [],
  body,
});
const sentSince = (server: { calls: { name: string }[] }, from: number) =>
  server.calls.slice(from).map((c) => c.name);
const isZero = (b: Buffer | undefined) => b?.every((x) => x === 0);

test("a new vault writes no file and sends nothing until the recovery key is typed back", async () => {
  const t = setUp();
  const d = t.device();
  const { recoveryKey } = await d.session.begin(PASS);
  expect(sentSince(t.server, 0)).toEqual(["whoAmI"]);
  expect(d.files()).toEqual([]);
  await d.session.confirm(recoveryKey);
  expect(sentSince(t.server, 0)).toContain("create");
  expect(existsSync(d.file)).toBe(true);
  expect(await d.session.state()).toMatchObject({ kind: "unlocked" });
});

test("a mistyped recovery key at confirm makes no vault", async () => {
  const t = setUp();
  const d = t.device();
  const { recoveryKey } = await d.session.begin(PASS);
  const slip = `${recoveryKey[0] === "A" ? "B" : "A"}${recoveryKey.slice(1)}`;
  await expect(d.session.confirm(slip)).rejects.toBeInstanceOf(
    MistypedRecoveryKeyError,
  );
  await expect(
    d.session.confirm(recoveryKeyOf(randomBytes(32))),
  ).rejects.toBeInstanceOf(MistypedRecoveryKeyError);
  expect(sentSince(t.server, 0)).not.toContain("create");
  expect(t.server.checkValue).toBeNull();
  expect(d.files()).toEqual([]);
});

test("confirm sends the check value and nothing else of the key", async () => {
  const t = setUp();
  const d = t.device();
  const { recoveryKey } = await d.session.begin(PASS);
  await d.session.confirm(recoveryKey);
  await d.session.store().save(noteAt("n.md", "a body"));
  const key = Buffer.from(d.keys[0] ?? []);
  expect(t.server.checkValue).toEqual(checkValueOf(key, "u1"));
  // Every argument of every call, as raw bytes and as JSON with bytes in base64.
  const sent = Buffer.concat(
    t.server.calls.flatMap((c) =>
      c.args.flatMap((a) => [
        Buffer.isBuffer(a) ? a : Buffer.alloc(0),
        Buffer.from(
          JSON.stringify(a ?? null, (_, v) =>
            v?.type === "Buffer"
              ? Buffer.from(v.data).toString("base64")
              : Buffer.isBuffer(v)
                ? v.toString("base64")
                : v,
          ),
        ),
      ]),
    ),
  );
  const secrets = [key, Buffer.from(recoveryKey), Buffer.from(PASS)];
  secrets.push(Buffer.from(recoveryKey.replaceAll("-", "")));
  for (const s of secrets) {
    for (const form of [
      s,
      Buffer.from(s.toString("hex")),
      Buffer.from(s.toString("base64")),
      Buffer.from(s.toString("base64url")),
    ]) {
      expect(sent.includes(form)).toBe(false);
    }
  }
});

test(
  "a second device with no key file is asked for the recovery key, and the right one opens the notes of the first",
  async () => {
    const t = await opened();
    await t.d.session.store().save(noteAt("first.md", "from the first"));
    const second = t.device();
    expect(await second.session.state()).toEqual({ kind: "needs-recovery" });
    await second.session.recover(t.recoveryKey, PASS2);
    expect(
      second.session
        .store()
        .list()
        .map((n) => n.path),
    ).toEqual(["first.md"]);
    second.session.lock();
    await second.session.unlock(PASS2);
    expect(second.session.store().list().length).toBe(1);
  },
  SLOW,
);

test("a well-formed recovery key of another vault is refused", async () => {
  const t = await opened();
  const second = t.device();
  await expect(
    second.session.recover(recoveryKeyOf(randomBytes(32)), PASS),
  ).rejects.toBeInstanceOf(WrongRecoveryKeyError);
  expect(second.files()).toEqual([]);
});

test("a wrong passphrase is refused and the store stays closed", async () => {
  const t = await opened();
  t.d.session.lock();
  await expect(t.d.session.unlock(PASS2)).rejects.toBeInstanceOf(
    WrongPassphraseError,
  );
  expect(() => t.d.session.store()).toThrow(VaultLockedError);
  expect(await t.d.session.state()).toEqual({ kind: "locked" });
});

test("a key file whose key the server's check value does not match is refused and left in place", async () => {
  const t = await opened();
  t.d.session.lock();
  const before = readFileSync(t.d.file);
  const names = t.d.files();
  t.server.checkValue = randomBytes(32);
  await expect(t.d.session.unlock(PASS)).rejects.toBeInstanceOf(
    KeyNotThisVaultError,
  );
  expect(readFileSync(t.d.file)).toEqual(before);
  expect(t.d.files()).toEqual(names);
  expect(() => t.d.session.store()).toThrow(VaultLockedError);
});

test("a server that says there is no vault to a device with a key file gives orphan-key, never none", async () => {
  const t = await opened();
  t.d.session.lock();
  t.server.checkValue = null;
  expect(await t.d.session.state()).toEqual({ kind: "orphan-key" });
  t.d.session.retireKey();
  expect(existsSync(t.d.file)).toBe(false);
  expect(t.d.files().length).toBe(1);
  expect(await t.d.session.state()).toEqual({ kind: "none", enabled: true });
});

test("recover on a device that holds an older key file keeps that file beside the new one", async () => {
  const t = await opened();
  t.d.session.lock();
  const older = readFileSync(t.d.file);
  const newer = randomBytes(32);
  t.server.checkValue = checkValueOf(newer, "u1");
  await t.d.session.recover(recoveryKeyOf(newer), PASS);
  const [current, old] = t.d.files();
  expect(old).toMatch(/\.bin\.old-/);
  expect(readFileSync(join(t.d.userData, "vault", old ?? ""))).toEqual(older);
  expect(join(t.d.userData, "vault", current ?? "")).toBe(t.d.file);
  expect(await t.d.session.state()).toMatchObject({ kind: "unlocked" });
});

test(
  "the recovery key is shown again for the right passphrase and refused for a wrong one",
  async () => {
    const t = await opened();
    expect(await t.d.session.recoveryKey(PASS)).toBe(t.recoveryKey);
    await expect(t.d.session.recoveryKey(PASS2)).rejects.toBeInstanceOf(
      WrongPassphraseError,
    );
  },
  SLOW,
);

test(
  "a changed passphrase opens the vault and the old one does not",
  async () => {
    const t = await opened();
    await t.d.session.changePassphrase(PASS, PASS2);
    t.d.session.lock();
    await expect(t.d.session.unlock(PASS)).rejects.toBeInstanceOf(
      WrongPassphraseError,
    );
    await t.d.session.unlock(PASS2);
    expect(await t.d.session.state()).toMatchObject({ kind: "unlocked" });
  },
  SLOW,
);

test("a confirm the server answers VAULT_EXISTS throws it, drops the held key, writes no file and leaves needs-recovery", async () => {
  const t = setUp();
  const d = t.device();
  const { recoveryKey } = await d.session.begin(PASS);
  t.server.checkValue = randomBytes(32);
  await expect(d.session.confirm(recoveryKey)).rejects.toMatchObject({
    code: "VAULT_EXISTS",
  });
  expect(isZero(d.keys[0])).toBe(true);
  expect(d.files()).toEqual([]);
  expect(await d.session.state()).toEqual({ kind: "needs-recovery" });
  await expect(d.session.confirm(recoveryKey)).rejects.toBeInstanceOf(
    VaultLockedError,
  );
});

test("a passphrase that breaks the rule is refused at begin, recover and changePassphrase with the rule's sentence, and nothing is written or sent after whoAmI", async () => {
  const t = await opened();
  const before = readFileSync(t.d.file);
  const second = t.device();
  for (const call of [
    () => second.session.begin("too short"),
    () => second.session.recover(t.recoveryKey, "too short"),
    () => t.d.session.changePassphrase(PASS, "too short"),
  ]) {
    const from = t.server.calls.length;
    const e = await call().catch((e: unknown) => e);
    expect(e).toBeInstanceOf(PassphraseRuleError);
    expect((e as Error).message).toBe("Use at least 14 characters.");
    expect(sentSince(t.server, from)).toEqual(["whoAmI"]);
  }
  expect(second.files()).toEqual([]);
  expect(readFileSync(t.d.file)).toEqual(before);
});

test('lock("system") tells the listener system, zero-fills the key and empties the store, and lock("session-changed") tells it that', async () => {
  const t = await opened();
  const store = t.d.session.store();
  await store.save(noteAt("n.md"));
  t.d.session.lock("system");
  expect(t.d.reasons).toEqual(["system"]);
  expect(isZero(t.d.keys[0])).toBe(true);
  expect(() => store.list()).toThrow(VaultLockedError);
  await t.d.session.unlock(PASS);
  t.d.session.lock("session-changed");
  expect(t.d.reasons).toEqual(["system", "session-changed"]);
});

test("a lock while a save waits for the server lets the sent save answer, and a lock while a restore waits throws VaultLockedError and sends nothing more", async () => {
  const t = await opened();
  const release = t.server.hold("insert");
  const saving = t.d.session.store().save(noteAt("held.md", "sent"));
  await expect.poll(() => sentSince(t.server, 0)).toContain("insert");
  t.d.session.lock();
  release();
  const saved = await saving;
  expect(saved.body).toBe("sent");
  await t.d.session.unlock(PASS);
  const store = t.d.session.store();
  expect(store.read(saved.id)?.body).toBe("sent");
  await store.remove(saved.id);
  const releaseDeleted = t.server.hold("deleted");
  const restoring = store.restore(saved.id);
  await expect.poll(() => sentSince(t.server, 0).at(-1)).toBe("deleted");
  const from = t.server.calls.length;
  t.d.session.lock();
  releaseDeleted();
  await expect(restoring).rejects.toBeInstanceOf(VaultLockedError);
  expect(sentSince(t.server, from)).toEqual([]);
});

test("a lock after begin drops the held key, and the state is none", async () => {
  const t = setUp();
  const d = t.device();
  const { recoveryKey } = await d.session.begin(PASS);
  d.session.lock();
  expect(isZero(d.keys[0])).toBe(true);
  expect(await d.session.state()).toEqual({ kind: "none", enabled: true });
  await expect(d.session.confirm(recoveryKey)).rejects.toBeInstanceOf(
    VaultLockedError,
  );
});

test("a lock while changePassphrase waits for the server writes no key file", async () => {
  const t = await opened();
  const before = readFileSync(t.d.file);
  const names = t.d.files();
  const release = t.server.hold("whoAmI");
  const changing = t.d.session.changePassphrase(PASS, PASS2);
  await expect.poll(() => sentSince(t.server, 0).at(-1)).toBe("whoAmI");
  t.d.session.lock();
  release();
  await expect(changing).rejects.toBeInstanceOf(VaultLockedError);
  expect(readFileSync(t.d.file)).toEqual(before);
  expect(t.d.files()).toEqual(names);
});

test("a lock while begin waits for the server makes no key", async () => {
  const t = setUp();
  const d = t.device();
  const release = t.server.hold("whoAmI");
  const beginning = d.session.begin(PASS);
  await expect.poll(() => sentSince(t.server, 0)).toEqual(["whoAmI"]);
  d.session.lock();
  release();
  await expect(beginning).rejects.toBeInstanceOf(VaultLockedError);
  await expect(
    d.session.confirm(recoveryKeyOf(d.keys[0] ?? randomBytes(32))),
  ).rejects.toBeInstanceOf(VaultLockedError);
});

test("a key file this app cannot read asks for the vault recovery key, and recovering keeps that file beside the new one", async () => {
  const t = await opened();
  t.d.session.lock();
  const unreadable = randomBytes(64);
  writeFileSync(t.d.file, unreadable);
  expect(await t.d.session.state()).toEqual({ kind: "needs-recovery" });
  await t.d.session.recover(t.recoveryKey, PASS);
  const [current, old] = t.d.files();
  expect(readFileSync(join(t.d.userData, "vault", old ?? ""))).toEqual(
    unreadable,
  );
  expect(join(t.d.userData, "vault", current ?? "")).toBe(t.d.file);
  expect(await t.d.session.state()).toMatchObject({ kind: "unlocked" });
  t.d.session.lock();
  writeFileSync(t.d.file, unreadable);
  t.server.checkValue = null;
  expect(await t.d.session.state()).toEqual({ kind: "orphan-key" });
  t.d.session.retireKey();
  expect(existsSync(t.d.file)).toBe(false);
});

test(
  "the session locks, with the reason session-changed, when the server answers 401, when it answers that the person is no longer a member, and when the origin changes",
  async () => {
    let origin = ORIGIN;
    const t = setUp();
    const d = t.device({ origin: () => origin });
    const { recoveryKey } = await d.session.begin(PASS);
    await d.session.confirm(recoveryKey);
    for (const code of ["SIGNED_OUT", "NOT_A_MEMBER"] as const) {
      t.server.fail("insert", new RemoteError(code));
      await expect(
        d.session.store().save(noteAt(`${code}.md`)),
      ).rejects.toMatchObject({ code });
      expect(d.reasons.at(-1)).toBe("session-changed");
      expect(() => d.session.store()).toThrow(VaultLockedError);
      await d.session.unlock(PASS);
    }
    const store = d.session.store();
    origin = "https://other.example.com";
    const from = t.server.calls.length;
    await expect(store.save(noteAt("moved.md"))).rejects.toBeInstanceOf(
      VaultLockedError,
    );
    expect(d.reasons).toEqual([
      "session-changed",
      "session-changed",
      "session-changed",
    ]);
    expect(sentSince(t.server, from)).toEqual([]);
  },
  SLOW,
);

test("lock zero-fills the key, drops a pending begin and empties the store", async () => {
  const t = await opened();
  const store = t.d.session.store();
  await store.save(noteAt("n.md"));
  await t.d.session.begin(PASS);
  t.d.session.lock();
  expect(t.d.keys.length).toBe(2);
  expect(t.d.keys.every(isZero)).toBe(true);
  expect(() => store.list()).toThrow(VaultLockedError);
});

test(
  "with the vault off a person unlocks, reads, exports, deletes a note, and cannot save or restore",
  async () => {
    const t = await opened();
    const kept = await t.d.session.store().save(noteAt("kept.md", "kept"));
    const gone = await t.d.session.store().save(noteAt("gone.md", "gone"));
    t.d.session.lock();
    t.server.enabled = false;
    await t.d.session.unlock(PASS);
    expect(await t.d.session.state()).toEqual({
      kind: "unlocked",
      notes: 2,
      unopened: 0,
      writable: false,
    });
    const store = t.d.session.store();
    expect(store.read(kept.id)?.body).toBe("kept");
    expect(
      Object.keys(unzipSync(await t.d.session.exportZip(PASS))).sort(),
    ).toEqual(["gone.md", "kept.md"]);
    await store.remove(gone.id);
    await expect(store.save(noteAt("new.md"))).rejects.toMatchObject({
      code: "VAULT_OFF",
    });
    await expect(store.restore(gone.id)).rejects.toMatchObject({
      code: "VAULT_OFF",
    });
  },
  SLOW,
);

test("deleting the vault moves the key file aside, and the state is none", async () => {
  const t = await opened();
  await t.d.session.deleteVault();
  expect(existsSync(t.d.file)).toBe(false);
  expect(t.d.files()).toEqual([expect.stringMatching(/\.bin\.old-/)]);
  expect(await t.d.session.state()).toEqual({ kind: "none", enabled: true });
});

test(
  "the export is refused for a wrong passphrase and holds one Markdown file per live note for the right one",
  async () => {
    const t = await opened();
    const store = t.d.session.store();
    await store.save(noteAt("a.md"));
    await store.save(noteAt("b.md"));
    await store.remove((await store.save(noteAt("c.md"))).id);
    await expect(t.d.session.exportZip(PASS2)).rejects.toBeInstanceOf(
      WrongPassphraseError,
    );
    expect(
      Object.keys(unzipSync(await t.d.session.exportZip(PASS))).sort(),
    ).toEqual(["a.md", "b.md"]);
  },
  SLOW,
);
