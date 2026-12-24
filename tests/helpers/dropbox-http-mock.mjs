// Loaded only by the isolated browser harness using Node --import. No external I/O.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const directory = process.env.SMILE_BROWSER_FIXTURE_DIR;
if (!directory) throw new Error('Dropbox browser fixture directory required');
const folderPath = '/歯周基本治療研究会/smileバックアップ';
const original = globalThis.fetch, files = new Map(); let sequence = 0;
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
function checksum(bytes) { const outer = createHash('sha256'); for (let at = 0; at < bytes.length; at += 4194304) outer.update(createHash('sha256').update(bytes.subarray(at, at + 4194304)).digest()); return outer.digest('hex'); }
const clean = file => { const { bytes, path, ...metadata } = file; void bytes; void path; return metadata; };
globalThis.fetch = async (request, options = {}) => {
  const url = new URL(typeof request === 'string' || request instanceof URL ? request : request.url);
  if (!['api.dropboxapi.com', 'content.dropboxapi.com'].includes(url.hostname)) {
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return original(request, options);
    throw new Error('External request blocked in Dropbox browser fixture');
  }
  appendFileSync(join(directory, 'dropbox-calls.txt'), url.pathname + '\n');
  const headers = new Headers(options.headers), body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
  if (url.pathname === '/oauth2/token') return json({ access_token: 'SYNTHETIC-DROPBOX-TOKEN' });
  if (url.pathname.endsWith('/files/get_metadata')) {
    if (body.path === 'id:fixtureShared') return json({ '.tag': 'folder', id: 'id:fixtureShared', path_lower: folderPath, path_display: folderPath, sharing_info: { parent_shared_folder_id: '77777', read_only: false } });
    const file = files.get(body.path) ?? [...files.values()].find(value => value.path === body.path);
    return file ? json({ '.tag': 'file', ...clean(file) }) : json({ error: { '.tag': 'path', path: { '.tag': 'not_found' } } }, 409);
  }
  const arg = JSON.parse(headers.get('Dropbox-API-Arg') ?? '{}');
  if (url.pathname.endsWith('/files/upload')) {
    const bytes = Buffer.from(options.body), name = arg.path.slice(arg.path.lastIndexOf('/') + 1);
    const file = { id: 'id:fixtureFile' + (++sequence), rev: 'fixtureRev' + sequence, name, size: bytes.length, content_hash: checksum(bytes), path_lower: folderPath + '/' + name, path: arg.path, bytes };
    files.set(file.id, file); return json(clean(file));
  }
  if (url.pathname.endsWith('/files/download')) {
    if (existsSync(join(directory, 'dropbox-fail'))) return json({}, 503);
    const file = files.get(arg.path); const safeHeader = JSON.stringify(clean(file)).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    return new Response(file.bytes, { headers: { 'Dropbox-API-Result': safeHeader } });
  }
  throw new Error('Unexpected fixture Dropbox endpoint');
};
