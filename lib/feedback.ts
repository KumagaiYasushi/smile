import type Database from 'better-sqlite3';
import { FEEDBACK_KINDS, FEEDBACK_STATUSES } from '../types/feedback.ts';
import type { FeedbackItem, FeedbackActivity, FeedbackList, FeedbackDetail } from '../types/feedback.ts';

export class FeedbackError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.name = 'FeedbackError'; this.status = status; }
}
function positive(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new FeedbackError(`${label}を確認してください。`);
  return value;
}
function object(input: unknown, keys: string[]) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) throw new FeedbackError('入力内容を確認してください。');
  return input as Record<string, unknown>;
}
function text(value: unknown, label: string, max: number, optional = false) {
  if (value === undefined && optional) return '';
  if (typeof value !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new FeedbackError(`${label}を確認してください。`);
  const result = value.trim();
  if ((!optional && !result) || result.length > max) throw new FeedbackError(`${label}は${optional ? '0' : '1'}〜${max}文字で入力してください。`);
  return result;
}
export function feedbackCursor(value: string | null) {
  if (value === null) return undefined;
  if (!/^[1-9]\d{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) throw new FeedbackError('表示位置を確認してください。');
  return Number(value);
}

export function createFeedbackStore(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS feedback_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      author_id INTEGER NOT NULL REFERENCES auth_users(id),
      title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
      body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
      screen TEXT NOT NULL DEFAULT '' CHECK(length(screen)<=120),
      kind TEXT NOT NULL CHECK(kind IN ('improvement','bug','question')),
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','working','checking','done')),
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS feedback_activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES feedback_items(id),
      author_id INTEGER NOT NULL REFERENCES auth_users(id),
      kind TEXT NOT NULL CHECK(kind IN ('comment','status')),
      body TEXT NOT NULL DEFAULT '' CHECK(length(body)<=2000),
      from_status TEXT, to_status TEXT, created_at TEXT NOT NULL,
      CHECK((kind='comment' AND length(body)>0 AND from_status IS NULL AND to_status IS NULL)
        OR (kind='status' AND body='' AND from_status IN ('open','working','checking','done') AND to_status IN ('open','working','checking','done') AND from_status IS NOT NULL AND to_status IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS feedback_filter ON feedback_items(status,kind,id);
    CREATE INDEX IF NOT EXISTS feedback_thread ON feedback_activity(item_id,id);
  `);
  function actor(id: number) {
    positive(id, '投稿者');
    if (!db.prepare('SELECT id FROM auth_users WHERE id=? AND active=1').get(id)) throw new FeedbackError('有効なログインが必要です。', 403);
  }
  const select = `SELECT f.*,u.email AS author_email,
    (SELECT count(*) FROM feedback_activity a WHERE a.item_id=f.id AND a.kind='comment') AS comment_count
    FROM feedback_items f JOIN auth_users u ON u.id=f.author_id`;
  function item(id: number): FeedbackItem {
    positive(id, '投稿番号');
    const row = db.prepare(select + ' WHERE f.id=?').get(id) as FeedbackItem | undefined;
    if (!row) throw new FeedbackError('投稿が見つかりません。', 404);
    return row;
  }
  function detail(id: number, before?: number): FeedbackDetail {
    const current = item(id); if (before !== undefined) positive(before, '表示位置');
    const rows = db.prepare(`SELECT a.*,u.email AS author_email FROM feedback_activity a JOIN auth_users u ON u.id=a.author_id
      WHERE a.item_id=? ${before !== undefined ? 'AND a.id<?' : ''} ORDER BY a.id DESC LIMIT 51`).all(...(before === undefined ? [id] : [id, before])) as FeedbackActivity[];
    const page = rows.slice(0, 50);
    return { item: current, activity: page.reverse(), next_activity_cursor: rows.length > 50 ? rows[49].id : null };
  }
  return {
    detail,
    list(input: { kind?: string; status?: string; before?: number } = {}): FeedbackList {
      const conditions: string[] = [], values: (string | number)[] = [];
      if (input.kind !== undefined) { if (!(FEEDBACK_KINDS as readonly string[]).includes(input.kind)) throw new FeedbackError('種類を確認してください。'); conditions.push('f.kind=?'); values.push(input.kind); }
      if (input.status !== undefined) { if (!(FEEDBACK_STATUSES as readonly string[]).includes(input.status)) throw new FeedbackError('対応状況を確認してください。'); conditions.push('f.status=?'); values.push(input.status); }
      const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
      const total = (db.prepare('SELECT count(*) n FROM feedback_items f' + where).get(...values) as { n: number }).n;
      if (input.before !== undefined) { positive(input.before, '表示位置'); conditions.push('f.id<?'); values.push(input.before); }
      const rows = db.prepare(select + (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '') + ' ORDER BY f.id DESC LIMIT 51').all(...values) as FeedbackItem[];
      return { items: rows.slice(0, 50), total, next_cursor: rows.length > 50 ? rows[49].id : null };
    },
    create(authorId: number, input: unknown): FeedbackItem {
      const data = object(input, ['title', 'body', 'screen', 'kind']);
      const title = text(data.title, 'ひとことで', 120), body = text(data.body, '内容', 4000), screen = text(data.screen, '対象画面', 120, true);
      if (typeof data.kind !== 'string' || !(FEEDBACK_KINDS as readonly string[]).includes(data.kind)) throw new FeedbackError('種類を選んでください。');
      return db.transaction(() => {
        actor(authorId); const at = new Date().toISOString();
        const id = Number(db.prepare('INSERT INTO feedback_items(author_id,title,body,screen,kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(authorId, title, body, screen, data.kind as string, at, at).lastInsertRowid);
        return item(id);
      }).immediate();
    },
    comment(id: number, authorId: number, input: unknown): FeedbackDetail {
      const data = object(input, ['body']), body = text(data.body, 'コメント', 2000);
      return db.transaction(() => {
        actor(authorId); item(id); const at = new Date().toISOString();
        db.prepare("INSERT INTO feedback_activity(item_id,author_id,kind,body,created_at) VALUES(?,?,'comment',?,?)").run(id, authorId, body, at);
        db.prepare('UPDATE feedback_items SET updated_at=? WHERE id=?').run(at, id);
        return detail(id);
      }).immediate();
    },
    changeStatus(id: number, authorId: number, input: unknown): FeedbackDetail {
      const data = object(input, ['status', 'revision']);
      if (typeof data.status !== 'string' || !(FEEDBACK_STATUSES as readonly string[]).includes(data.status)) throw new FeedbackError('対応状況を確認してください。');
      const revision = positive(data.revision, '更新する版');
      return db.transaction(() => {
        actor(authorId); const current = item(id);
        if (current.revision !== revision) throw new FeedbackError('別のメンバーが更新しました。「最新を確認」で表示を更新してから、もう一度操作してください。', 409);
        if (current.status === data.status) return detail(id);
        const at = new Date().toISOString();
        db.prepare('UPDATE feedback_items SET status=?,revision=revision+1,updated_at=? WHERE id=?').run(data.status as string, at, id);
        db.prepare("INSERT INTO feedback_activity(item_id,author_id,kind,from_status,to_status,created_at) VALUES(?,?,'status',?,?,?)").run(id, authorId, current.status, data.status as string, at);
        return detail(id);
      }).immediate();
    },
  };
}
