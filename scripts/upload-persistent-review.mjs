// Standalone Mac helper: streams only a selected encrypted backup over verified SSH.
import { createReadStream, openSync, closeSync, fstatSync, lstatSync, readSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

let fd, child;
try {
  const [archive, destination] = process.argv.slice(2);
  if (process.argv.length !== 4 || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,100}@ssh\.[a-z][a-z0-9-]{0,40}\.render\.com$/.test(destination ?? '')) throw new Error('暗号化ファイルと、RenderのConnect→SSHに表示された接続先（利用者名@ssh.地域.render.com）を指定してください。');
  const original = lstatSync(archive);
  if (!original.isFile() || original.isSymbolicLink() || original.nlink !== 1 || original.size < 54 || original.size > 300 * 1024 * 1024) throw new Error('300MB以下の通常の暗号化バックアップを選んでください。');
  fd = openSync(archive, 'r'); const before = fstatSync(fd), header = Buffer.alloc(9);
  if (before.ino !== original.ino || before.dev !== original.dev || readSync(fd, header, 0, 9, 0) !== 9 || header.toString() !== 'SMILEDBX1') throw new Error('smileの暗号化バックアップではありません。');
  const target = '/var/data/smile-incoming/initial-' + randomBytes(8).toString('hex') + '.smilebackup';
  const command = `set -eu; umask 077; test ! -L /var/data/smile-incoming; mkdir -p /var/data/smile-incoming; set -C; cat > ${target}; chmod 600 ${target}; sha256sum ${target}`;
  child = spawn('ssh', ['-o', 'StrictHostKeyChecking=ask', '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-T', destination, command], { stdio: ['pipe', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-4096); });
  const hash = createHash('sha256'); let bytes = 0;
  const meter = new Transform({ transform(chunk, _encoding, done) { bytes += chunk.length; hash.update(chunk); done(bytes > before.size ? new Error('file changed') : null, chunk); } });
  const finished = once(child, 'close').then(([code]) => { if (code !== 0) throw new Error('SSH転送を完了できませんでした。接続先と公開鍵の登録を確認してください。'); });
  await Promise.all([pipeline(createReadStream(archive, { fd, autoClose: false, start: 0 }), meter, child.stdin), finished]);
  const after = fstatSync(fd), expected = hash.digest('hex');
  if (bytes !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || !output.split(/\r?\n/).includes(expected + '  ' + target)) throw new Error('転送前後の照合が一致しません。移行には使わず、転送をやり直してください。');
  console.log('暗号化ファイルを転送し、SHA-256の一致を確認しました。');
  console.log('サーバー上のファイル：' + target);
  console.log('SHA-256：' + expected);
  console.log('データの配置・起動・切替はまだ行っていません。');
} catch (error) {
  console.error(error?.constructor === Error ? error.message : '暗号化ファイルを転送できませんでした。ファイル・SSH接続先・権限を確認してください。');
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) child.kill('SIGTERM');
  if (fd !== undefined) closeSync(fd);
}
