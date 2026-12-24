import { chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { withEncryptedSnapshot } from './backup-archive.ts';
import { inspectRestoredSnapshot } from './automatic-backup.ts';
import { persistentReviewSettings, PersistentReviewError, verifyPersistentReviewMount } from './persistent-review.ts';

type Settings = ReturnType<typeof persistentReviewSettings>;
function safe(path: string) {
  let current = parse(resolve(path)).root;
  for (const part of resolve(path).slice(current.length).split('/').filter(Boolean)) {
    current = join(current, part);
    try { if (lstatSync(current).isSymbolicLink()) throw new PersistentReviewError('リンクを含む保存先は使用しません。'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  }
}
function durable(path: string) { const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } }

/** First placement only, from an authenticated encrypted snapshot. Never replaces a store. */
export async function importPersistentReview(settings: Settings, archive: string, password: string, mountInfo?: string, expectedManifest?: string) {
  verifyPersistentReviewMount(settings, mountInfo);
  safe(settings.directory); safe(archive);
  if (existsSync(settings.directory)) throw new PersistentReviewError('保存先が既に存在します。上書きや再初期化は行いません。');
  const lock = join(settings.mountPath, '.smile-initial-import-lock');
  try { mkdirSync(lock, { mode: 0o700 }); }
  catch { throw new PersistentReviewError('別の初回配置が実行中、または未完了です。既存のデータとロックを保持しました。'); }
  const token = randomBytes(24).toString('hex');
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, token }), { flag: 'wx', mode: 0o600 });
  let temporary: string | undefined, placed = false, complete = false;
  try {
    temporary = mkdtempSync(join(settings.mountPath, '.smile-import-work-')); chmodSync(temporary, 0o700);
    const result = await withEncryptedSnapshot(archive, password, async (source, check) => {
      if (expectedManifest !== undefined && check.version !== expectedManifest) throw new PersistentReviewError('Macで確認した保存時点と一致しません。データは配置しません。');
      // Parent and target are rechecked after decryption; an existing directory is never reused.
      safe(settings.directory);
      mkdirSync(dirname(settings.directory), { recursive: true, mode: 0o700 });
      mkdirSync(settings.directory, { mode: 0o700 }); placed = true;
      for (const name of readdirSync(source)) {
        const target = join(settings.directory, name);
        copyFileSync(join(source, name), target, constants.COPYFILE_EXCL); chmodSync(target, 0o600); durable(target);
      }
      const copied = inspectRestoredSnapshot(settings.directory);
      if (copied.id !== check.id || copied.version !== check.version) throw new PersistentReviewError('配置前後のデータが一致しません。起動せず停止しました。');
      const receipt = join(settings.directory, 'migration-receipt.json');
      writeFileSync(receipt, JSON.stringify({ kind: 'smile-initial-server-import', version: 1,
        imported_at: new Date().toISOString(), snapshot_id: check.id, manifest_hash: check.version,
        tables: check.tables, counts: check.counts, paid_total: check.paid_total,
      }), { flag: 'wx', mode: 0o600 }); durable(receipt); durable(settings.directory);
      return copied;
    }, temporary);
    complete = true;
    return result;
  } finally {
    if (temporary) rmSync(temporary, { recursive: true, force: true });
    // A partial placement remains blocked for review, including after a process crash.
    if (!placed || complete) {
      const owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')) as { token?: string };
      if (owner.token === token) rmSync(lock, { recursive: true });
    }
  }
}
