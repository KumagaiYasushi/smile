'use client';

import { useEffect, useState } from 'react';
import { apiJson } from '@/lib/client-api';
import type { ParticipantReception } from '@/types/participant-reception';

type WaitlistView={enabled:boolean;revision:number;entries:{id:number;participant_id:number;name:string;joined_at:string;reception_revision:number}[]};
type Props={eventId:string;revision:string;onEnabled:(enabled:boolean)=>void;onReceptionSaved:(participantId:number,state:ParticipantReception)=>void};
export default function ParticipantWaitlistPanel({eventId,revision,onEnabled,onReceptionSaved}:Props) {
  const [data,setData]=useState<WaitlistView|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    apiJson(`/api/seminars/${eventId}/waitlist`,{signal:controller.signal}).then(value=>{
      if(!controller.signal.aborted){setData(value);onEnabled(value.enabled);setError('');}
    }).catch(error=>{if(!controller.signal.aborted)setError(error.message);});
    return()=>controller.abort();
  },[eventId,revision,refresh,onEnabled]);
  async function toggle() {
    if(!data)return;
    setBusy(true);setError('');
    try {
      const saved=await apiJson(`/api/seminars/${eventId}/waitlist`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:!data.enabled,expected_revision:data.revision})});
      setData(saved);onEnabled(saved.enabled);
    }catch(error){setError(error instanceof Error?error.message:'設定を保存できませんでした');}
    finally{setBusy(false);}
  }
  async function promote() {
    const head=data?.entries[0];if(!head)return;
    if(!window.confirm(`「${head.name}」を受付確定へ繰り上げますか？`))return;
    setBusy(true);setError('');
    try {
      const saved=await apiJson(`/api/seminars/${eventId}/participants/${head.participant_id}/reception`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:'confirmed',expected_revision:head.reception_revision})});
      onReceptionSaved(head.participant_id,saved);
      setRefresh(value=>value+1);
    }catch(error){setError(error instanceof Error?error.message:'繰り上げを保存できませんでした');}
    finally{setBusy(false);}
  }
  return <section aria-label="キャンセル待ち管理" className="min-w-0 space-y-3 rounded-xl border border-sky-200 bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-bold text-slate-800">キャンセル待ち管理</h2>
      {data&&<button type="button" disabled={busy||(data.enabled&&data.entries.length>0)} onClick={toggle} className="rounded-lg border border-sky-700 px-3 py-2 text-sm font-bold text-sky-800 disabled:opacity-50">{data.enabled?'キャンセル待ちを無効にする':'キャンセル待ちを有効にする'}</button>}
    </div>
    {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {!data?<p className="text-sm text-slate-600">設定を読み込み中です。</p>:<>
      <p className="text-sm font-bold text-slate-700">このイベントのキャンセル待ち：{data.enabled?'有効':'無効'}／待機者{data.entries.length.toLocaleString('ja-JP')}名</p>
      <p className="text-xs text-slate-600">キャンセル待ちに登録した順で表示します。いったん離れて再登録すると最後尾になります。待機者は残席から差し引きません。繰り上げは担当者が確認して手動で保存します。</p>
      {data.entries.length>0?<>
        <ol className="space-y-2" aria-label="キャンセル待ちの順番">{data.entries.map((entry,index)=><li key={entry.id} className={`min-w-0 space-y-1 rounded-lg border p-3 ${index===0?'border-sky-300 bg-sky-50':'border-slate-200'}`}>
          <p className="break-words text-sm font-bold text-slate-800">{index===0?'先頭候補':`${index+1}番目`}：{entry.name}</p>
          <p className="text-xs text-slate-600">待機登録：{new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(entry.joined_at))}（日本時間）</p>
        </li>)}</ol>
        <button type="button" disabled={busy||!data.enabled} onClick={promote} className="rounded-lg bg-sky-800 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">先頭候補を受付確定へ繰り上げ</button>
        <p className="text-xs text-slate-600">保存時に先頭候補・空席・受付状態の未設定を確認します。待機者がいる間は設定を無効にできません。</p>
      </>:<p className="text-sm text-slate-600">キャンセル待ちの参加者はいません。</p>}
    </>}
    <button type="button" disabled={busy} onClick={()=>setRefresh(value=>value+1)} className="text-sm text-sky-700 underline">キャンセル待ちを再読み込み</button>
  </section>;
}
