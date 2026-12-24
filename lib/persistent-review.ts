import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { isAbsolute, parse, relative, resolve, join, sep } from 'node:path';
export class PersistentReviewError extends Error {
  constructor(message: string) { super(message); this.name = 'PersistentReviewError'; }
}
export function persistentReviewSettings(env: Record<string, string | undefined>) {
  const mount = env.SMILE_PERSISTENT_MOUNT_PATH?.trim(), data = env.SMILE_PERSISTENT_DATA_DIR?.trim();
  if (!mount || !isAbsolute(mount) || resolve(mount) === parse(mount).root) throw new PersistentReviewError('専用ディスクの絶対パスを SMILE_PERSISTENT_MOUNT_PATH に設定してください。');
  if (!data || !isAbsolute(data)) throw new PersistentReviewError('SMILE_PERSISTENT_DATA_DIR に保存先の絶対パスを設定してください。');
  const mountPath = resolve(mount), directory = resolve(data), child = relative(mountPath, directory);
  if (!child || child === '..' || child.startsWith('../') || isAbsolute(child)) throw new PersistentReviewError('データの保存先は、専用ディスクの内側にある専用フォルダにしてください。');
  const backupRoot = join(mountPath, 'smile-backups');
  if (directory === backupRoot || directory.startsWith(backupRoot + sep) || backupRoot.startsWith(directory + sep)) throw new PersistentReviewError('データとバックアップには別の専用フォルダを使用してください。');
  let origin: URL;
  try { origin = new URL(env.SMILE_PERSISTENT_ORIGIN?.trim() || env.RENDER_EXTERNAL_URL?.trim() || ''); }
  catch { throw new PersistentReviewError('SMILE_PERSISTENT_ORIGIN または RENDER_EXTERNAL_URL にHTTPS URLを設定してください。'); }
  if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password) throw new PersistentReviewError('公開先はパスや認証情報を含まないHTTPS URLにしてください。');
  const runtime: Record<string, string | undefined> = { ...env, NODE_ENV: 'production', SMILE_DATA_DIR: directory,
    SMILE_VERIFICATION_DATA_DIR: directory, SMILE_VERIFICATION_MODE: '1', SMILE_VERIFICATION_EPHEMERAL: '0',
    SMILE_VERIFICATION_HOST: '0.0.0.0', SMILE_VERIFICATION_ORIGIN: origin.origin, APP_ORIGIN: origin.origin,
    SMILE_AUTOMATIC_BACKUP: '1', SMILE_REVIEW_BACKUP_ROOT: backupRoot, SMILE_BACKUP_PROJECT_DIR: resolve(process.cwd()) };
  // Only verification/start reads the preserved key file. No bootstrap or account changes.
  for (const key of ['AUTH_MFA_KEY', 'SMILE_VERIFICATION_EMAIL', 'SMILE_VERIFICATION_PASSWORD', 'SMILE_VERIFICATION_ROLE', 'GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET']) delete runtime[key];
  return { mountPath, directory, backupRoot, origin: origin.origin, runtime };
}
type Settings = ReturnType<typeof persistentReviewSettings>;
function noLinks(path: string) {
  let current = parse(path).root;
  for (const part of path.slice(current.length).split('/')) {
    if (!part) continue;
    current = join(current, part);
    if (lstatSync(current).isSymbolicLink()) throw new PersistentReviewError('保存先や設定ファイルにリンクは使用できません。');
  }
}
/** mountInfo injection is only for isolated tests; launchers use Linux's mount table. */
export function verifyPersistentReviewMount(settings: Settings, mountInfo?: string) {
  try {
    const mounts = mountInfo ?? readFileSync('/proc/self/mountinfo', 'utf8');
    const mounted = mounts.split('\n').some(line => {
      const path = line.split(' - ')[0].split(' ')[4];
      return path && resolve(path.replace(/\\([0-7]{3})/g, (_all, octal) => String.fromCharCode(parseInt(octal, 8)))) === settings.mountPath;
    });
    if (!mounted) throw new PersistentReviewError('専用ディスクのマウントを確認できません。別の保存先には切り替えず停止しました。');
    noLinks(settings.mountPath);
  } catch (error) {
    if (error instanceof PersistentReviewError) throw error;
    throw new PersistentReviewError('専用ディスクを確認できません。保存先は変更していません。');
  }
}
export function verifyPersistentReviewStore(settings: Settings, mountInfo?: string) {
  try {
    verifyPersistentReviewMount(settings, mountInfo);
    if (existsSync(join(settings.mountPath, '.smile-initial-import-lock'))) throw new PersistentReviewError('初回データ配置が実行中、または未完了です。確認してから起動してください。');
    noLinks(settings.directory);
    const folder = lstatSync(settings.directory);
    if (!folder.isDirectory() || (folder.mode & 0o077) !== 0) throw new PersistentReviewError('データフォルダがないか、非公開のアクセス権になっていません。');
    for (const name of ['seminars.db', 'runtime.json', 'verification.json']) {
      const file = join(settings.directory, name); noLinks(file); const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size === 0 || (name.endsWith('.json') && stat.size > 16384)) throw new PersistentReviewError('移行用のデータまたは設定ファイルが不足しています。新規データは作成しません。');
      if (name === 'runtime.json' && (stat.mode & 0o077) !== 0) throw new PersistentReviewError('ログイン用設定ファイルのアクセス権を確認してください。');
    }
    const marker = JSON.parse(readFileSync(join(settings.directory, 'verification.json'), 'utf8')) as { kind?: string };
    const runtime = JSON.parse(readFileSync(join(settings.directory, 'runtime.json'), 'utf8')) as { mfa_key?: unknown };
    if (marker?.kind !== 'smile-verification' || typeof runtime?.mfa_key !== 'string' || !/^[a-f0-9]{64}$/.test(runtime.mfa_key)) throw new PersistentReviewError('移行用の識別設定またはログイン用キーの形式を確認できません。キーは作り直しません。');
    const fd = openSync(join(settings.directory, 'seminars.db'), 'r');
    try { const header = Buffer.alloc(16); if (readSync(fd, header, 0, 16, 0) !== 16 || header.toString() !== 'SQLite format 3\0') throw new PersistentReviewError('DBの形式を確認できません。元データを保持して停止しました。'); }
    finally { closeSync(fd); }
  } catch (error) {
    if (error instanceof PersistentReviewError) throw error;
    throw new PersistentReviewError('移行用のデータ・ログイン設定・専用ディスクを確認できません。新規作成や初期化は行わず停止しました。');
  }
}
