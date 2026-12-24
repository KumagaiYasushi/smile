'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { apiJson } from '@/lib/client-api';
import { parseLunch, lunchCost, summarizeLunch, LUNCH_TARGET_LABELS, LUNCH_STATUS_LABELS,defaultLunch,lunchTargets,lunchTargetLabel,lunchQuantities } from '@/types/lunch';
import type { LunchPlan, LunchInput, LunchData, LunchTarget, LunchStatus, LunchSnapshot, LunchCounts } from '@/types/lunch';

import { emptyLunchListFilter, filterLunchList, lunchListDates } from '@/types/lunch-list';
import styles from './lunch.module.css';
import LunchOrderFields from '@/components/LunchOrderFields';
const buttonClass = styles.button;
const yen = (value: number | null) => value === null ? '未定' : `¥${value.toLocaleString()}`;
const day = (value: string | null) => value ?? '日程未定';

function LunchEditor({ initial, dates, onSave, onCancel, defaults }: {
  initial: LunchPlan | null; dates: string[]; onSave: (data: LunchInput) => Promise<void>; onCancel: () => void; defaults:Record<string,LunchCounts>;
}) {
  const zero:LunchCounts={LECTURER:0,EXTERNAL_LECTURER:0,SUPPORT:0,PARTICIPANT:0,OTHER:0};
  const getCounts=(date:string|null)=>defaults[date??'']??zero;
  const initialDate=dates.length===1?dates[0]:null;
  const [data,setData]=useState<LunchInput>(()=>initial??defaultLunch(getCounts(initialDate),initialDate));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  function submission() {
    const {date,target,targets,quantities,target_details,quantity,unit_price,additional_cost,shop_name,shop_contact,menu,notes,status}=data;
    return parseLunch({date,target,...(targets?{targets}:{}),...(quantities?{quantities}:{}),target_details,quantity,unit_price,additional_cost,shop_name,shop_contact,menu,notes,status});
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setSaving(true); setError('');
    try { await onSave(submission()); }
    catch (error) { setError(error instanceof Error ? error.message : '保存できませんでした'); }
    finally { setSaving(false); }
  }
  return <form aria-label="昼食の手配編集" onSubmit={submit} className="space-y-4 rounded-2xl border border-sky-200 bg-white p-5">
    <h2 className="font-bold">{initial ? '昼食の手配を編集' : '昼食の手配を追加'}</h2>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    <LunchOrderFields data={data} dates={dates} isNew={!initial} onChange={setData} getCounts={getCounts}/>
    <div className="flex flex-wrap gap-3">
      <button disabled={saving} className="rounded-lg bg-sky-800 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{saving ? '保存中…' : '保存する'}</button>
      <button type="button" disabled={saving} onClick={onCancel} className={buttonClass}>キャンセル</button>
    </div>
  </form>;
}

function Snapshot({ value }: { value: LunchSnapshot | null }) {
  if (!value) return <p>記録なし</p>;
  return <>
    <p>日程：{day(value.date)}</p><p>対象：{lunchTargetLabel(value)}</p>
    <p>食数：{value.quantity === null ? '未定' : `${value.quantity.toLocaleString()}食`}</p>
    {value.quantities && <p>{lunchTargets(value).map(target => `${LUNCH_TARGET_LABELS[target]}：${value.quantities?.[target] ?? '未定'}食`).join(' ／ ')}</p>}
    <p>1食あたり：{yen(value.unit_price)} ／ 追加費用：{yen(value.additional_cost)}</p>
    <p>合計費用：{yen(lunchCost(value))}</p><p>状態：{LUNCH_STATUS_LABELS[value.status]}</p>
  </>;
}

