import type Database from 'better-sqlite3';
import { TaskError } from '../types/task.ts';

import type { MaterialFolder } from '../types/material-folder.ts';

export function parseMaterialFolder(input: unknown): MaterialFolder {
  if (!input || typeof input !== 'object') throw new TaskError('フォルダ情報を入力してください', 400);
  const { folderId, folderPath } = input as Partial<MaterialFolder>;
  if (typeof folderId !== 'string' || !/^id:[A-Za-z0-9_-]{5,190}$/.test(folderId)) {
    throw new TaskError('DropboxのフォルダID（id:から始まる値）を入力してください', 400);
  }
  if (typeof folderPath !== 'string' || !folderPath.startsWith('/') || folderPath.length > 500
      || folderPath.includes('\\') || [...folderPath].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
      || folderPath.split('/').slice(1).some(segment => !segment || segment === '.' || segment === '..')) {
    throw new TaskError('Dropbox内のフォルダパスを / から入力してください', 400);
  }
  return { folderId, folderPath };
}

/** The foreign key is the operations-system event ID; never derive it from the current date. */
export function createEventMaterialFolderStore(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS verification_event_material_folders(
      seminar_id INTEGER PRIMARY KEY REFERENCES seminars(id) ON DELETE CASCADE,
      folder_id TEXT UNIQUE NOT NULL,
      folder_path TEXT NOT NULL
    )
  `);
  function requireEvent(eventId: number) {
    if (!db.prepare('SELECT id FROM seminars WHERE id = ?').get(eventId)) {
      throw new TaskError('イベントが見つかりません', 404);
    }
  }
  function read(eventId: number) {
    requireEvent(eventId);
    return (db.prepare(`SELECT folder_id AS folderId, folder_path AS folderPath
      FROM verification_event_material_folders WHERE seminar_id = ?`).get(eventId) as MaterialFolder | undefined) ?? null;
  }
  const bind = db.transaction((eventId: number, input: unknown) => {
    const value = parseMaterialFolder(input);
    const current = read(eventId);
    if (current && current.folderId !== value.folderId) {
      throw new TaskError('別のフォルダに結び付いています。この試作では自動で置き換えません', 409);
    }
    if (db.prepare(`SELECT seminar_id FROM verification_event_material_folders
        WHERE folder_id = ? AND seminar_id <> ?`).get(value.folderId, eventId)) {
      throw new TaskError('このフォルダは別のイベントに結び付いています', 409);
    }
    if (!current || current.folderPath !== value.folderPath) {
      db.prepare(`INSERT INTO verification_event_material_folders(seminar_id, folder_id, folder_path)
        VALUES(?,?,?) ON CONFLICT(seminar_id) DO UPDATE SET folder_path = excluded.folder_path`)
        .run(eventId, value.folderId, value.folderPath);
    }
    return value;
  });
  return { read, bind };
}
