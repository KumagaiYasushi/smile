import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createAutomaticBackup, inspectRestoredSnapshot } from './automatic-backup.ts';
import { ARCHIVE_LIMIT, encryptSnapshot, inspectEncryptedSnapshot } from './backup-archive.ts';
import { TaskError } from '../types/task.ts';
import type { RestoreCheck } from '../types/automatic-backup.ts';
import type { DropboxBackupStatus } from '../types/dropbox-backup.ts';

type Connection = { kind: 'smile-dropbox-v1'; source: string; client_id: string; refresh_token: string; namespace: string; folder_id: string; folder: string; shared_folder_id: string; key: string; salt: string };
type FileMeta = { '.tag': 'file'; id: string; rev: string; name: string; size: number; content_hash: string; path_lower: string };
type RecordEntry = { saved_at: string; snapshot_at: string; file_name: string; file_id: string; rev: string; manifest: string; snapshot_version: string; check: RestoreCheck };
type State = { kind: 'smile-dropbox-state-v1'; binding: string; records: RecordEntry[]; failed_at: string | null; cleanup_pending: boolean };
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
function issue(message = 'Dropboxへの保存を完了できませんでした。接続と空き容量を確認してください。', status = 409): never { throw new TaskError(message, status); }
function safe(path: string) {
  const absolute = resolve(path); let current = parse(absolute).root;
  for (const part of absolute.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, part);
    try { if (lstatSync(current).isSymbolicLink()) issue('Dropbox接続設定の保存先にリンクは使用できません。'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  }
}
function load(path: string) {
  safe(path); const stat = lstatSync(path); if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1048576 || (stat.mode & 0o077)) issue('Dropbox接続設定の形式・権限を確認してください。');
  const result: unknown = JSON.parse(readFileSync(path, 'utf8')); if (!result || typeof result !== 'object' || Array.isArray(result)) issue();
  return result as Record<string, unknown>;
}
function atomic(path: string, value: unknown) {
  safe(path); mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = path + '.' + randomBytes(8).toString('hex') + '.tmp';
  try { writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 }); renameSync(temporary, path); } finally { rmSync(temporary, { force: true }); }
}
const headerJson = (value: unknown) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
function writableShareId(folder: Record<string, unknown>): string | null {
  const info = folder.sharing_info as { shared_folder_id?: unknown; parent_shared_folder_id?: unknown; read_only?: unknown } | undefined;
  const id = info?.shared_folder_id ?? info?.parent_shared_folder_id;
  return info?.read_only === false && typeof id === 'string' && /^\d+$/.test(id) ? id : null;
}
async function responseJson(response: Response, acceptNotFound = false) {
  if (!response.ok && !(acceptNotFound && response.status === 409)) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) issue('Dropboxの接続またはアプリ権限を確認してください。');
    if (response.status === 429) issue('Dropboxへの接続が混み合っています。しばらく待って再確認してください。');
    issue();
  }
  const reader = response.body?.getReader(); let text = '', bytes = 0; const decoder = new TextDecoder();
  if (!reader) issue();
  try { for (;;) { const part = await reader.read(); if (part.done) break; bytes += part.value.length; if (bytes > 262144) issue(); text += decoder.decode(part.value, { stream: true }); } text += decoder.decode(); }
  finally { await reader.cancel(); }
  return JSON.parse(text) as Record<string, unknown>;
}
/** Dropbox's published 4 MiB block content-hash algorithm (transfer interoperability). */
export function dropboxContentHash(path: string) {
  const fd = openSync(path, 'r'), block = Buffer.alloc(4 * 1024 * 1024), result = createHash('sha256');
  try { for (;;) { let n = 0; while (n < block.length) { const size = readSync(fd, block, n, block.length - n, null); if (!size) break; n += size; } if (!n) break; result.update(createHash('sha256').update(block.subarray(0, n)).digest()); if (n < block.length) break; } return result.digest('hex'); }
  finally { closeSync(fd); }
}
export function dropboxConnectionPath(directory: string, backupRoot?: string) {
  return join(resolve(backupRoot ?? join(homedir(), 'SmileBackups')), 'connections', 'dropbox-' + sha(resolve(directory)).slice(0, 32) + '.json');
}
export function dropboxAuthorization(clientId: string) {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(clientId)) issue('DropboxアプリのApp keyを確認してください。');
  const verifier = randomBytes(48).toString('base64url');
  const url = new URL('https://www.dropbox.com/oauth2/authorize');
  url.search = new URLSearchParams({ client_id: clientId, response_type: 'code', token_access_type: 'offline', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), scope: 'account_info.read files.metadata.read files.content.read files.content.write' }).toString();
  return { verifier, url: url.href };
}
export async function connectDropbox(input: { client_id: string; code: string; verifier: string; folder: string }, fetcher: typeof fetch = fetch) {
  if (!/^\/(?!$)(?!.*(?:^|\/)\.\.?\/)[^\r\n\0]{1,1000}$/.test(input.folder) || input.folder.endsWith('/') || input.folder.includes('//') || input.folder.split('/').some(part => part === '.' || part === '..')) issue('Dropbox内の専用共有フォルダを指定してください。');
  const token = await responseJson(await fetcher('https://api.dropboxapi.com/oauth2/token', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id: input.client_id, code: input.code, code_verifier: input.verifier }) }));
  if (typeof token.access_token !== 'string' || typeof token.refresh_token !== 'string') issue('Dropboxの長期接続を取得できませんでした。offline接続を確認してください。');
  const headers = { Authorization: 'Bearer ' + token.access_token, 'Content-Type': 'application/json' };
  const account = await responseJson(await fetcher('https://api.dropboxapi.com/2/users/get_current_account', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers, body: 'null' }));
  const info = account.root_info as { root_namespace_id?: string } | undefined, namespace = info?.root_namespace_id;
  if (typeof namespace !== 'string' || !/^\d+$/.test(namespace)) issue('Dropboxの保存領域を確認できません。');
  const folder = await responseJson(await fetcher('https://api.dropboxapi.com/2/files/get_metadata', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { ...headers, 'Dropbox-API-Path-Root': headerJson({ '.tag': 'root', root: namespace }) }, body: JSON.stringify({ path: input.folder }) }));
  const sharedFolderId = writableShareId(folder);
  if (folder['.tag'] !== 'folder' || typeof folder.id !== 'string' || !/^id:[a-zA-Z0-9_-]+$/.test(folder.id) || typeof folder.path_display !== 'string' || !sharedFolderId) issue('書き込み可能なDropbox共有フォルダを指定してください。共有設定はDropboxで確認してください。');
  return { client_id: input.client_id, refresh_token: token.refresh_token, namespace, folder_id: folder.id, folder: folder.path_display, shared_folder_id: sharedFolderId };
}
export function storeDropboxConnection(directory: string, connection: Omit<Connection, 'kind' | 'source'>, backupRoot?: string) {
  const path = dropboxConnectionPath(directory, backupRoot); safe(path); if (existsSync(path)) issue('Dropbox接続は設定済みです。既存の暗号化設定を上書きしません。');
  const data = { kind: 'smile-dropbox-v1', source: sha(resolve(directory)), ...connection }; atomic(path, data);
  return path;
}

