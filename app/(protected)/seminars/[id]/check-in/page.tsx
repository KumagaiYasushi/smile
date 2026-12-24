'use client';
import {use,useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import ParticipantKanaFilter from '@/components/ParticipantKanaFilter';
import ParticipantKanaEditor from '@/components/ParticipantKanaEditor';
import ParticipantListExport from '@/components/ParticipantListExport';
import {filterParticipantKana,KANA_LABELS} from '@/types/participant-kana';
import type {KanaGroup} from '@/types/participant-kana';

import {apiJson} from '@/lib/client-api';
import ParticipantReceptionBadge from '@/components/ParticipantReceptionBadge';
import {ROLE_LABELS} from '@/types/participant';
import {receptionLabel} from '@/types/participant-reception';
import {participantPaymentLabel} from '@/lib/participant-sort';
import {filterParticipants,DEFAULT_PARTICIPANT_FILTERS,RECEPTION_FILTER_OPTIONS,PAYMENT_FILTER_OPTIONS,ATTENDANCE_FILTER_OPTIONS} from '@/lib/participant-filter';
import type {ParticipantFilters} from '@/lib/participant-filter';
import {checkInBlocked,checkInNeedsReceptionConfirmation,searchCheckIn} from '@/types/check-in';
import type {CheckInData,CheckInPerson} from '@/types/check-in';
import styles from './check-in.module.css';
export default function CheckInPage({params}:{params:Promise<{id:string}>}){
  const {id}=use(params),[data,setData]=useState<CheckInData|null>(null),[search,setSearch]=useState(''),[filters,setFilters]=useState<ParticipantFilters>(DEFAULT_PARTICIPANT_FILTERS),[page,setPage]=useState(1),[pageSize,setPageSize]=useState(50);
  const [revision,setRevision]=useState(0),[loading,setLoading]=useState(true),[saving,setSaving]=useState<number|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [kana,setKana]=useState<KanaGroup>('all'),[kanaTarget,setKanaTarget]=useState<CheckInPerson|null>(null);
  const saveGuard=useRef(false),searchInput=useRef<HTMLInputElement>(null);
  useEffect(()=>{const c=new AbortController();const timeout=setTimeout(()=>{c.abort();setLoading(false);setError('読み込みに時間がかかっています。「最新の状況に更新」を押してください。');},20000);
    apiJson(`/api/seminars/${id}/check-in`,{signal:c.signal}).then(result=>{if(!c.signal.aborted){setData(result);setError('');setLoading(false);}}).catch(e=>{if(!c.signal.aborted){setError(e.message);setLoading(false);}}).finally(()=>clearTimeout(timeout));return()=>{clearTimeout(timeout);c.abort();};
  },[id,revision]);
  const busy=loading||saving!==null;
  function refresh(){if(saveGuard.current)return;setLoading(true);setError('');setNotice('');setRevision(n=>n+1);}
  async function attend(person:CheckInPerson){
    if(busy||error||saveGuard.current)return;const target=!person.attended;
    if(!target&&!confirm(`「${person.name}」の出席を取り消しますか？`))return;
    if(target&&checkInNeedsReceptionConfirmation(person)&&!confirm(`「${person.name}」は${receptionLabel(person.reception_status)}です。受付状態を確認しましたか？出席だけを登録し、受付確定・入金・席数は変更しません。`))return;
    saveGuard.current=true;setSaving(person.id);setError('');setNotice('');
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),20000);
    try{const result=await apiJson(`/api/seminars/${id}/participants/${person.id}/attendance`,{method:'PATCH',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({attended:target,expected_version:person.version,reception_confirmed:true})});
      setData(current=>current?{...current,participants:current.participants.map(p=>p.id===person.id?result.participant:p)}:current);
      setNotice(result.changed?`${person.name}：${target?'出席を登録しました。':'出席を取り消しました。'}`:`${person.name}：すでに${target?'出席':'未確認'}として登録されています。`);
    }catch(e){setError((e instanceof Error&&e.name==='AbortError'?'保存結果を確認できませんでした。':e instanceof Error?e.message:'保存できませんでした。')+' 保存結果を確認するため「最新の状況に更新」を押してください。自動で再保存はしません。');}
    finally{clearTimeout(timeout);saveGuard.current=false;setSaving(null);}
  }
  const people=data?.participants??[],visible=searchCheckIn(filterParticipantKana(filterParticipants(people,filters),kana),search),pageCount=Math.max(1,Math.ceil(visible.length/pageSize)),currentPage=Math.min(page,pageCount),shown=visible.slice((currentPage-1)*pageSize,currentPage*pageSize),arrived=people.filter(p=>p.attended).length;
  const setFilter=(key:keyof ParticipantFilters,value:string)=>{setFilters(current=>({...current,[key]:value}));setPage(1);};
  function action(person:CheckInPerson){return <div className={styles.actions}><button type="button" disabled={busy||!!error||!person.attended&&checkInBlocked(person)} onClick={()=>attend(person)} className={`${styles.button} ${person.attended?'':styles.register}`}>{saving===person.id?'保存中…':person.attended?'出席を取り消す':'出席登録'}</button>{!person.attended&&checkInBlocked(person)&&<p className={styles.hint}>名簿で受付状態を確認</p>}</div>;}
  const identity=(person:CheckInPerson)=><><h2 className={styles.name}>{person.name}</h2><p className="mt-1 text-sm text-slate-600">{ROLE_LABELS[person.role]}</p><details className={styles.contact}><summary>読み方・連絡先</summary><p>読み方：{person.name_kana||'未登録'}</p><button type="button" disabled={busy} onClick={()=>setKanaTarget(person)} className="my-2 min-h-11 rounded-lg border border-sky-300 bg-white px-3 py-2 font-bold text-sky-800">読み方を登録・編集</button><p>{person.email||'メール未設定'}</p><p>{person.phone||'電話未設定'}</p></details></>;
  const payment=(person:CheckInPerson)=><span className={`${styles.badge} ${person.payment_status==='unpaid'?styles.unpaid:person.payment_confirmed_at?styles.paid:''}`}>{participantPaymentLabel(person)}</span>;
  const paging=<nav aria-label="受付一覧のページ切り替え" className={styles.pager}><p>{visible.length?`${(currentPage-1)*pageSize+1}〜${Math.min(currentPage*pageSize,visible.length)}名`:'0名'}／該当{visible.length}名</p><div className="flex flex-wrap items-center gap-3"><button type="button" disabled={currentPage===1||busy} onClick={()=>setPage(currentPage-1)} className={styles.button}>前のページ</button><span>{currentPage} / {pageCount}</span><button type="button" disabled={currentPage===pageCount||busy} onClick={()=>setPage(currentPage+1)} className={styles.button}>次のページ</button></div></nav>;
  return <div className="space-y-5 text-slate-900"><header className={styles.header}><div><h1>当日の受付モード</h1><p className="mt-2 break-words font-bold">{data?.event.name}</p><p className="mt-2 text-sm">参加者を探して、出席を登録します。</p></div><Link href={`/seminars/${id}/participants`} className={styles.button}>参加者名簿に戻る</Link></header>
    <div className="flex flex-wrap items-center gap-3"><button type="button" disabled={busy} onClick={refresh} className={styles.button}>{loading?'読み込み中…':'最新の状況に更新'}</button>{data&&<p className={styles.hint}>取得日時：{new Date(data.checked_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',hour12:false})}（日本時間）{loading&&'／前回取得した内容を表示中'}</p>}</div>
    {error&&<p role="alert" className="rounded-xl bg-red-50 p-4 text-red-800">{error}</p>}{notice&&<p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 font-bold text-emerald-900">{notice}</p>}
    <section aria-label="名簿全体の出席状況"><h2 className="mb-3 font-bold">名簿全体の出席状況</h2><dl className={styles.stats}>{[['参加者総数',people.length],['出席',arrived],['未確認',people.length-arrived]].map(([label,n])=><div key={label}><dt>{label}</dt><dd>{data?`${n}名`:'—'}</dd></div>)}</dl></section>
    <section aria-label="受付一覧の検索と絞り込み" className={styles.toolbar}><label className={styles.search}>氏名・メール・電話番号で検索<input ref={searchInput} aria-label="氏名・メール・電話番号で検索" type="search" value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}} placeholder="氏名や連絡先を入力"/></label><details className="sm:col-span-3"><summary className="cursor-pointer py-2 text-sm font-bold text-sky-800">受付状態・入金・出席で絞り込む</summary><div className="mt-3 grid gap-4 sm:grid-cols-3"><label>受付状態<select aria-label="受付状態で絞り込み" value={filters.reception} onChange={e=>setFilter('reception',e.target.value)}>{Object.entries(RECEPTION_FILTER_OPTIONS).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label><label>入金状態<select aria-label="入金状態で絞り込み" value={filters.payment} onChange={e=>setFilter('payment',e.target.value)}>{Object.entries(PAYMENT_FILTER_OPTIONS).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label><label>出席状況<select aria-label="出席状況で絞り込み" value={filters.attendance} onChange={e=>setFilter('attendance',e.target.value)}>{Object.entries(ATTENDANCE_FILTER_OPTIONS).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label></div></details><div className="flex flex-wrap gap-3 sm:col-span-3">{!!search&&<button type="button" onClick={()=>{setSearch('');setPage(1);searchInput.current?.focus();}} className={styles.button}>検索をクリアして次の方へ</button>}{Object.values(filters).some(value=>value!=='all')&&<button type="button" onClick={()=>{setFilters(DEFAULT_PARTICIPANT_FILTERS);setPage(1);}} className={styles.button}>絞り込みを解除</button>}</div></section>
    <ParticipantKanaFilter value={kana} onChange={value=>{setKana(value);setPage(1);}}/>
    <ParticipantListExport eventId={id} source="check-in" all={visible} current={shown} caption={`読み：${KANA_LABELS[kana]}／検索：${search||'なし'}／受付：${RECEPTION_FILTER_OPTIONS[filters.reception]}／入金：${PAYMENT_FILTER_OPTIONS[filters.payment]}／出席：${ATTENDANCE_FILTER_OPTIONS[filters.attendance]}／登録順`}/>
    {kanaTarget&&<ParticipantKanaEditor eventId={id} person={kanaTarget} onClose={()=>setKanaTarget(null)} onSaved={()=>{refresh();setNotice('読み方を保存しました。');}}/>}
    <details className="rounded-xl border border-sky-100 bg-sky-50 p-3"><summary className="cursor-pointer py-1 text-sm font-bold text-sky-800">受付の操作について</summary><p className={`${styles.hint} mt-2`}>出席だけを登録します。受付確定・入金・領収書・残席・キャンセル待ちの順番は変わりません。キャンセル・キャンセル待ちの方は名簿で受付状態を確認してください。複数日のコースも、これまでの名簿と同じ1件の出席記録です。</p></details>
    {data&&<div className={styles.pager}><p aria-live="polite">{visible.length}名を表示／名簿全体{people.length}名</p><label>1ページの人数<select aria-label="1ページの人数" value={pageSize} onChange={e=>{setPageSize(Number(e.target.value));setPage(1);}}>{[25,50,100].map(n=><option key={n} value={n}>{n}名</option>)}</select></label></div>}
    {!data&&loading&&<p>受付一覧を読み込み中…</p>}{data&&visible.length===0&&<p className="rounded-xl bg-slate-50 p-5">{people.length?'条件に一致する参加者はいません。':'参加者はまだ登録されていません。'}</p>}
    {!!visible.length&&<>{pageCount>1&&paging}<div className={styles.tableWrap}><table aria-label="当日の受付一覧"><thead><tr>{['氏名・職種','受付状態','入金','出席の操作'].map(label=><th scope="col" key={label}>{label}</th>)}</tr></thead><tbody>{shown.map(person=><tr key={person.id} data-reception={person.reception_status??'unset'}><td>{identity(person)}</td><td><ParticipantReceptionBadge status={person.reception_status}/></td><td>{payment(person)}</td><td><p className="mb-2"><span className={`${styles.badge} ${person.attended?styles.arrived:''}`}>{person.attended?'出席':'未確認'}</span></p>{action(person)}</td></tr>)}</tbody></table></div><section aria-label="当日の受付カード一覧" className={styles.cards}>{shown.map(person=><article key={person.id} data-reception={person.reception_status??'unset'} className={styles.card}>{identity(person)}<div className={styles.statuses}><ParticipantReceptionBadge status={person.reception_status}/>{payment(person)}<span className={`${styles.badge} ${person.attended?styles.arrived:''}`}>{person.attended?'出席':'未確認'}</span></div>{action(person)}</article>)}</section>{pageCount>1&&paging}</>}
  </div>;
}
