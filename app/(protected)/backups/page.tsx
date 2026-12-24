'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { apiJson } from '@/lib/client-api';
import { BACKUP_FILE_LABELS } from '@/types/backup-status';
import type { BackupItem, BackupList, BackupInspection } from '@/types/backup-status';
import styles from './backups.module.css';
import AutomaticBackups from '@/components/AutomaticBackups';
import DropboxBackups from '@/components/DropboxBackups';
const time = (value: string) => new Date(value).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false });
const size = (bytes: number | null) => bytes === null ? '未確認' : bytes < 1048576 ? `${(bytes / 1024).toLocaleString('ja-JP', { maximumFractionDigits: 1 })} KB` : `${(bytes / 1048576).toLocaleString('ja-JP', { maximumFractionDigits: 1 })} MB`;
function Inspection({ result }: { result: BackupInspection }) {
  return <section aria-label="コピーの読み取り確認結果" className={styles.result}>
    <h3 className="font-bold">読み取り確認の結果</h3>
    <p className="mt-2"><span className={styles.badge} data-tone={result.database === 'ok' ? 'green' : 'amber'}>データ：{result.database === 'ok' ? '読取確認済み' : '要確認'}</span> <span className={styles.badge} data-tone={result.settings === 'ok' ? 'green' : 'amber'}>ログイン設定：{result.settings === 'ok' ? '形式確認済み' : '要確認'}</span></p>
    {result.database === 'ok' && <dl className={styles.counts}>{([['events', 'イベント'], ['participants', '参加者'], ['receipts', '発行済み領収書']] as const).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{result.counts[key] === null ? '項目なし' : `${result.counts[key].toLocaleString()}件`}</dd></div>)}</dl>}
    {result.notes.length > 0 && <ul className="my-3 list-disc space-y-1 pl-5 text-sm">{result.notes.map(note => <li key={note}>{note}</li>)}</ul>}
    <p className={styles.hint}>確認日時：{time(result.checked_at)}（日本時間）。確認時点の結果です。</p>
    <p className={`${styles.hint} mt-2`}>復元テストは行っていません。現在のデータやパスワードとの一致、システム全体を復元できることは保証しません。</p>
  </section>;
}
export default function BackupsPage() {
  const [automaticRevision, setAutomaticRevision] = useState(0);
  const refreshAutomatic = useCallback(() => setAutomaticRevision(value => value + 1), []);
  const [data, setData] = useState<BackupList | null>(null), [error, setError] = useState(''), [loading, setLoading] = useState(true), [revision, setRevision] = useState(0);
  const [checking, setChecking] = useState<string | null>(null), [results, setResults] = useState<Record<string, BackupInspection>>({});
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController(); request.current = controller;
    const timer = setTimeout(() => { controller.abort(); setLoading(false); setError('読み込みに時間がかかっています。「一覧を更新」で再取得してください。'); }, 20000);
    apiJson('/api/backups', { signal: controller.signal }).then((result: BackupList) => {
      if (!controller.signal.aborted) { setData(result); setResults({}); setError(''); setLoading(false); }
    }).catch(error => { if (!controller.signal.aborted) { setError(error.message); setLoading(false); } }).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [revision]);
  async function inspect(item: BackupItem) {
    setChecking(item.id); setError('');
    // Clear previous success before every attempt; stale success is never shown after an error.
    setResults(current => { const next = { ...current }; delete next[item.id]; return next; });
    const controller = new AbortController(); request.current = controller;
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const result: BackupInspection = await apiJson('/api/backups', { method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: item.id, version: item.version }) });
      if (!controller.signal.aborted) setResults(current => ({ ...current, [item.id]: result }));
    } catch (error) { setError(controller.signal.aborted ? '確認に時間がかかっています。一覧を更新してから、もう一度確認してください。' : error instanceof Error ? error.message : '読み取り確認を完了できませんでした。'); }
    finally { clearTimeout(timer); setChecking(null); }
  }
  useEffect(() => () => request.current?.abort(), []);
  const latest = data?.items[0];
  return <div className={`${styles.page} space-y-5`}>
    <header className={styles.header}><div><h1>バックアップの確認</h1><p>自動保存の状況と、保存したデータの復元確認ができます。</p></div></header>
    <AutomaticBackups refreshKey={automaticRevision} />
    <DropboxBackups onSaved={refreshAutomatic} />
    <div className={styles.cardHeader}><h2 className="text-lg font-extrabold">更新前コピーの確認</h2><button disabled={loading || !!checking} className={styles.button} onClick={() => { request.current?.abort(); setLoading(true); setError(''); setRevision(n => n + 1); }}>{loading ? '読み込み中…' : '一覧を更新'}</button></div>
    <p className={styles.notice}>以下は<strong>システム更新前のコピー</strong>です。上の毎日の自動保存とは保存先が異なり、更新後に入力した内容は含まれません。</p>
    {error && <p role="alert" className={styles.error}>{error}{data && ' 一覧は前回取得した内容です。'}</p>}
    {!data && loading && <p role="status">保存先を確認しています…</p>}
    {data && <>
      <p className={styles.hint}>一覧取得：{time(data.checked_at)}（日本時間）{loading ? ' ／ 更新中は前回の一覧を表示しています。' : ''}</p>
      {!data.supported ? <section className={styles.help}><h2>この環境の保存先は未対応です</h2><p>{data.reason}</p></section> : <>
        <section aria-label="バックアップの保存先" className={styles.location}><h2>保存先</h2><p className={styles.path}>{data.path}</p><p className={`${styles.hint} mt-2`}>このシステムが動いている端末・サーバー内の更新前コピーです。別の場所への保存状況は、上段のDropboxの結果を確認してください。</p></section>
        <dl className={styles.overview}><div><dt>表示中のコピー</dt><dd>{data.items.length}件{data.limited ? '（最新50件）' : ''}</dd></div><div><dt>最新のデータファイル更新日時</dt><dd>{latest ? `${time(latest.saved_at)}（日本時間）` : '記録なし'}</dd></div></dl>
        <p className={styles.hint}>日時は保存ファイルの更新日時です。コピーや移動で変わる場合があるため、バックアップ完了日時とは限りません。新しい順に最大50件を表示します。</p>
        {!data.items.length && <p className={styles.empty}>更新前のコピーは見つかりませんでした。この表示だけでは、別の保存先にバックアップがあるかは判断できません。</p>}
        <section aria-label="更新前コピーの一覧" className={styles.list}>{data.items.map(item => <article key={item.id} aria-label={`コピー ${item.id}`} className={styles.card}>
          <div className={styles.cardHeader}><div className="min-w-0"><h2>{item.id}</h2><p className={`${styles.hint} mt-1`}>データファイル更新日時：{time(item.saved_at)}（日本時間） ／ {size(item.bytes)}</p></div><button className={styles.button} disabled={loading || !!checking} onClick={() => inspect(item)}>{checking === item.id ? '確認中…' : '読み取り確認'}</button></div>
          <dl className={styles.files}>{([['database', 'データ'], ['runtime', 'ログイン用設定'], ['marker', '検証用の識別設定']] as const).map(([key, label]) => <div key={key}><dt>{label}</dt><dd><span className={styles.badge} data-tone={item.files[key] === 'present' ? 'blue' : 'amber'}>{BACKUP_FILE_LABELS[item.files[key]]}</span></dd></div>)}</dl>
          <p className={styles.hint}>「あり」はファイルの存在だけを示します。{!results[item.id] && '内容は未確認です。'}</p>
          {results[item.id] && results[item.id].version === item.version && <Inspection result={results[item.id]} />}
          <details className={styles.details}><summary>保存範囲・保存先を見る</summary><p className={styles.path}>{item.path}</p><p className={`${styles.hint} mt-3`}>保存時点のイベント・参加者・発行済み領収書などのデータと、検証用ログイン設定を対象にします。システムのソース・起動用ライブラリ・Mac全体のファイルは含みません。</p></details>
        </article>)}</section>
      </>}
    </>}
    <section className={styles.help} aria-label="確認と復元について"><h2>更新前コピーについて</h2><p>下段の「読み取り確認」は更新前コピーのデータと設定の形式を調べます。上段の自動保存に対する「復元を確認」とは確認範囲が異なります。現在のデータを置き換える操作は行いません。設定の秘密の値は画面に表示しません。</p><p>実際のデータに戻すときは、システムを停止し、現在のデータを別保存してから、必要な時点のコピーと対応するシステム本体を確認します。画面に現在のデータを上書きするボタンは設けていません。</p></section>
    <Link href="/settings" className="inline-block py-2 text-sm font-bold text-sky-800 underline">システム設定に戻る</Link>
  </div>;
}
