'use client';
import {use,useEffect,useState} from 'react';
import Link from 'next/link';
import {apiJson} from '@/lib/client-api';
import type {TaskMember} from '@/types/task';
import type {ScheduleHistory,SchedulePreview} from '@/types/reschedule';
import {OCCURRENCE_LABELS} from '@/types/event-schedule';
import type {OccurrenceType} from '@/types/event-schedule';
const fieldClass='mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 text-sm';
async function loadPage(id:string,signal?:AbortSignal){return Promise.all([apiJson(`/api/seminars/${id}`,{signal}),apiJson('/api/members',{signal}),apiJson(`/api/seminars/${id}/schedule-history`,{signal})]);}
export default function ReschedulePage({params}:{params:Promise<{id:string}>}){
  const {id}=use(params);
  const [name,setName]=useState(''),[occurrence,setOccurrence]=useState<OccurrenceType|null>(null),[dates,setDates]=useState<string[]>([]),[originalDates,setOriginalDates]=useState<string[]>([]);
  const [members,setMembers]=useState<TaskMember[]>([]),[history,setHistory]=useState<ScheduleHistory[]>([]),[preview,setPreview]=useState<SchedulePreview|null>(null);
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  useEffect(()=>{const controller=new AbortController();loadPage(id,controller.signal).then(([event,directory,audit])=>{if(controller.signal.aborted)return;setName(event.name);setOccurrence(event.occurrence_type);setDates(event.dates.length?event.dates:['']);setOriginalDates(event.dates);setMembers(directory.members);setHistory(audit.history);setLoading(false);}).catch(error=>{if(!controller.signal.aborted){setError(error.message);setLoading(false);}});return()=>controller.abort();},[id]);
  function changeDates(next:string[]){setDates(next);setPreview(null);setNotice('');}
  async function reload(force=false){if(!force&&!confirm('編集中の入力を破棄して、最新の内容を取得しますか？'))return;const [event,directory,audit]=await loadPage(id);setName(event.name);setOccurrence(event.occurrence_type);setDates(event.dates.length?event.dates:['']);setOriginalDates(event.dates);setMembers(directory.members);setHistory(audit.history);setPreview(null);}
  async function refresh(){setBusy(true);setError('');try{await reload();}catch(error){setError(error instanceof Error?error.message:'取得できませんでした');}finally{setBusy(false);}}
  async function showPreview(event:React.FormEvent){event.preventDefault();setBusy(true);setError('');setNotice('');setPreview(null);try{setPreview((await apiJson(`/api/seminars/${id}/schedule-preview`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dates:dates.filter(Boolean),base_date:null})})).preview);}catch(error){setError(error instanceof Error?error.message:'取得できませんでした');}finally{setBusy(false);}}
  async function apply(event:React.FormEvent){event.preventDefault();if(!preview)return;if(!confirm(`開催日を「${preview.new_dates.join('、')||'日程未定'}」へ変更します。確定しますか？`))return;setBusy(true);setError('');try{const result=await apiJson(`/api/seminars/${id}/reschedule`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dates:preview.new_dates,base_date:preview.base_date,preview_token:preview.preview_token,decisions:[]})});setNotice(result.replayed?'前回の変更は完了しています。重複して更新していません。':'開催日を変更しました');setPreview(null);try{await reload(true);}catch{setError('保存しましたが最新の内容を取得できませんでした。再取得してください。');}}catch(error){setError(error instanceof Error?error.message:'変更できませんでした');}finally{setBusy(false);}}
  if(loading)return <p className="py-12 text-center text-slate-500">読み込み中…</p>;
  return <div className="space-y-6">
    <Link href={`/seminars/${id}`} className="text-sm text-sky-700">← イベント詳細へ</Link>
    <div className="rounded-2xl border border-teal-200 bg-teal-50 p-5"><h1 className="text-2xl font-bold text-slate-900">開催日変更</h1><p className="mt-1 text-sm text-teal-900">{name}</p></div>
    <p className="text-sm text-slate-600">変更後の日程を入力し、変更前後を確認してから確定します。出欠予定・昼食などの日程に関わる情報は、変更後に各業務画面で確認してください。</p>
    {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">{error}</p>}{notice&&<p role="status" className="rounded-lg bg-green-50 p-3 text-green-800">{notice}</p>}
    <button disabled={busy} onClick={refresh} className="ui-button ui-button-secondary text-sm">最新の内容を取得</button>
    <p className="text-sm">現在の開催日：{originalDates.join('、')||'日程未定'}{occurrence&&`（${OCCURRENCE_LABELS[occurrence]}）`}</p>
    <form onSubmit={showPreview} className="space-y-4 rounded-2xl border border-sky-200 bg-white p-5">
      <fieldset disabled={busy} className="space-y-3"><legend className="mb-3 font-bold">変更後の開催日</legend>
        {dates.map((date,index)=><div key={index} className="flex items-end gap-2"><label className="min-w-0 flex-1 text-sm">開催日 {index+1}<input type="date" value={date} onChange={e=>changeDates(dates.map((value,i)=>i===index?e.target.value:value))} className={fieldClass}/></label><button type="button" onClick={()=>changeDates(dates.filter((_,i)=>i!==index))} className="rounded-lg border px-3 py-2 text-sm">削除</button></div>)}
        {occurrence==='MULTIPLE'&&<button type="button" disabled={dates.length>=100} onClick={()=>changeDates([...dates,''])} className="text-sm text-sky-700 underline">＋ 日程を追加</button>}
      </fieldset>
      <button disabled={busy||!name||!occurrence} className="ui-button bg-sky-700 text-sm font-bold text-white disabled:opacity-50">変更内容をプレビュー</button>
    </form>
    {preview&&<form onSubmit={apply} className="space-y-4 rounded-2xl border border-sky-200 bg-sky-50 p-5"><h2 className="text-xl font-bold">開催日の変更前後を確認</h2><p className="text-sm">開催日：{preview.old_dates.join('、')||'日程未定'} → {preview.new_dates.join('、')||'日程未定'}</p><button disabled={busy} className="ui-button bg-sky-700 text-sm font-bold text-white disabled:opacity-50">確認して開催日を変更</button></form>}
    <section className="space-y-3 border-t pt-6"><h2 className="text-lg font-bold">日程変更の履歴</h2>{!history.length&&<p className="text-sm text-slate-500">変更履歴はありません</p>}<ol className="space-y-3">{history.map(entry=><li key={entry.id} className="space-y-1 rounded-xl border bg-white p-4 text-sm"><p>{new Date(entry.occurred_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})}（日本時間）</p><p>{entry.old_dates.join('、')||'日程未定'} → {entry.new_dates.join('、')||'日程未定'}</p><p className="break-all text-slate-500">操作：{members.find(member=>member.id===entry.actor_id)?.email??`アカウント #${entry.actor_id}`}</p></li>)}</ol></section>
  </div>;
}