/** Read one explicitly selected encrypted copy. No active DB or connection settings are written. */
export async function downloadDropboxSnapshot(c: Awaited<ReturnType<typeof connectDropbox>>, name: string, output: string, fetcher: typeof fetch = fetch) {
  if (!/^smile-[a-f0-9]{12}-daily-\d{8}-[a-f0-9]{16}\.smilebackup$/.test(name)) issue('Macで確認した保存名を指定してください。');
  safe(output);
  const token = await responseJson(await fetcher('https://api.dropboxapi.com/oauth2/token', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.client_id }) }));
  if (typeof token.access_token !== 'string' || !token.access_token) issue();
  const headers = { Authorization: 'Bearer ' + token.access_token, 'Dropbox-API-Path-Root': headerJson({ '.tag': 'root', root: c.namespace }) };
  const rpc = async (path: string) => responseJson(await fetcher('https://api.dropboxapi.com/2/files/get_metadata', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) }));
  const folder = await rpc(c.folder_id);
  if (folder['.tag'] !== 'folder' || folder.id !== c.folder_id || typeof folder.path_lower !== 'string' || writableShareId(folder) !== c.shared_folder_id) issue('Dropbox共有先または権限が変わっています。保存先を確認してください。');
  const folderPath = folder.path_lower as string;
  function metadata(value: Record<string, unknown>) {
    if (value['.tag'] !== undefined && value['.tag'] !== 'file' || typeof value.id !== 'string' || !/^id:[a-zA-Z0-9_-]+$/.test(value.id) || typeof value.rev !== 'string' || !value.rev || value.name !== name || !Number.isSafeInteger(value.size) || Number(value.size) <= 53 || Number(value.size) > ARCHIVE_LIMIT || typeof value.content_hash !== 'string' || !/^[a-f0-9]{64}$/.test(value.content_hash) || typeof value.path_lower !== 'string' || !value.path_lower.startsWith(folderPath + '/')) issue('Dropboxの保存内容を確認できません。');
    return value as unknown as FileMeta;
  }
  const remote = metadata(await rpc(c.folder_id + '/' + name));
  const response = await fetcher('https://content.dropboxapi.com/2/files/download', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120000), headers: { ...headers, 'Dropbox-API-Arg': headerJson({ path: remote.id }) } });
  if (!response.ok || !response.body) { await response.body?.cancel(); issue('Dropboxから選択したコピーを取得できませんでした。'); }
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, fd: number | undefined, created = false;
  try {
    const returned = metadata(JSON.parse(response.headers.get('Dropbox-API-Result') ?? '{}'));
    if (returned.id !== remote.id || returned.rev !== remote.rev || returned.size !== remote.size || returned.content_hash !== remote.content_hash) issue('取得中にDropboxのコピーが変わりました。');
    fd = openSync(output, 'wx', 0o600); created = true; reader = response.body.getReader(); let bytes = 0;
    for (;;) {
      const part = await reader.read(); if (part.done) break; bytes += part.value.length;
      if (bytes > remote.size || bytes > ARCHIVE_LIMIT) issue('取得したコピーの容量が一致しません。');
      let written = 0; while (written < part.value.length) written += writeSync(fd, part.value, written, part.value.length - written);
    }
    closeSync(fd); fd = undefined;
    if (bytes !== remote.size || dropboxContentHash(output) !== remote.content_hash) issue('取得したコピーの内容が一致しません。');
    return { id: remote.id, revision: remote.rev, name: remote.name, content_hash: remote.content_hash };
  } catch {
    if (created) rmSync(output, { force: true });
    issue('Dropboxから取得したコピーを確認できませんでした。データは配置していません。');
  } finally { if (fd !== undefined) closeSync(fd); if (reader) await reader.cancel(); else await response.body.cancel(); }
}
function connection(path: string, source: string): Connection {
  const c = load(path);
  if (c.kind !== 'smile-dropbox-v1' || c.source !== source || typeof c.client_id !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(c.client_id) || typeof c.refresh_token !== 'string' || c.refresh_token.length < 8 || c.refresh_token.length > 16384 || typeof c.namespace !== 'string' || !/^\d+$/.test(c.namespace) || typeof c.folder_id !== 'string' || !/^id:[a-zA-Z0-9_-]+$/.test(c.folder_id) || typeof c.folder !== 'string' || typeof c.shared_folder_id !== 'string' || typeof c.key !== 'string' || !/^[a-f0-9]{64}$/.test(c.key) || typeof c.salt !== 'string' || !/^[a-f0-9]{32}$/.test(c.salt)) issue('Dropboxの接続設定を確認してください。');
  return c as unknown as Connection;
}
export function createDropboxBackup(directory: string, options: { manager: ReturnType<typeof createAutomaticBackup>; backupRoot?: string; fetcher?: typeof fetch; now?: () => Date }) {
  const path = dropboxConnectionPath(directory, options.backupRoot), statePath = path + '.state', source = sha(resolve(directory));
  const fetcher = options.fetcher ?? fetch, clock = options.now ?? (() => new Date());
  const binding = (c: Connection) => sha(JSON.stringify([c.namespace, c.folder_id, c.salt]));
  function state(c: Connection): State {
    const blank: State = { kind: 'smile-dropbox-state-v1', binding: binding(c), records: [], failed_at: null, cleanup_pending: false };
    if (!existsSync(statePath)) return blank;
    const s = load(statePath); if (s.kind !== blank.kind || s.binding !== blank.binding || !Array.isArray(s.records) || s.records.length > 1000) issue('Dropbox保存履歴を確認できません。履歴を保持して停止しました。');
    for (const r of s.records as RecordEntry[]) if (!r || typeof r.file_id !== 'string' || !/^id:[a-zA-Z0-9_-]+$/.test(r.file_id) || typeof r.rev !== 'string' || !/^[a-f0-9]{64}$/.test(r.manifest) || typeof r.file_name !== 'string' || !r.file_name.startsWith('smile-' + source.slice(0, 12) + '-daily-') || typeof r.saved_at !== 'string' || !Number.isFinite(Date.parse(r.saved_at)) || !r.check || r.check.records_match !== true || r.check.settings_match !== true) issue('Dropbox保存履歴を確認できません。');
    return s as unknown as State;
  }
  function status(): DropboxBackupStatus {
    if (!existsSync(path)) return { configured: false, folder: null, checked_at: clock().toISOString(), latest: null, failed_at: null, cleanup_pending: false };
    const c = connection(path, source), s = state(c), last = s.records.at(-1);
    return { configured: true, folder: c.folder, checked_at: clock().toISOString(), latest: last ? { saved_at: last.saved_at, snapshot_at: last.snapshot_at, file_name: last.file_name, check: last.check } : null, failed_at: s.failed_at, cleanup_pending: s.cleanup_pending };
  }
  async function sync(fresh = false) {
    if (!existsSync(path)) return status();
    if (!options.manager.status().supported) issue('保存済みの確認用システムで実行してください。');
    const c = connection(path, source), lock = path + '.lock', lockToken = randomBytes(16).toString('hex'); safe(lock);
    try { writeFileSync(lock, JSON.stringify({ pid: process.pid, token: lockToken }), { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const old = load(lock); let dead = false;
      if (typeof old.pid === 'number' && Number.isSafeInteger(old.pid) && old.pid > 0) try { process.kill(old.pid, 0); } catch (e) { dead = (e as NodeJS.ErrnoException).code === 'ESRCH'; }
      if (!dead) issue('Dropboxへの保存処理が実行中です。少し待ってください。');
      rmSync(lock); writeFileSync(lock, JSON.stringify({ pid: process.pid, token: lockToken }), { flag: 'wx', mode: 0o600 });
    }
    let temporary: string | undefined; let s: State | undefined;
    try {
      s = state(c);
      const selected = fresh ? await options.manager.save('manual') : options.manager.status().items[0] ?? await options.manager.save('daily');
      if (s.records.some(record => record.snapshot_version === selected.version && record.check.id === selected.id)) return status();
      if (s.records.length >= 1000) issue('Dropbox保存履歴が上限に達しました。履歴を確認してください。');
      const token = await responseJson(await fetcher('https://api.dropboxapi.com/oauth2/token', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.client_id, refresh_token: c.refresh_token }) }));
      if (typeof token.access_token !== 'string') issue('Dropboxの接続を更新できませんでした。');
      const headers = { Authorization: 'Bearer ' + token.access_token, 'Dropbox-API-Path-Root': headerJson({ '.tag': 'root', root: c.namespace }) };
      async function rpc(route: string, body: unknown) { return responseJson(await fetcher('https://api.dropboxapi.com/2/' + route, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })); }
      const folder = await rpc('files/get_metadata', { path: c.folder_id });
      if (folder['.tag'] !== 'folder' || folder.id !== c.folder_id || typeof folder.path_lower !== 'string') issue('Dropboxの保存先フォルダを確認できません。');
      if (writableShareId(folder) !== c.shared_folder_id) issue('Dropbox保存先の共有設定・書込権限が変わっています。');
      temporary = mkdtempSync(join(realpathSync(tmpdir()), 'smile-dropbox-transfer-')); chmodSync(temporary, 0o700);
      const encrypted = join(temporary, 'upload.smilebackup');
      const manifestHash = await options.manager.withVerifiedSnapshot(selected, async snapshot => {
        const checked = inspectRestoredSnapshot(snapshot); await encryptSnapshot(snapshot, encrypted, c); return checked.version;
      });
      const fileName = 'smile-' + source.slice(0, 12) + '-' + selected.id + '.smilebackup';
      const target = c.folder_id + '/' + fileName, size = lstatSync(encrypted).size, expectedHash = dropboxContentHash(encrypted);
      const metadataResponse = await fetcher('https://api.dropboxapi.com/2/files/get_metadata', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: target }) });
      let metadata: Record<string, unknown>, newlyUploaded = false;
      if (metadataResponse.status === 409) {
        // Only a path/not_found error permits a new upload. Other conflicts never overwrite.
        const details = (await responseJson(metadataResponse, true)).error as { '.tag'?: string; path?: { '.tag'?: string } } | undefined;
        if (details?.['.tag'] !== 'path' || details.path?.['.tag'] !== 'not_found') issue();
        async function content(route: string, arg: unknown, bytes: Buffer) { return responseJson(await fetcher('https://content.dropboxapi.com/2/' + route, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120000), headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': headerJson(arg) }, body: new Uint8Array(bytes).buffer })); }
        const commit = { path: target, mode: 'add', autorename: false, mute: true, strict_conflict: true };
        if (size <= 8 * 1024 * 1024) metadata = await content('files/upload', commit, readFileSync(encrypted));
        else {
          const fd = openSync(encrypted, 'r'); let offset = 0;
          try {
            const chunk = Buffer.alloc(8 * 1024 * 1024); let n = readSync(fd, chunk, 0, chunk.length, offset); const session = await content('files/upload_session/start', { close: false }, chunk.subarray(0, n)); offset += n;
            if (typeof session.session_id !== 'string') issue();
            while (offset < size) { n = readSync(fd, chunk, 0, Math.min(chunk.length, size - offset), offset); if (!n) issue(); const last = offset + n === size; const cursor = { session_id: session.session_id, offset };
              const result = await content(last ? 'files/upload_session/finish' : 'files/upload_session/append_v2', last ? { cursor, commit } : { cursor, close: false }, chunk.subarray(0, n)); offset += n; if (last) metadata = result;
            }
          } finally { closeSync(fd); }
        }
        newlyUploaded = true;
      } else metadata = await responseJson(metadataResponse);
      function meta(value: Record<string, unknown>): FileMeta { if (value['.tag'] !== undefined && value['.tag'] !== 'file' || typeof value.id !== 'string' || !/^id:[a-zA-Z0-9_-]+$/.test(value.id) || typeof value.rev !== 'string' || value.name !== fileName || typeof value.size !== 'number' || value.size <= 0 || value.size > ARCHIVE_LIMIT || typeof value.content_hash !== 'string' || !/^[a-f0-9]{64}$/.test(value.content_hash) || typeof value.path_lower !== 'string') issue('Dropbox側の保存内容を確認できません。'); return value as unknown as FileMeta; }
      const remote = meta(metadata!);
      if (newlyUploaded && (remote.size !== size || remote.content_hash !== expectedHash)) issue('Dropbox側のファイル容量・内容が一致しません。');
      const response = await fetcher('https://content.dropboxapi.com/2/files/download', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120000), headers: { ...headers, 'Dropbox-API-Arg': headerJson({ path: remote.id }) } });
      if (!response.ok || !response.body) issue('Dropboxから確認用コピーを取得できませんでした。');
      const downloadedMeta = meta(JSON.parse(response.headers.get('Dropbox-API-Result') ?? '{}')); if (downloadedMeta.id !== remote.id || downloadedMeta.rev !== remote.rev || downloadedMeta.content_hash !== remote.content_hash) issue('確認中にDropboxの保存内容が変わりました。');
      const downloaded = join(temporary, 'download.smilebackup'), fd = openSync(downloaded, 'wx', 0o600), reader = response.body.getReader(); let bytes = 0;
      try { for (;;) { const part = await reader.read(); if (part.done) break; bytes += part.value.length; if (bytes > remote.size || bytes > ARCHIVE_LIMIT) issue(); let written = 0; while (written < part.value.length) written += writeSync(fd, part.value, written, part.value.length - written); } }
      finally { closeSync(fd); await reader.cancel(); }
      if (bytes !== remote.size || dropboxContentHash(downloaded) !== remote.content_hash) issue('Dropboxから取得したコピーの内容が一致しません。');
      const checked = await inspectEncryptedSnapshot(downloaded, c); if (checked.version !== manifestHash || checked.id !== selected.id) issue('Dropboxから復元したコピーが、選んだ保存時点と一致しません。');
      s.records.push({ saved_at: clock().toISOString(), snapshot_at: selected.created_at, file_name: fileName, file_id: remote.id, rev: remote.rev, manifest: manifestHash, snapshot_version: selected.version, check: checked }); s.failed_at = null; s.cleanup_pending = false;
      // Persist success before retention; only IDs/revisions that this instance recorded are eligible.
      atomic(statePath, s);
      const cutoff = clock().getTime() - 30 * 86400000;
      for (const old of [...s.records]) {
        if (old.file_id === remote.id || Date.parse(old.saved_at) >= cutoff) continue;
        try { const existing = await rpc('files/get_metadata', { path: old.file_id }); if (existing.id !== old.file_id || existing.rev !== old.rev || existing.name !== old.file_name || typeof existing.path_lower !== 'string' || !existing.path_lower.startsWith(folder.path_lower + '/')) { s.cleanup_pending = true; continue; }
          await rpc('files/delete_v2', { path: old.file_id, parent_rev: old.rev }); s.records = s.records.filter(row => row !== old);
        } catch { s.cleanup_pending = true; }
      }
      atomic(statePath, s); return status();
    } catch {
      if (s) { s.failed_at = clock().toISOString(); atomic(statePath, s); }
      issue('Dropboxへの保存・復元照合を完了できませんでした。接続・権限・容量を確認し、再試行してください。');
    } finally { if (temporary) rmSync(temporary, { recursive: true, force: true }); try { if (load(lock).token === lockToken) rmSync(lock); } catch { /* Preserve missing or changed locks instead of removing another operation's lock. */ } }
  }
  return { status, sync };
}
