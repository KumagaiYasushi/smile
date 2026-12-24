'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiJson } from '@/lib/client-api';
import type { AutomaticBackupItem, AutomaticBackupStatus, RestoreCheck } from '@/types/automatic-backup';
import styles from '@/app/(protected)/backups/backups.module.css';

const time = (value: string) => new Date(value).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false });
const endpoint = '/api/backups/automatic';
function Check({ result }: { result: RestoreCheck }) {
  return <section className={styles.result} aria-label="一時復元の確認結果">
    <h4 className="font-bold">一時復元：照合済み</h4>
    <p className="mt-2">全{result.tables}テーブルの記録・DB定義・ログイン設定が保存時点と一致しました。</p>
    <dl className={styles.counts}>{([['events', 'イベント'], ['participants', '参加者'], ['receipts', '発行済み領収書'], ['drafts', 'メール下書き'], ['accounts', 'アカウント']] as const).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{result.counts[key].toLocaleString()}件</dd></div>)}</dl>
    {result.paid_total !== null && <p>入金済みの実入金額合計：¥{BigInt(result.paid_total).toLocaleString('ja-JP')}</p>}
    <p className={`${styles.hint} mt-2`}>確認日時：{time(result.checked_at)}（日本時間）。別の一時フォルダに戻して照合し、一時コピーは削除しました。現在のデータは置き換えていません。</p>
    <p className={`${styles.hint} mt-2`}>実際のログイン操作や、端末・サーバー全体とシステム本体の復旧を確認した結果ではありません。</p>
  </section>;
}
export default function AutomaticBackups({ refreshKey = 0 }: { refreshKey?: number }) {
  const [data, setData] = useState<AutomaticBackupStatus | null>(null), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<string | null>('load');
  const request = useRef<AbortController | null>(null), mounted = useRef(true);
  const reload = useCallback(async () => {
    setBusy('load'); setError(''); setNotice('');
    const controller = new AbortController(); request.current = controller;
    const timer = setTimeout(() => controller.abort(), 20000);
    try { const result: AutomaticBackupStatus = await apiJson(endpoint, { signal: controller.signal }); if (mounted.current) setData(result); }
    catch (error) { if (mounted.current) { setData(null); setError(error instanceof Error ? error.message : '自動保存先を確認できませんでした。'); } }
    finally { clearTimeout(timer); if (mounted.current) setBusy(null); }
  }, []);
  useEffect(() => { mounted.current = true; const timer = setTimeout(() => { void reload(); }, 0); return () => { clearTimeout(timer); mounted.current = false; request.current?.abort(); }; }, [reload, refreshKey]);
  async function run(action: 'save' | 'verify', item?: AutomaticBackupItem) {
    setBusy(item?.id ?? 'save'); setError(''); setNotice('');
    if (item) setData(current => current && ({ ...current, items: current.items.map(row => row.id === item.id ? { ...row, check: null } : row) }));
    const controller = new AbortController(); request.current = controller;
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      await apiJson(endpoint, { method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(item ? { action, id: item.id, version: item.version } : { action }) });
      const result: AutomaticBackupStatus = await apiJson(endpoint, { signal: controller.signal });
      if (mounted.current) { setData(result); setNotice(action === 'save' ? '現在のデータを保存し、一時復元で照合しました。' : '選んだコピーの一時復元と照合が完了しました。'); }
    } catch (error) {
      if (mounted.current) setError(controller.signal.aborted ? '処理の応答を確認できませんでした。サーバー側で完了している場合があります。「自動保存の一覧を更新」で結果を確認してください。' : error instanceof Error ? error.message : '処理を完了できませんでした。');
    } finally { clearTimeout(timer); if (mounted.current) setBusy(null); }
  }
  const latest = data?.items[0];
  const old = latest && Date.parse(data!.checked_at) - Date.parse(latest.created_at) > 86400000;
  return <section className={`${styles.automatic} space-y-4`} aria-label="自動バックアップと復元確認">
    <div className={styles.cardHeader}><div><h2 className="text-xl font-extrabold text-emerald-900">自動バックアップと復元確認</h2><p className={`${styles.hint} mt-2`}>起動中は毎日保存し、保存したデータを別フォルダに戻して照合します。</p></div><button className={styles.button} disabled={!!busy} onClick={reload}>自動保存の一覧を更新</button></div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {notice && <p role="status" className={styles.result}>{notice}</p>}
    {busy === 'load' && <p role="status">自動保存の状況を確認しています…</p>}
    {data && !data.supported && <p className={styles.notice}>{data.reason}</p>}
    {data?.supported && <>
      <dl className={styles.overview}>
        <div><dt>自動保存の動作</dt><dd>{data.worker === 'running' ? data.storage === 'server' ? 'サーバーで稼働中' : '起動中' : '停止・要確認'}</dd></div>
        <div><dt>最後に保存した日時</dt><dd>{latest ? time(latest.created_at) + '（日本時間）' : 'まだ保存されていません'}</dd></div>
        <div><dt>保存期間</dt><dd>30日間</dd></div>
      </dl>
      {(data.worker !== 'running' || old || !latest) && <p className={styles.notice}>{data.storage === 'server' ? 'サーバーの自動保存が停止中、または新しい保存を確認できていません。担当者が稼働状況を確認し、一覧を更新してください。「今すぐ保存」も使えます。' : '自動保存が停止中、または新しい保存を確認できていません。いつもの起動スクリプトで起動し、一覧を更新してください。「今すぐ保存」も使えます。'}</p>}
      {data.last_failure && <p className={styles.notice}>保存または復元確認に失敗した記録があります：{time(data.last_failure)}（日本時間）。空き容量と権限を確認し、保存・確認をやり直してください。</p>}
      {data.attention && <p className={styles.notice}>読み取れない自動保存フォルダがあります。該当ファイルは削除せず残しています。</p>}
      <div className={styles.location}><h3 className="font-bold">{data.storage === 'server' ? '保存先（サーバー内）' : '本体フォルダとは別の保存先'}</h3><p className={styles.path}>{data.path}</p><p className={`${styles.hint} mt-2`}>{data.storage === 'server' ? 'このサーバーの保存領域に保存しています。操作しているスタッフのPCには保存しません。別保存先へのコピーは、Dropboxの保存・復元照合の結果を確認してください。' : 'このMac内です。Macの故障・紛失に備える外付けディスクやサーバーへの保存は、別途必要です。'}</p></div>
      <p className={styles.hint}>日本時間で1日1回、その日の初回起動時に保存します。日付をまたいで起動中なら約5分以内、停止・スリープ中なら次の起動・復帰後に保存します。保存後の入力は次のコピーまで含まれません。</p>
      <button className={`${styles.button} ${styles.primary}`} disabled={!!busy} onClick={() => run('save')}>{busy === 'save' ? '保存・一時復元を確認中…' : '今すぐ保存'}</button>
      <p className={styles.hint}>新しい保存と復元確認の成功後、30日を過ぎたこの機能のコピーだけを整理します。手動アーカイブ・初回コピー・更新前コピーは対象に含みません。</p>
      <section className={styles.list} aria-label="自動保存の一覧">
        {!data.items.length && <p>自動保存の記録はまだありません。</p>}
        {data.items.map((item, index) => <article key={item.id} className={styles.card} aria-label={`自動保存 ${item.id}`}>
          <div className={styles.cardHeader}><div><h3 className="font-bold">{time(item.created_at)}（日本時間）</h3><p className={styles.hint}>{item.reason === 'daily' ? '毎日の自動保存' : '今すぐ保存'} ／ {(item.bytes / 1024).toLocaleString('ja-JP', { maximumFractionDigits: 1 })} KB</p></div><button disabled={!!busy} className={styles.button} onClick={() => run('verify', item)}>{busy === item.id ? '一時復元を確認中…' : '復元を確認'}</button></div>
          {item.check ? <details className={styles.details} open={index === 0}><summary>一時復元：照合済み・結果を見る</summary><Check result={item.check} /></details> : <p className={`${styles.notice} mt-3`}>このコピーの復元確認結果は未確認です。再確認してください。</p>}
          <p className={`${styles.hint} mt-3`}>保存名：{item.id}</p>
        </article>)}
      </section>
      {data.limited && <p className={styles.hint}>新しい順に最新50件を表示しています。</p>}
      <p className={styles.hint}>保存範囲：イベント・参加者・請求入金・受付・出席・下書き・発行済み領収書・ログイン情報などのDB全体と確認用設定。システム本体・起動用ライブラリ・端末やサーバー全体は含みません。実際のデータへの復元は、停止・退避・照合の手順を確認してから行います。</p>
    </>}
  </section>;
}