export default function LunchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params), path = `/api/seminars/${id}/lunch`;
  const [data, setData] = useState<LunchData | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<LunchPlan | null | undefined>(undefined);
  useEffect(() => { if (editor !== undefined) editorRef.current?.scrollIntoView({ block: 'start' }); }, [editor]);
  const [filter, setFilter] = useState(emptyLunchListFilter);
  const [error, setError] = useState(''), [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const result: LunchData = await apiJson(path, { signal: AbortSignal.timeout(20000) }); setData(result);
  }, [path]);
  useEffect(() => {
    const controller = new AbortController();
    apiJson(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) }).then(setData).catch(error => {
      if (!controller.signal.aborted) setError(error instanceof Error && error.name === 'TimeoutError' ? '読み込みに時間がかかっています。「最新情報を取得」で再取得してください。' : error.message);
    });
    return () => controller.abort();
  }, [path]);
  async function action(work: () => Promise<void>) {
    setBusy(true); setError(''); setMessage('');
    try { await work(); } catch (error) { setError(error instanceof Error ? error.message : '処理に失敗しました'); }
    finally { setBusy(false); }
  }
  const visible = filterLunchList(data?.plans ?? [], filter);
  const summary = summarizeLunch(visible);
  const days = [...new Set(visible.map(plan => plan.date))];
  const changeFilter = (patch: Partial<typeof filter>) => setFilter(current => ({ ...current, ...patch }));
  return <div className={`${styles.page} space-y-5`}>
    <Link href={`/seminars/${id}`} className="text-sm text-sky-800 underline">← イベント詳細に戻る</Link>
    <header className={styles.header}>
      <div><h1 className="text-2xl font-bold">昼食の手配</h1>{data && <p className="mt-1 break-words text-slate-600">{data.event_name}</p>}
        <p className={`${styles.hint} mt-2`}>日付・お店・食数・手配状態を確認できます。連絡先や備考は「詳細」から開きます。</p></div>
      <div className={styles.actions}>
        <button disabled={busy || !data || editor !== undefined} onClick={() => { setMessage(''); setEditor(null); }} className={styles.primary}>＋ 昼食の手配を追加</button>
        <button disabled={busy || editor !== undefined} onClick={() => action(load)} className={buttonClass}>{busy ? '更新中…' : '最新情報を取得'}</button>
      </div>
    </header>
    <p className={styles.hint}>店舗への注文・変更・キャンセルは、別途連絡してください。この画面の保存だけでは店舗へ連絡されません。</p>
    {error && <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700"><p>{error}</p>{data && <p className="mt-1">表示は前回取得した内容です。最新情報を取得して確認してください。</p>}</div>}
    {message && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-800">{message}</p>}
    {!data && !error && <p>読み込み中…</p>}
    {data && <>
      {data.plans.some(plan => plan.status !== 'CANCELLED' && plan.date && !data.dates.includes(plan.date)) && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">旧日程の手配が残っています。店舗への連絡状況を確認し、日程変更や中止を登録してください。</p>}
      {editor !== undefined && <div ref={editorRef} className="scroll-mt-4"><LunchEditor key={editor?.id ?? 'new'} initial={editor} dates={data.dates} defaults={data.defaults??{}} onCancel={() => setEditor(undefined)} onSave={async input => {
        setBusy(true);
        try {
          const result = await apiJson(editor ? `${path}/${editor.id}` : path, { method: editor ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...input, schedule: data.dates, ...(editor ? { version: editor.version } : {}) }) });
          setData(current => current ? { ...current, plans: [...current.plans.filter(plan => plan.id !== result.plan.id), result.plan] } : current);
          setEditor(undefined); setError(''); setMessage('保存しました。絞り込み条件によっては一覧に表示されません。');
          try { await load(); } catch { setError('保存済みですが最新情報を取得できませんでした。再取得してください'); }
        } finally { setBusy(false); }
      }} /></div>}
      <section aria-label="昼食の絞り込み" className={styles.filters}>
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-bold">手配を絞り込む</h2><button className={buttonClass} onClick={() => setFilter(emptyLunchListFilter())}>絞り込みを解除</button></div>
        <div className={styles.filterFields}>
          <label>日付<select aria-label="日付で絞り込み" value={filter.date} onChange={e => changeFilter({ date: e.target.value })}>
            <option value="ALL">すべて</option>{lunchListDates(data.plans, data.dates).map(date => <option key={date} value={date}>{date}{!data.dates.includes(date) ? '（旧日程）' : ''}</option>)}<option value="UNSET">日程未定</option>
          </select></label>
          <label>対象<select aria-label="対象で絞り込み" value={filter.target} onChange={e => changeFilter({ target: e.target.value as LunchTarget | 'ALL' })}>
            <option value="ALL">すべて</option>{Object.entries(LUNCH_TARGET_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>手配状態<select aria-label="手配状態で絞り込み" value={filter.status} onChange={e => changeFilter({ status: e.target.value as LunchStatus | 'ALL' })}>
            <option value="ALL">すべて</option>{Object.entries(LUNCH_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>お店・メニュー<input aria-label="お店・メニューで検索" type="search" value={filter.search} onChange={e => changeFilter({ search: e.target.value })} placeholder="店舗名やメニュー" /></label>
        </div>
        <p className={`${styles.hint} mt-3`}>条件はすべてに当てはまる手配を表示します。対象を絞った場合も、その対象を含む注文全体の食数・費用です。中止は集計から除きます。</p>
      </section>
      <section aria-label="表示中の昼食の合計">
        <h2 className="mb-3 font-bold">表示中：{visible.length}件 ／ 手配全体：{data.plans.length}件</h2>
        <dl className={styles.overview}>
          <div className={styles.stat}><dt>中止を除く食数</dt><dd>{BigInt(summary.quantity).toLocaleString()}食</dd><p className={styles.hint}>食数未定：{summary.quantity_unknown}件</p></div>
          <div className={styles.stat}><dt>計算済みの費用</dt><dd>¥{BigInt(summary.cost).toLocaleString()}</dd><p className={styles.hint}>費用未定：{summary.cost_unknown}件</p></div>
          <div className={styles.stat}><dt>手配予定・未定</dt><dd>{visible.filter(plan => plan.status === 'PLANNED' || plan.status === 'UNDECIDED').length}件</dd><p className={styles.hint}>注文済み：{visible.filter(plan => plan.status === 'ORDERED').length}件 ／ 中止：{visible.filter(plan => plan.status === 'CANCELLED').length}件</p></div>
        </dl>
      </section>
      <section aria-label="昼食の集計" className={styles.days}>{days.map(date => {
        const summary = summarizeLunch(visible.filter(plan => plan.date === date));
        return <div key={date ?? ''} className={styles.day}>
          <h2 className="font-bold">{day(date)}{date && !data.dates.includes(date) ? '（旧日程）' : ''}</h2>
          <p className="mt-2">登録分の食数：{BigInt(summary.quantity).toLocaleString()}食{summary.quantity_unknown > 0 && `（未定${summary.quantity_unknown}件）`}</p>
          <p className="mt-1">計算済みの費用：¥{BigInt(summary.cost).toLocaleString()}{summary.cost_unknown > 0 && `（費用未定${summary.cost_unknown}件）`}</p>
          <p className={`${styles.hint} mt-2`}>中止を除く、表示している手配全体の集計です。</p>
        </div>;
      })}</section>
      <section aria-label="昼食の手配一覧" className={styles.list}>{visible.map(plan => <article key={plan.id} aria-label={`昼食の手配 ${plan.id}`} data-status={plan.status} className={styles.order}>
        <div className={styles.row}>
          <div className={styles.identity}><p className={styles.date}>{day(plan.date)}{plan.date && !data.dates.includes(plan.date) ? '（旧日程）' : ''}</p>
            <p className={styles.shop}>{plan.shop_name || 'お店未定'}</p><h2>{lunchTargetLabel(plan)}の昼食</h2></div>
          <dl className={styles.amounts}><div><dt>食数</dt><dd>{plan.quantity === null ? '未定' : `${plan.quantity.toLocaleString()}食`}</dd></div><div><dt>合計費用</dt><dd>{yen(lunchCost(plan))}</dd></div></dl>
          <div className="flex flex-wrap items-center gap-3"><span className={styles.badge} data-status={plan.status}>{LUNCH_STATUS_LABELS[plan.status]}</span><button disabled={busy || editor !== undefined} onClick={() => setEditor(plan)} className={buttonClass}>編集</button></div>
        </div>
        <details className={styles.detail}><summary>詳細</summary>
          <p className="mt-2 text-sm">{lunchTargets(plan).map(target => `${LUNCH_TARGET_LABELS[target]}：${lunchQuantities(plan)[target] ?? '未定'}個`).join(' ／ ')}</p>
          <dl>{[['その他の内訳', plan.target_details || '未設定'], ['人数・食数', plan.quantity === null ? '未定' : `${plan.quantity.toLocaleString()}人・食`],
            ['1食あたり', yen(plan.unit_price)], ['追加費用', yen(plan.additional_cost)], ['合計費用', yen(lunchCost(plan))],
            ['お店・注文先', plan.shop_name || '未定'], ['連絡先・住所', plan.shop_contact || '未設定'], ['メニュー', plan.menu || '未定'], ['備考', plan.notes || 'なし'],
            ['最終更新', `${new Date(plan.updated_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}（日本時間）`]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          <button disabled={busy || editor !== undefined} onClick={() => {
            if (!confirm('この昼食の手配記録を削除しますか？店舗へのキャンセル連絡は別途必要です。')) return;
            action(async () => {
              await apiJson(`${path}/${plan.id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: plan.version }) });
              setData(current => current ? { ...current, plans: current.plans.filter(item => item.id !== plan.id) } : current);
              setMessage('削除しました'); await load();
            });
          }} className={styles.delete}>削除</button>
        </details>
      </article>)}</section>
      {visible.length === 0 && <p className="py-6 text-center text-slate-500">{data.plans.length ? '条件に一致する手配はありません。絞り込みを解除して確認できます。' : '昼食の手配はまだ登録されていません'}</p>}
      <details className={styles.history}>
        <summary>変更履歴（直近100件）</summary>
        <p className={`${styles.hint} my-3`}>絞り込みに関係なく、イベント全体の新しい記録から表示します。店舗・連絡先・メニュー・備考は過去の履歴に保存されていないため、変更前後を表示しません。</p>
        <ol className="space-y-3">{data.history.map(item => <li key={item.id}>
          <p>{new Date(item.occurred_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}（日本時間）・{item.action === 'created' ? '登録' : item.action === 'updated' ? '更新' : '削除'}</p>
          <p>対象 #{item.plan_id}・操作アカウント #{item.actor_id}</p>
          <div className={styles.snapshots}><div><h3>変更前</h3><Snapshot value={item.before} /></div><div><h3>{item.action === 'deleted' ? '削除後' : '変更後'}</h3>{item.action === 'deleted' ? <p>手配記録を削除</p> : <Snapshot value={item.after} />}</div></div>
        </li>)}</ol>{data.history.length === 0 && <p className="mt-3">履歴はありません</p>}
      </details>
    </>}
  </div>;
}
