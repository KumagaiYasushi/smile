'use client';

import { useState } from 'react';
import { dropboxFolderAddress, type MaterialFolder } from '@/types/material-folder';

export default function VerificationMaterialFolder({ eventId, initialFolder }: { eventId: number; initialFolder: MaterialFolder | null }) {
  const [folder, setFolder] = useState(initialFolder);
  const [folderId, setFolderId] = useState(initialFolder?.folderId ?? '');
  const [folderPath, setFolderPath] = useState(initialFolder?.folderPath ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/verification/materials/' + eventId, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId, folderPath }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'フォルダを保存できませんでした');
      setFolder(body); setNotice('既存フォルダとの結び付けを保存しました。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'フォルダを保存できませんでした');
    } finally { setSaving(false); }
  }
  return <div className="space-y-4">
    <section aria-label="講座の資料" className="rounded-xl border border-sky-100 bg-sky-50 p-4">
      <h2 className="font-bold">講座の資料</h2>
      {folder ? <>
        <p className="mt-2 break-all text-sm">{folder.folderPath}</p>
        <a href={dropboxFolderAddress(folder.folderPath)} target="_blank" rel="noopener noreferrer"
          className="mt-3 inline-block rounded-lg bg-sky-800 px-4 py-3 text-white">Dropboxで資料フォルダを開く</a>
      </> : <p className="mt-2 text-sm">資料フォルダは未登録です。</p>}
    </section>
    <form onSubmit={save} aria-label="既存フォルダの登録" className="space-y-3 rounded-xl border border-slate-200 p-4">
      <h2 className="font-bold">既存フォルダを結び付ける</h2>
      <p className="text-sm text-slate-600">Dropboxにログインし、閲覧権のある人だけが開けます。フォルダの作成・共有・変更は行いません。</p>
      <label className="block text-sm">DropboxフォルダID
        <input required maxLength={193} value={folderId} onChange={e => setFolderId(e.target.value)}
          readOnly={folder !== null} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2" placeholder="id:example001" />
      </label>
      <label className="block text-sm">Dropboxフォルダパス
        <input required maxLength={500} value={folderPath} onChange={e => setFolderPath(e.target.value)}
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2" placeholder="/検証用/20270115_サンプル講座" />
      </label>
      <button type="submit" disabled={saving} className="rounded-lg bg-sky-800 px-4 py-3 text-white disabled:opacity-50">{saving ? '保存中…' : '結び付けを保存'}</button>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="text-sm text-sky-800">{notice}</p>}
    </form>
  </div>;
}
