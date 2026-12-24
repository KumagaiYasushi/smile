// Only synthetic Dropbox responses. This module never contacts an external service.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export const mockFolder = '/歯周基本治療研究会/smileバックアップ';
export const mockClient = 'syntheticClient42';
const escaped = value => JSON.stringify(value).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const contentHash = bytes => { const hash = createHash('sha256'); for (let at = 0; at < bytes.length; at += 4194304) hash.update(createHash('sha256').update(bytes.subarray(at, at + 4194304)).digest()); return hash.digest('hex'); };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
export function migrationDropboxMock(initial = [], persistDirectory) {
  const files = new Map(), calls = [], failures = {}; let sequence = 0;
  const clean = file => { const { bytes, target, ...metadata } = file; void bytes; void target; return metadata; };
  function add(name, bytes, target = 'id:shared/' + name) {
    const file = { '.tag': 'file', id: 'id:copy' + (++sequence), rev: 'revision' + sequence, name, bytes, target,
      size: bytes.length, content_hash: contentHash(bytes), path_lower: mockFolder.toLowerCase() + '/' + name };
    files.set(file.id, file); return file;
  }
  for (const item of initial) add(item.name, item.bytes);
  const fetcher = async (request, options = {}) => {
    const url = new URL(request); calls.push(url.pathname);
    if (!['api.dropboxapi.com', 'content.dropboxapi.com'].includes(url.hostname)) throw new Error('External request blocked');
    if (failures.authorization) return json({}, 401);
    if (url.pathname === '/oauth2/token') return json({ access_token: 'SYNTHETIC-ACCESS-TOKEN', refresh_token: 'SYNTHETIC-REFRESH-TOKEN' });
    if (url.pathname.endsWith('/users/get_current_account')) return json({ root_info: { root_namespace_id: '123456' } });
    const headers = new Headers(options.headers);
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : {};
    if (url.pathname.endsWith('/files/get_metadata')) {
      if ([mockFolder, 'id:shared'].includes(body.path)) return json({ '.tag': 'folder', id: 'id:shared', path_display: mockFolder, path_lower: mockFolder.toLowerCase(),
        sharing_info: { parent_shared_folder_id: failures.changedShare ? '99999' : '77777', read_only: !!failures.readOnly } });
      const file = files.get(body.path) ?? [...files.values()].find(f => f.target === body.path);
      if (!file) return json({ error: { '.tag': 'path', path: { '.tag': 'not_found' } } }, 409);
      return json({ ...clean(file), ...(failures.oversized ? { size: 301 * 1024 * 1024 } : {}) });
    }
    const argument = JSON.parse(headers.get('Dropbox-API-Arg') ?? '{}');
    if (url.pathname.endsWith('/files/upload')) {
      const name = argument.path.slice(argument.path.lastIndexOf('/') + 1), bytes = Buffer.from(options.body);
      const file = add(name, bytes, argument.path);
      if (persistDirectory) writeFileSync(join(persistDirectory, name), bytes, { mode: 0o600 });
      return json(clean(file));
    }
    if (url.pathname.endsWith('/files/download')) {
      const file = files.get(argument.path); if (!file) return json({}, 409);
      const bytes = Buffer.from(file.bytes); if (failures.changedBytes) bytes[bytes.length - 1] ^= 1;
      return new Response(bytes, { headers: { 'Dropbox-API-Result': escaped({ ...clean(file), ...(failures.changedRevision ? { rev: 'changed' } : {}) }) } });
    }
    throw new Error('Unexpected synthetic Dropbox endpoint');
  };
  return { fetcher, files, calls, failures };
}
if (process.env.SMILE_MIGRATION_FIXTURE_DIR) {
  const directory = process.env.SMILE_MIGRATION_FIXTURE_DIR, seed = join(directory, 'migration-seed.json');
  const files = existsSync(seed) ? JSON.parse(readFileSync(seed, 'utf8')).map(row => ({ name: row.name, bytes: readFileSync(row.path) })) : [];
  globalThis.fetch = migrationDropboxMock(files, directory).fetcher;
}
