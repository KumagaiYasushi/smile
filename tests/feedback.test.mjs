import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { createAuthStore } from '../lib/auth.ts';
import { createFeedbackStore, feedbackCursor, FeedbackError } from '../lib/feedback.ts';
import { createAutomaticBackup } from '../lib/automatic-backup.ts';

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'smile-feedback-')), active = join(root, 'project/data/verification');
  mkdirSync(active, { recursive: true, mode: 0o700 });
  const key = randomBytes(32).toString('hex'), password = randomBytes(24).toString('base64url');
  writeFileSync(join(active, 'runtime.json'), JSON.stringify({ mfa_key: key }), { mode: 0o600 });
  writeFileSync(join(active, 'verification.json'), JSON.stringify({ kind: 'smile-verification' }), { mode: 0o600 });
  const db = new Database(join(active, 'seminars.db')); db.pragma('journal_mode=WAL'); db.pragma('foreign_keys=ON');
  const auth = createAuthStore(db, key), a = await auth.createUser('member-a@example.invalid', password, 'member'), b = await auth.createUser('member-b@example.invalid', password, 'member');
  db.exec(`CREATE TABLE seminars(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO seminars VALUES(1,'Keep event');
    CREATE TABLE participants(id INTEGER PRIMARY KEY,name TEXT,payment_status TEXT,paid_amount INTEGER); INSERT INTO participants VALUES(1,'Keep person','paid',8800);
    CREATE TABLE participant_receipts(id INTEGER PRIMARY KEY,pdf BLOB); INSERT INTO participant_receipts VALUES(1,X'25504446');
    CREATE TABLE event_mail_drafts(id INTEGER PRIMARY KEY,body TEXT); INSERT INTO event_mail_drafts VALUES(1,'Keep draft');`);
  const store = createFeedbackStore(db);
  return { root, active, key, db, auth, a, b, store, close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}
const draft = (patch = {}) => ({ kind: 'improvement', title: 'Find a participant faster', body: 'Search by part of the name.', screen: 'Participant list', ...patch });

test('feedback members share posts/comments while identity and business/authentication records stay intact', async () => {
  const f = await fixture();
  try {
    const users = f.db.prepare('SELECT * FROM auth_users ORDER BY id').all(), key = readFileSync(join(f.active, 'runtime.json'));
    assert.equal(f.store.list().total, 0);
    const item = f.store.create(f.a.id, draft({ title: '  Small idea  ', body: '<script>window.feedbackPwned=true</script>\nKeep text' }));
    assert.equal(item.author_email, f.a.email); assert.equal(item.title, 'Small idea'); assert.equal(item.status, 'open'); assert.equal(item.revision, 1);
    const reply = f.store.comment(item.id, f.b.id, { body: 'I would like this too.' });
    assert.equal(reply.item.author_id, f.a.id); assert.equal(reply.item.comment_count, 1); assert.equal(reply.activity[0].author_email, f.b.email);
    assert.equal(reply.activity[0].body, 'I would like this too.'); assert.equal(f.store.list().items[0].id, item.id);
    assert.deepEqual(f.db.prepare('SELECT * FROM auth_users ORDER BY id').all(), users);
    assert.deepEqual(readFileSync(join(f.active, 'runtime.json')), key);
    assert.equal(f.db.prepare('SELECT paid_amount FROM participants').get().paid_amount, 8800);
    assert.equal(f.db.prepare('SELECT hex(pdf) pdf FROM participant_receipts').get().pdf, '25504446');
    assert.equal(f.db.prepare('SELECT body FROM event_mail_drafts').get().body, 'Keep draft');
    assert.equal(createFeedbackStore(f.db).list().total, 1);
  } finally { f.close(); }
});

test('feedback refuses spoofed fields, invalid kinds/lengths and inactive actors without adding posts or comments', async () => {
  const f = await fixture();
  try {
    for (const input of [draft({ author_id: f.b.id }), draft({ status: 'done' }), draft({ title: ' ' }), draft({ body: 'a'.repeat(4001) }), draft({ title: 'a'.repeat(121) }), draft({ kind: 'sql' }), draft({ screen: 5 }), draft({ body: '\u0000oops' }), null, []]) assert.throws(() => f.store.create(f.a.id, input), FeedbackError);
    assert.equal(f.store.list().total, 0);
    const item = f.store.create(f.a.id, draft());
    assert.throws(() => f.store.comment(item.id, f.b.id, { body: 'Hi', author_id: f.a.id }), FeedbackError);
    assert.throws(() => f.store.comment(item.id, f.b.id, { body: 'a'.repeat(2001) }), FeedbackError);
    f.db.prepare('UPDATE auth_users SET active=0 WHERE id=?').run(f.b.id);
    assert.throws(() => f.store.comment(item.id, f.b.id, { body: 'Hi' }), { status: 403 });
    assert.throws(() => f.store.create(f.b.id, draft()), { status: 403 });
    assert.equal(f.store.detail(item.id).activity.length, 0);
  } finally { f.close(); }
});

