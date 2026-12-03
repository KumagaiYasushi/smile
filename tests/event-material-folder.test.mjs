import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createEventMaterialFolderStore, parseMaterialFolder } from '../lib/event-material-folder.ts';
import { dropboxFolderAddress } from '../types/material-folder.ts';

const example = {folderId:'id:example01',folderPath:'/検証用/20270115_サンプル講座'};
function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE seminars(id INTEGER PRIMARY KEY, dates TEXT NOT NULL);
    INSERT INTO seminars VALUES (7,'["2027-01-15"]'),(8,'["2027-01-15"]')`);
  return { db, store: createEventMaterialFolderStore(db) };
}

test('an event keeps the same folder after its date changes; retry is idempotent', t => {
  const {db, store}=fixture(t);
  assert.equal(store.read(7),null);
  assert.deepEqual(store.bind(7,example),example);
  assert.deepEqual(store.bind(7,example),example);
  db.exec(`UPDATE seminars SET dates='["2027-02-28"]' WHERE id=7`);
  assert.deepEqual(store.read(7),example);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM verification_event_material_folders').get().n,1);
});

test('another event on the same date does not inherit or reuse the folder', t => {
  const {store}=fixture(t);
  store.bind(7,example);
  assert.equal(store.read(8),null);
  assert.throws(() => store.bind(8,example), {status:409});
  assert.throws(() => store.bind(99,example), {status:404});
});

test('same Dropbox ID can refresh its path but never silently switches to a new folder', t => {
  const {store}=fixture(t);
  store.bind(7,example);
  const renamed={...example,folderPath:'/検証用/名称を変更したサンプル講座'};
  assert.deepEqual(store.bind(7,renamed),renamed);
  assert.throws(() => store.bind(7,{...renamed,folderId:'id:example02'}),{status:409});
  assert.deepEqual(store.read(7),renamed);
});

test('folder paths cannot be URLs or escape the displayed directory', () => {
  for (const folderPath of ['https://example.org/','/','/A/../B','//A','/A/','/A\\B','/A\nB']) {
    assert.throws(() => parseMaterialFolder({...example,folderPath}),{status:400});
  }
  assert.throws(() => parseMaterialFolder({...example,folderId:'token'}),{status:400});
  const url=new URL(dropboxFolderAddress('/検証用/日本 語#講座'));
  assert.equal(url.origin,'https://www.dropbox.com');
  assert.equal(decodeURIComponent(url.pathname),'/home/検証用/日本 語#講座');
  assert.equal(url.hash,'');
});
