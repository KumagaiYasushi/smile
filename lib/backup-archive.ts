import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { appendFileSync, chmodSync, createReadStream, createWriteStream, lstatSync, mkdirSync, mkdtempSync, openSync, closeSync, readSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { inspectRestoredSnapshot } from './automatic-backup.ts';
import type { RestoreCheck } from '../types/automatic-backup.ts';

const magic = Buffer.from('SMILEDBX1'), headerSize = magic.length + 16 + 12;
const names = ['seminars.db', 'runtime.json', 'verification.json', 'review-restart.json', 'manifest.json'];
export const ARCHIVE_LIMIT = 300 * 1024 * 1024;
const invalid = () => new Error('暗号化バックアップを確認できません。ファイルとバックアップ用パスワードを確認してください。');
function bounded(limit: number) {
  let bytes = 0;
  return new Transform({ transform(chunk: Buffer, _encoding, done) { bytes += chunk.length; done(bytes > limit ? invalid() : null, chunk); } });
}
export function recoveryKey(password: string, salt = randomBytes(16).toString('hex')) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128 || !/^[a-f0-9]{32}$/.test(salt)) throw new Error('バックアップ用パスワードは12〜128文字で設定してください。');
  return { salt, key: scryptSync(password, Buffer.from(salt, 'hex'), 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex') };
}
/** Standard Node crypto AES-256-GCM; fixed scrypt profile, authenticated version/salt/IV. */
export async function encryptSnapshot(directory: string, output: string, secret: { key: string; salt: string }) {
  if (!/^[a-f0-9]{64}$/.test(secret.key) || !/^[a-f0-9]{32}$/.test(secret.salt)) throw invalid();
  inspectRestoredSnapshot(directory);
  const members = readdirSync(directory); if (members.some(name => !names.includes(name))) throw invalid();
  const header = Buffer.concat([magic, Buffer.from(secret.salt, 'hex'), randomBytes(12)]);
  const key = Buffer.from(secret.key, 'hex'), cipher = createCipheriv('aes-256-gcm', key, header.subarray(magic.length + 16)); cipher.setAAD(header);
  const archive = spawn('tar', ['-cf', '-', '-C', directory, '--', ...members], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, COPYFILE_DISABLE: '1' } });
  try {
    writeFileSync(output, header, { flag: 'wx', mode: 0o600 });
    const finished = once(archive, 'close').then(([code]) => { if (code !== 0) throw invalid(); });
    await Promise.all([pipeline(archive.stdout!, bounded(ARCHIVE_LIMIT), createGzip(), cipher, createWriteStream(output, { flags: 'a', mode: 0o600 })), finished]);
    appendFileSync(output, cipher.getAuthTag()); chmodSync(output, 0o600);
    if (lstatSync(output).size > ARCHIVE_LIMIT) throw invalid();
  } catch { rmSync(output, { force: true }); throw invalid(); }
  finally { if (archive.exitCode === null) archive.kill('SIGTERM'); key.fill(0); }
}
/** Gives a trusted CLI a verified private copy; always removes the copy afterwards. */
export async function withEncryptedSnapshot<T>(file: string, credential: string | { key: string; salt: string }, consume: (directory: string, check: RestoreCheck) => Promise<T>, temporaryRoot?: string): Promise<T> {
  let temporary: string | undefined; let key: Buffer | undefined;
  try {
    const stat = lstatSync(file); if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size <= headerSize + 16 || stat.size > ARCHIVE_LIMIT) throw invalid();
    const header = Buffer.alloc(headerSize), tag = Buffer.alloc(16), fd = openSync(file, 'r');
    try { if (readSync(fd, header, 0, header.length, 0) !== header.length || readSync(fd, tag, 0, tag.length, stat.size - 16) !== tag.length) throw invalid(); } finally { closeSync(fd); }
    if (!header.subarray(0, magic.length).equals(magic)) throw invalid();
    const salt = header.subarray(magic.length, magic.length + 16).toString('hex');
    const secret = typeof credential === 'string' ? recoveryKey(credential, salt) : credential;
    if (!/^[a-f0-9]{64}$/.test(secret.key) || secret.salt !== salt) throw invalid();
    key = Buffer.from(secret.key, 'hex'); const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(magic.length + 16)); decipher.setAAD(header); decipher.setAuthTag(tag);
    temporary = mkdtempSync(join(realpathSync(temporaryRoot ?? tmpdir()), 'smile-dropbox-restore-')); chmodSync(temporary, 0o700);
    const tar = join(temporary, 'snapshot.tar');
    await pipeline(createReadStream(file, { start: headerSize, end: stat.size - 17 }), decipher, createGunzip(), bounded(ARCHIVE_LIMIT), createWriteStream(tar, { flags: 'wx', mode: 0o600 }));
    // Authentication has completed before tar sees any input. Only fixed regular members are accepted.
    const entries = execFileSync('tar', ['-tf', tar], { encoding: 'utf8', timeout: 30000, maxBuffer: 32768 }).trim().split('\n');
    const verbose = execFileSync('tar', ['-tvf', tar], { encoding: 'utf8', timeout: 30000, maxBuffer: 32768 }).trim().split('\n');
    if (new Set(entries).size !== entries.length || entries.some(name => !names.includes(name)) || ['seminars.db', 'runtime.json', 'verification.json', 'manifest.json'].some(name => !entries.includes(name)) || verbose.length !== entries.length || verbose.some(line => !line.startsWith('-'))) throw invalid();
    const restored = join(temporary, 'restored'); mkdirSync(restored, { mode: 0o700 });
    execFileSync('tar', ['-xf', tar, '-C', restored, '--no-same-owner', '--no-same-permissions', '--', ...entries], { timeout: 30000, stdio: 'ignore' });
    for (const name of entries) { const path = join(restored, name); const s = lstatSync(path); if (!s.isFile() || s.nlink !== 1 || s.size > (name === 'seminars.db' ? 256 * 1024 * 1024 : 262144)) throw invalid(); chmodSync(path, 0o600); }
    return await consume(restored, inspectRestoredSnapshot(restored));
  } catch { throw invalid(); }
  finally { key?.fill(0); if (temporary) rmSync(temporary, { recursive: true, force: true }); }
}

/** Authenticates and checks an isolated copy, without retaining or installing it. */
export async function inspectEncryptedSnapshot(file: string, credential: string | { key: string; salt: string }): Promise<RestoreCheck> {
  return withEncryptedSnapshot(file, credential, async (_directory, check) => check);
}