test('shared status revisions reject stale changes, keep idempotent updates quiet and record actual actor', async () => {
  const f = await fixture();
  try {
    const item = f.store.create(f.a.id, draft());
    const changed = f.store.changeStatus(item.id, f.b.id, { status: 'working', revision: 1 });
    assert.equal(changed.item.revision, 2); assert.equal(changed.item.status, 'working');
    assert.equal(changed.activity[0].author_id, f.b.id); assert.equal(changed.activity[0].from_status, 'open'); assert.equal(changed.activity[0].to_status, 'working');
    assert.throws(() => f.store.changeStatus(item.id, f.a.id, { status: 'done', revision: 1 }), { status: 409 });
    assert.equal(f.store.changeStatus(item.id, f.a.id, { status: 'working', revision: 2 }).activity.length, 1);
    f.store.comment(item.id, f.a.id, { body: 'More detail' });
    assert.equal(f.store.changeStatus(item.id, f.a.id, { status: 'checking', revision: 2 }).item.revision, 3);
    assert.throws(() => f.store.changeStatus(item.id, f.a.id, { status: 'done', revision: 3, author_id: f.b.id }), FeedbackError);
    assert.throws(() => f.store.changeStatus(item.id, f.a.id, { status: 'done' }), FeedbackError);
    assert.throws(() => f.store.changeStatus(item.id, f.a.id, { status: 'unknown', revision: 3 }), FeedbackError);
  } finally { f.close(); }
});

test('failed history writes roll back status/comment mutations and missing posts are never created by updates', async () => {
  const f = await fixture();
  try {
    const item = f.store.create(f.a.id, draft());
    f.db.exec("CREATE TRIGGER fail_feedback_history BEFORE INSERT ON feedback_activity BEGIN SELECT RAISE(ABORT,'synthetic failure');END");
    assert.throws(() => f.store.changeStatus(item.id, f.b.id, { status: 'working', revision: 1 }));
    assert.deepEqual(f.store.detail(item.id).item, item);
    assert.throws(() => f.store.comment(item.id, f.b.id, { body: 'Do not half save' }));
    assert.deepEqual(f.store.detail(item.id).item, item); assert.equal(f.store.detail(item.id).activity.length, 0);
    f.db.exec('DROP TRIGGER fail_feedback_history');
    assert.throws(() => f.store.detail(999), { status: 404 });
    assert.throws(() => f.store.comment(999, f.b.id, { body: 'Missing' }), { status: 404 });
    assert.throws(() => f.store.changeStatus(999, f.b.id, { status: 'done', revision: 1 }), { status: 404 });
    assert.equal(f.store.list().total, 1);
  } finally { f.close(); }
});

test('feedback and activity pagination preserve order across new posts, filters and long discussions', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 55; i++) f.store.create(f.a.id, draft({ title: 'Item ' + i, kind: i % 2 ? 'bug' : 'improvement' }));
    const first = f.store.list(); assert.equal(first.items.length, 50); assert.equal(first.total, 55);
    f.store.create(f.b.id, draft({ title: 'New during pagination' }));
    const rest = f.store.list({ before: first.next_cursor }); assert.equal(rest.items.length, 5); assert.equal(rest.next_cursor, null);
    assert.equal(new Set([...first.items, ...rest.items].map(item => item.id)).size, 55);
    const bug = f.store.list({ kind: 'bug' }); assert.equal(bug.total, 27); assert.ok(bug.items.every(item => item.kind === 'bug'));
    f.store.changeStatus(bug.items[0].id, f.b.id, { status: 'done', revision: 1 }); assert.equal(f.store.list({ status: 'done' }).total, 1);
    const id = first.items[0].id;
    for (let i = 0; i < 55; i++) f.store.comment(id, f.b.id, { body: 'Reply ' + i });
    const recent = f.store.detail(id), previous = f.store.detail(id, recent.next_activity_cursor);
    assert.equal(recent.activity.length, 50); assert.equal(previous.activity.length, 5);
    const all = [...previous.activity, ...recent.activity]; assert.equal(all[0].body, 'Reply 0'); assert.equal(all.at(-1).body, 'Reply 54');
    assert.throws(() => f.store.list({ status: 'fake' }), FeedbackError);
    assert.throws(() => f.store.list({ kind: 'fake' }), FeedbackError);
    for (const invalid of ['0', '-1', '1x', '1.5', '9007199254740992', '']) assert.throws(() => feedbackCursor(invalid), FeedbackError);
    assert.equal(feedbackCursor('12'), 12); assert.equal(feedbackCursor(null), undefined);
  } finally { f.close(); }
});

test('existing whole-database backup and restart preserve feedback, thread history, users and original receipt bytes', async () => {
  const f = await fixture();
  try {
    const item = f.store.create(f.a.id, draft());
    f.store.comment(item.id, f.b.id, { body: 'Keep collaboration' }); f.store.changeStatus(item.id, f.b.id, { status: 'checking', revision: 1 });
    const manager = createAutomaticBackup(f.active, { enabled: true, backupRoot: join(f.root, 'backups') }), copy = await manager.save('manual');
    await manager.withVerifiedSnapshot(copy, async directory => {
      const restored = new Database(join(directory, 'seminars.db'), { readonly: true });
      try {
        assert.equal(restored.prepare('SELECT title,status FROM feedback_items').get().status, 'checking');
        assert.equal(restored.prepare('SELECT count(*) n FROM feedback_activity').get().n, 2);
        assert.equal(restored.prepare('SELECT hex(pdf) pdf FROM participant_receipts').get().pdf, '25504446');
        assert.equal(restored.prepare('SELECT count(*) n FROM auth_users').get().n, 2);
      } finally { restored.close(); }
    });
    const reopened = new Database(join(f.active, 'seminars.db'));
    try { const detail = createFeedbackStore(reopened).detail(item.id); assert.equal(detail.item.status, 'checking'); assert.equal(detail.activity[0].body, 'Keep collaboration'); }
    finally { reopened.close(); }
  } finally { f.close(); }
});
