'use client';
import {useEffect,useRef,useState} from 'react';
import {apiJson} from '@/lib/client-api';
export default function ParticipantKanaEditor({eventId,person,onSaved,onClose}:{eventId:string;person:{id:number;name:string;name_kana?:string};onSaved:(kana:string)=>void;onClose:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null),[draft,setDraft]=useState(person.name_kana??''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{dialog.current?.showModal();},[]);
  async function save(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');const c=new AbortController(),timer=setTimeout(()=>c.abort(),20000);
    try{const result=await apiJson(`/api/seminars/${eventId}/participants/${person.id}/kana`,{method:'PATCH',signal:c.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({name_kana:draft,expected_name_kana:person.name_kana??''})});onSaved(result.name_kana);onClose();}
    catch(e){setError(e instanceof Error?e.message:'保存できませんでした。名簿を読み直してください。');}finally{clearTimeout(timer);setBusy(false);}
  }
  return <dialog ref={dialog} aria-labelledby="participant-kana-title" onClose={onClose} onCancel={e=>{if(busy)e.preventDefault();}} className="m-auto w-[calc(100%_-_2rem)] max-w-lg rounded-2xl border-0 p-5 text-slate-900 backdrop:bg-black/40"><form onSubmit={save} className="space-y-4"><h2 id="participant-kana-title" className="text-xl font-bold">参加者の読み方を登録</h2><p className="break-words">{person.name}</p><label className="block font-bold">読み方（任意）<input aria-label="読み方（任意）" maxLength={200} value={draft} onChange={e=>setDraft(e.target.value)} disabled={busy} className="mt-2 block min-h-12 w-full rounded-xl border border-slate-300 p-3"/></label><p className="text-sm text-slate-600">ひらがな・カタカナで入力します。カタカナはひらがなにそろえて保存します。氏名や領収書の宛名は変更しません。</p>{error&&<p role="alert" className="text-red-800">{error}</p>}<div className="flex flex-wrap gap-3"><button disabled={busy} className="min-h-12 rounded-xl bg-sky-700 px-4 py-2 font-bold text-white">{busy?'保存中…':'読み方を保存'}</button><button type="button" disabled={busy} onClick={onClose} className="min-h-12 rounded-xl border border-slate-300 px-4 py-2">キャンセル</button></div></form></dialog>;
}
