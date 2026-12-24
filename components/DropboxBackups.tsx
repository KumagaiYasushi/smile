'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiJson } from '@/lib/client-api';
import type { DropboxBackupStatus } from '@/types/dropbox-backup';
import styles from '@/app/(protected)/backups/backups.module.css';
const time = (value: string) => new Date(value).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false });
export default function DropboxBackups({ onSaved }: { onSaved?: () => void }) {
  const [data, setData] = useState<DropboxBackupStatus | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const request = useRef<AbortController | null>(null), mounted = useRef(true);
  const run = useCallback(async (save = false) => {
    setBusy(true); setError(''); setNotice(''); const controller = new AbortController(); request.current = controller;
    const timer = setTimeout(() => controller.abort(), save ? 300000 : 20000);
    try {
      const result: DropboxBackupStatus = await apiJson('/api/backups/dropbox', { signal: controller.signal, ...(save ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'save' }) } : {}) });
      if (mounted.current) { setData(result); if (save) setNotice('Dropboxへ保存し、取り出したコピーの一時復元と照合が完了しました。'); }
    } catch (error) { if (mounted.current) { if (!save) setData(null); setError(controller.signal.aborted ? '応答を確認できませんでした。処理が完了している場合があります。保存状況を更新してください。' : error instanceof Error ? error.message : 'Dropboxへの保存を確認できませんでした。'); } }
    finally { clearTimeout(timer); if (mounted.current) { setBusy(false); if (save) onSaved?.(); } }
  }, [onSaved]);
  useEffect(() => { mounted.current = true; const timer = setTimeout(() => { void run(); }, 0); return () => { clearTimeout(timer); mounted.current = false; request.current?.abort(); }; }, [run]);
  return <section className={`${styles.automatic} space-y-4`} aria-label="Dropboxへのバックアップ">
    <div className={styles.cardHeader}><div><h2 className="text-xl font-extrabold text-emerald-900">Dropboxへのバックアップ</h2><p className={`${styles.hint} mt-2`}>研究会の共有フォルダへ、暗号化したコピーを別保存します。</p></div><button className={styles.button} disabled={busy} onClick={() => run()}>Dropbox保存状況を更新</button></div>
    {error && <p role="alert" className={styles.error}>{error}</p>}{notice && <p role="status" className={styles.result}>{notice}</p>}
    {!data && busy && <p role="status">Dropboxの設定を確認しています…</p>}
    {data && !data.configured && <div className={styles.notice}><h3 className="font-bold">Dropboxは未設定です</h3><p>担当者が共有フォルダと接続を設定すると、自動保存を開始します。現在のローカルバックアップは引き続き利用できます。</p></div>}
    {data?.configured && <>
      <div className={styles.location}><h3 className="font-bold">Dropboxの保存先</h3><p className={styles.path}>{data.folder}</p><p className={styles.hint}>共有メンバーと権限はDropbox側で確認してください。</p></div>
      {data.failed_at && <p className={styles.notice}>Dropboxへの保存・確認に失敗した記録があります：{time(data.failed_at)}（日本時間）。ローカル保存の結果は上段で確認できます。</p>}
      {data.cleanup_pending && <p className={styles.notice}>30日を過ぎたコピーの整理に要確認の項目があります。該当コピーは保持しています。</p>}
      <button className={`${styles.button} ${styles.primary}`} disabled={busy} onClick={() => run(true)}>{busy ? '保存状況を確認中…' : 'Dropboxへ今すぐ保存'}</button>
      {data.latest ? <div className={styles.result}><h3 className="font-bold">保存・復元照合の最終成功記録</h3><p className="mt-2">{time(data.latest.saved_at)}（日本時間）</p><p className={styles.hint}>元のコピーの保存日時：{time(data.latest.snapshot_at)}（日本時間）</p><p className="mt-2">イベント{data.latest.check.counts.events}件 ／ 参加者{data.latest.check.counts.participants}件 ／ 領収書{data.latest.check.counts.receipts}件 ／ 下書き{data.latest.check.counts.drafts}件</p><p className={styles.hint}>暗号化したファイルをDropboxから取り出し、全{data.latest.check.tables}テーブル・DB定義・ログイン設定が保存時点と一致することを確認しました。</p><p className={styles.path}>{data.latest.file_name}</p></div> : <p className={styles.notice}>Dropboxへの保存完了はまだ確認できていません。</p>}
      <p className={styles.hint}>起動中は約5分ごとに新しいコピーを確認して保存します。Dropboxにはこの機能のコピーを30日間保持し、新しい保存・取得・復元照合の成功後に、このシステムが記録した古いコピーだけを整理します。</p>
    </>}
    <p className={styles.hint}>研究会メンバーがダウンロードしたファイルを復元確認するには、別途共有するバックアップ用パスワードが必要です。パスワードはDropboxのフォルダへ保存しません。現在のデータを置き換える復元操作は行いません。</p>
  </section>;
}
