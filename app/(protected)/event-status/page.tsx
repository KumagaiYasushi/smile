'use client';
import {useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {apiJson} from '@/lib/client-api';
import {EVENT_TYPE_LABELS} from '@/types/seminar';
import type {EventType} from '@/types/seminar';
import {filterEventStatuses,emptyEventStatusFilters,SEAT_STATUS_LABELS} from '@/types/event-status';
import type {EventStatus,EventStatusData} from '@/types/event-status';
import styles from './status.module.css';
const count=(n:number)=>`${n.toLocaleString('ja-JP')}名`;
function Dates({event}:{event:EventStatus}){const dates=[...event.dates].sort();return <span>{dates.length?dates[0].replaceAll('-','/'):'日程未定'}{dates.length>1&&<><br/><span className="text-xs">ほか {dates.length-1}日程</span></>}</span>;}
function Remaining({event}:{event:EventStatus}){return <><strong>{event.capacity===null?'未設定':event.seats.remaining===null?'要確認':count(event.seats.remaining)}</strong><p className="mt-1"><span className={styles.badge} data-state={event.seats.status}>{SEAT_STATUS_LABELS[event.seats.status]}</span></p>{event.seats.excess>0&&<p className="mt-1 text-xs text-amber-900">定員を{count(event.seats.excess)}超過</p>}</>;}
function RowLinks({event}:{event:EventStatus}){return <div className={styles.links}><Link href={`/seminars/${event.id}/participants`} className={`${styles.button} ${styles.primary}`}>参加者名簿</Link><Link href={`/seminars/${event.id}`} className="py-2 text-sm font-bold text-sky-800 underline">概要</Link></div>;}
export default function EventStatusPage(){
  const [data,setData]=useState<EventStatusData|null>(null),[filters,setFilters]=useState(emptyEventStatusFilters),[revision,setRevision]=useState(0),[busy,setBusy]=useState(true),[error,setError]=useState('');
  const request=useRef<AbortController|null>(null);
  useEffect(()=>{const c=new AbortController();request.current=c;let timedOut=false;
    const timeout=setTimeout(()=>{timedOut=true;c.abort();setBusy(false);setError('読み込みに時間がかかっています。「最新の状況に更新」を押してお試しください。');},20000);
    apiJson('/api/event-status',{signal:c.signal}).then(result=>{if(!c.signal.aborted){setData(result);setError('');setBusy(false);}}).catch(e=>{if(!c.signal.aborted&&!timedOut){setError(e.message);setBusy(false);}}).finally(()=>clearTimeout(timeout));return()=>{clearTimeout(timeout);c.abort();};
  },[revision]);
  function refresh(){request.current?.abort();setBusy(true);setError('');setRevision(n=>n+1);}
  const visible=data?filterEventStatuses(data.events,filters,data.today):[],sum=(key:'registrations'|'unpaid')=>visible.reduce((n,e)=>n+e[key],0),waiting=visible.reduce((n,e)=>n+e.seats.counts.waitlisted,0);
  const hasFilters=!!filters.search||filters.event_type!=='ALL'||filters.period!=='ALL';
  return <div className={`${styles.page} space-y-5`}>
    <header className={styles.header}><div><h1>イベント状況の一覧</h1><p>申込・残席・入金・キャンセル待ちを、まとめて確認できます。</p></div><button type="button" disabled={busy} onClick={refresh} className={styles.button}>{busy?'読み込み中…':'最新の状況に更新'}</button></header>
    {error&&<p role="alert" className="rounded-xl bg-red-50 p-4 text-red-800">{error}{data&&' 前回取得した状況を表示しています。'}</p>}
    {data&&<p className={styles.note}>取得日時：{new Date(data.checked_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',hour12:false})}（日本時間）{busy&&' ／ 更新中：前回取得した状況を表示しています。'}</p>}
    <section aria-label="イベント状況の絞り込み" className={styles.filters}><label>イベント名で検索<input aria-label="イベント名で検索" type="search" value={filters.search} onChange={e=>setFilters({...filters,search:e.target.value})} placeholder="イベント名を入力"/></label><label>イベント種別<select aria-label="イベント種別" value={filters.event_type} onChange={e=>setFilters({...filters,event_type:e.target.value as EventType|'ALL'})}><option value="ALL">すべて</option>{Object.entries(EVENT_TYPE_LABELS).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label><label>開催時期<select aria-label="開催時期" value={filters.period} onChange={e=>setFilters({...filters,period:e.target.value as typeof filters.period})}><option value="ALL">すべて</option><option value="UPCOMING">これから・開催中</option><option value="PAST">終了したイベント</option><option value="UNDATED">日程未定</option></select></label>{hasFilters&&<button type="button" onClick={()=>setFilters(emptyEventStatusFilters())} className={`${styles.button} justify-self-start`}>絞り込みを解除</button>}</section>
    <section aria-label="表示中のイベントの合計"><h2 className="mb-3 font-bold">表示中のイベントの合計</h2><dl className={styles.totals}>{[['イベント',data?`${visible.length}件`:'—',''],['申込人数（名簿登録数）',data?count(sum('registrations')):'—',''],['未入金',data?count(sum('unpaid')):'—','amber'],['キャンセル待ち',data?count(waiting):'—','blue']].map(([label,value,tone])=><div key={label} className={styles.stat} data-tone={tone}><dt className="text-sm">{label}</dt><dd>{value}</dd></div>)}</dl></section>
    <p className={styles.note}>残席は定員から「受付確定＋受付確認待ち」を差し引きます。受付状態が未設定なら要確認とし、キャンセル・キャンセル待ちは差し引きません。申込人数と未入金人数は、キャンセル・待機中も含む名簿全体の人数です。複数日でも1申込として数えます。</p>
    {data&&<p aria-live="polite" className="font-bold">{visible.length}件を表示／全{data.events.length}件</p>}
    {!data&&busy&&<p role="status">イベント状況を読み込み中…</p>}
    {data&&!visible.length&&<div className="rounded-2xl border border-sky-200 bg-sky-50 p-6"><p>{data.events.length?'条件に一致するイベントはありません。':'イベントはまだ登録されていません。'}</p><Link href={data.events.length?'/':'/seminars/new'} className={`${styles.button} mt-3`}>{data.events.length?'イベント一覧を開く':'新規イベントを作成'}</Link></div>}
    {!!visible.length&&<><div className={styles.tableWrap}><table aria-label="イベント状況一覧"><thead><tr>{['イベント','開催日','申込人数','残席（参考）','未入金','キャンセル待ち','操作'].map(label=><th scope="col" key={label}>{label}</th>)}</tr></thead><tbody>{visible.map(event=><tr key={event.id}><td><h2>{event.name||'名称未設定'}</h2><p>{EVENT_TYPE_LABELS[event.event_type]}</p></td><td><Dates event={event}/></td><td><strong>{count(event.registrations)}</strong><p>定員 {event.capacity===null?'未設定':count(event.capacity)}</p></td><td><Remaining event={event}/></td><td className={event.unpaid?styles.money:''}>{count(event.unpaid)}</td><td className={event.seats.counts.waitlisted?styles.waiting:''}>{count(event.seats.counts.waitlisted)}</td><td><RowLinks event={event}/></td></tr>)}</tbody></table></div>
    <section aria-label="イベント状況カード一覧" className={styles.cards}>{visible.map(event=><article key={event.id} className={styles.card}><p className="mb-2 text-sm text-sky-800">{EVENT_TYPE_LABELS[event.event_type]}</p><h2>{event.name||'名称未設定'}</h2><p className="mt-2"><Dates event={event}/></p><dl className={styles.metrics}><div><dt>申込人数</dt><dd>{count(event.registrations)}</dd></div><div><dt>残席（参考）</dt><dd><Remaining event={event}/></dd></div><div><dt>未入金</dt><dd className={event.unpaid?styles.money:''}>{count(event.unpaid)}</dd></div><div><dt>キャンセル待ち</dt><dd className={event.seats.counts.waitlisted?styles.waiting:''}>{count(event.seats.counts.waitlisted)}</dd></div></dl><p className={styles.note}>定員：{event.capacity===null?'未設定':count(event.capacity)}</p><RowLinks event={event}/></article>)}</section></>}
  </div>;
}
