// PostgreSQL only: PGlite has one connection. Moving a personal note between two keys, against a save, a read and a key replacement.
import { randomBytes, randomUUID } from "node:crypto";
import { check, createPg, dropPg, openDatabase, pgConfig, REPO, setUp, sql, withOwnerTx, withUser } from "./lib.mjs";

const core = await import(`${REPO}/packages/core/dist/index.js`);
const { resealNote, openNote, seal, open } = await import(`${REPO}/packages/core/dist/crypto/aead.js`);
const { sealVerifier, saveUserKey, lockPersonalSpace } = await import(`${REPO}/packages/core/dist/keys/user-keys.js`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const nameOf = (p) => p.then(() => "ok", (e) => e.constructor.name);
await createPg();
try {
  const db = await setUp(pgConfig);
  const other = await openDatabase(pgConfig);
  const me = "ann", target = { scope: "personal", ownerId: me };
  const actor = { userId: me, sessionId: "s", orgRole: "member", teamIds: [] };
  const [dek, folder, pepper] = [randomBytes(32), randomBytes(32), randomBytes(32)];
  await withUser(db, me, async (t) => saveUserKey(t, pepper, me, {
    clientWrappedDek: randomBytes(60), kdfSalt: randomBytes(16), kdfParams: { memoryKiB: 65536, iterations: 3, parallelism: 1 },
    ...(await sealVerifier(dek)), recovery: Array.from({ length: 8 }, () => ({ wrappedDek: randomBytes(60), proofHash: randomBytes(32) })),
  }));
  const make = (path) => withUser(db, me, (t) => core.createNote(t, actor, target, { path, title: path, body: "v1" }, dek));
  const row = (d, id) => withUser(d, me, async (t) => (await sql`
    select n.tier, n.head_revision as rev, r.ciphertext, r.nonce from app.notes n
    join app.note_revisions r on r.note_id = n.id and r.revision = n.head_revision where n.id = ${id}`.execute(t)).rows[0]);
  /** Every revision under the other key, then the tier, in the caller's transaction. */
  const move = async (t, id, tier, from, to) => {
    await lockPersonalSpace(t, me);
    const { rows } = await sql`select revision, ciphertext, nonce from app.note_revisions where note_id = ${id} order by revision`.execute(t);
    for (const r of rows) {
      const s = await resealNote(from, to, { ownerId: me, noteId: id, revision: r.revision }, { ciphertext: Buffer.from(r.ciphertext), nonce: Buffer.from(r.nonce) });
      await sql`update app.note_revisions set ciphertext = ${s.ciphertext}, nonce = ${s.nonce} where note_id = ${id} and revision = ${r.revision}`.execute(t);
    }
    await sql`update app.notes set tier = ${tier} where id = ${id}`.execute(t);
    return rows.length;
  };
  const opens = (key, id, r) => openNote(key, { ownerId: me, noteId: id, revision: r.rev }, { ciphertext: Buffer.from(r.ciphertext), nonce: Buffer.from(r.nonce) }).then(() => true, () => false);

  // 1. A note with a long history, both ways, as aios_app under its row policies.
  const big = await make("big.md");
  const filler = "x".repeat(4000);
  await withUser(db, me, async (t) => { for (let i = 1; i < 500; i++) await core.updateNote(t, actor, big.id, { baseRevision: i, body: filler + i }, dek); });
  for (const [tier, from, to] of [["automation", dek, folder], ["standard", folder, dek]]) {
    const at = performance.now();
    const n = await withUser(db, me, (t) => move(t, big.id, tier, from, to));
    console.log(`moved ${n} revisions of 4 kB to ${tier} in ${Math.round(performance.now() - at)} ms`);
    const r = await row(db, big.id);
    check(`  the head opens under the new key and not the old`, [r.tier, await opens(to, big.id, r), await opens(from, big.id, r)], [tier, true, false]);
  }

  // 2. A save that chose its key before it waited for the move.
  const raced = await make("raced.md");
  const moving = withUser(db, me, async (t) => { await move(t, raced.id, "automation", dek, folder); await wait(400); });
  await wait(100);
  const saved = await nameOf(withUser(other, me, (t) => core.updateNote(t, actor, raced.id, { baseRevision: 1, body: "v2" }, dek)));
  await moving;
  const r = await row(db, raced.id);
  console.log(`today's updateNote against a move: ${saved}; the note is ${r.tier} at revision ${r.rev}, opens under the folder's key: ${await opens(folder, raced.id, r)}, under the personal key: ${await opens(dek, raced.id, r)}`);

  // 3. A run reads the folder's key, then the text, while a replacement of the person's keys commits in between.
  await withOwnerTx(db, async (t) => {
    await sql`create table app.k (user_id text primary key, key bytea)`.execute(t);
    await sql`grant select, update on app.k to aios_app`.execute(t);
  });
  for (const lock of [false, true]) {
    let key = randomBytes(32); const next = randomBytes(32);
    const n = await make(`${randomUUID()}.md`);
    await withUser(db, me, (t) => move(t, n.id, "automation", dek, key));
    await withOwnerTx(db, (t) => sql`insert into app.k values (${me}, ${key}) on conflict (user_id) do update set key = ${key}`.execute(t));
    const reading = withUser(db, me, async (t) => {
      if (lock) await lockPersonalSpace(t, me);
      const k = Buffer.from((await sql`select key from app.k where user_id = ${me}`.execute(t)).rows[0].key);
      await wait(400);
      const x = (await sql`select n.head_revision as rev, r.ciphertext, r.nonce from app.notes n join app.note_revisions r on r.note_id = n.id and r.revision = n.head_revision where n.id = ${n.id}`.execute(t)).rows[0];
      return opens(k, n.id, x);
    });
    await wait(100);
    const replaced = await nameOf(withUser(other, me, async (t) => { await move(t, n.id, "automation", key, next); await sql`update app.k set key = ${next} where user_id = ${me}`.execute(t); }));
    const got = await reading;
    if (lock) check("a read that holds the personal lock opens, and the replacement goes on", [got, replaced], [true, "ok"]);
    else console.log(`a read without the lock opens: ${got}`);
  }

  // 4. The folder's key sealed under the person's own: a new personal key needs only this one row sealed again.
  const context = Buffer.from(`automation-key:v1:${me}`);
  const own = await seal(dek, folder, context);
  check("the person's key opens the folder's key", (await open(dek, own, context)).equals(folder), true);
  check("another key does not", await nameOf(open(randomBytes(32), own, context)), "DecryptError");
  await Promise.all([db, other].map((d) => d.destroy?.()));
} finally {
  await dropPg();
}
