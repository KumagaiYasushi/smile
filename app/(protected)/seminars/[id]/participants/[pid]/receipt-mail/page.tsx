'use client';
import {use,useEffect,useState} from 'react';
import Link from 'next/link';
import {apiJson} from '@/lib/client-api';
import type {ReceiptMailInfo,ReceiptMailPreview} from '@/types/receipt-mail';
import {receiptMailPhase} from '@/types/receipt-mail';
import type {TaskMailDraft} from '@/types/task-message';
const field='mt-2 block w-full min-w-0 rounded-xl border border-slate-300 bg-white p-3 text-base text-slate-900';
const primary='rounded-xl bg-sky-700 px-5 py-3 font-bold text-white disabled:opacity-50';
export default function ReceiptMailPage({params}:{params:Promise<{id:string;pid:string}>}){
  const {id,pid}=use(params),endpoint=`/api/seminars/${id}/participants/${pid}/receipt-mail`;
  const [info,setInfo]=useState<ReceiptMailInfo|null>(null),[draft,setDraft]=useState<TaskMailDraft|null>(null),[preview,setPreview]=useState<ReceiptMailPreview|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[checked,setChecked]=useState(false),[pdfDownloaded,setPdfDownloaded]=useState(false);
  useEffect(()=>{const c=new AbortController();apiJson(endpoint,{signal:c.signal}).then(data=>{if(!c.signal.aborted){setInfo(data);setDraft(data.draft);}}).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();},[endpoint]);
  async function prepare(e:React.FormEvent){e.preventDefault();if(!info||!draft)return;setBusy(true);setError('');setNotice('');
    try{setPreview(await apiJson(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'prepare',draft,context:info.context})}));setChecked(false);setPdfDownloaded(false);}
    catch(e){setError(e instanceof Error?e.message:'確認内容を準備できませんでした');}finally{setBusy(false);}
  }
  async function send(){if(!preview||!checked||!pdfDownloaded)return;setBusy(true);setError('');
    try{const result=await apiJson(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'send',token:preview.token,confirmed:true})});setNotice(result.message);setPreview(null);setInfo(await apiJson(endpoint));}
    catch(e){setError(e instanceof Error?e.message:'送信できませんでした。状況を確認してください');setPreview(null);try{setInfo(await apiJson(endpoint));}catch{/* Keep original error visible. */}}finally{setBusy(false);}
  }
  async function status(){setBusy(true);setError('');setPreview(null);try{setInfo(await apiJson(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'status'})}));setNotice('送信状況を確認しました。再送は行っていません。');}catch(e){setError(e instanceof Error?e.message:'状況を確認できませんでした');}finally{setBusy(false);}}
  return <div className="mx-auto max-w-4xl space-y-5 text-slate-900">
    <Link href={`/seminars/${id}/participants`} className="inline-block py-2 font-bold text-sky-800 underline">← 参加者名簿に戻る</Link>
    <header className="rounded-3xl border border-sky-200 bg-sky-50 p-5 sm:p-7"><p className="font-bold text-sky-700">半自動メール</p><h1 className="mt-2 text-2xl font-bold sm:text-3xl">領収書メールを確認</h1><p className="mt-3">入金登録の保存だけでは送信しません。宛先・本文・添付PDFを確認してから送信します。</p>{info&&<p className="mt-3 break-words font-bold">{info.participant_name} ／ {receiptMailPhase(info.phase)}</p>}</header>
    {error&&<p role="alert" className="rounded-xl bg-red-50 p-4 text-red-800">{error}<button type="button" onClick={()=>window.location.reload()} className="ml-3 underline">画面を読み直す</button></p>}
    {notice&&<p role="status" className="rounded-xl bg-emerald-50 p-4 text-emerald-900">{notice}</p>}
    {!info&&!error&&<p>読み込み中…</p>}
    {info&&<>
      {info.verification&&<p className="rounded-xl bg-amber-50 p-4 text-amber-900">検証用環境です。文面とPDFを確認できます。実メールの送信は停止しています。</p>}
      {info.error&&<p className="rounded-xl bg-slate-100 p-4">{info.error} {!info.receipt&&<Link href={`/seminars/${id}/participants`} className="font-bold text-sky-800 underline">名簿で入金・領収書を確認する</Link>}</p>}
      <section className="space-y-2 rounded-2xl border border-slate-200 bg-white p-5"><h2 className="text-lg font-bold">送信元・添付する領収書</h2><p className="break-all">送信元：{info.sender||'未接続'}（操作中の運営アカウント）</p>{!info.connected&&<p className="text-sm text-slate-700">現在はGmail未接続のため送信できません。文面とPDFは確認できます。</p>}{info.receipt&&<><p className="break-words">宛名：{info.receipt.name}</p><p>No.{info.receipt.number} ／ ¥{info.receipt.amount.toLocaleString('ja-JP')} ／ 発行日 {info.receipt.issue_date}</p><p>{info.receipt.revision===0?'原本':`宛名訂正 第${info.receipt.revision}版`}を添付します。</p><Link href={`/seminars/${id}/participants/${pid}/receipt`} target="_blank" rel="noopener" className="inline-block py-2 font-bold text-sky-800 underline">領収書・宛名を確認する（別タブ）</Link></>}</section>
      {!info.error&&draft&&!preview&&<form onSubmit={prepare} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5"><h2 className="text-lg font-bold">01 宛先と文面を整える</h2><p className="text-sm text-slate-600">このメールだけの宛先・文面です。名簿のメールアドレスは変更しません。</p><fieldset disabled={busy} className="space-y-4"><label className="block font-bold">宛先（1件）<input type="email" required maxLength={254} value={draft.to} onChange={e=>setDraft({...draft,to:e.target.value})} className={field}/></label><label className="block font-bold">件名<input required maxLength={200} value={draft.subject} onChange={e=>setDraft({...draft,subject:e.target.value})} className={field}/></label><label className="block font-bold">本文<textarea aria-label="本文" required rows={14} maxLength={20000} value={draft.body} onChange={e=>setDraft({...draft,body:e.target.value})} className={field}/></label><button className={primary}>{busy?'準備中…':'宛先・本文・添付PDFを確認'}</button><p className="text-sm text-slate-600">次の確認画面へ進みます。この操作では送信しません。</p></fieldset></form>}
      {preview&&<section aria-label="送信前の最終確認" className="space-y-4 rounded-2xl border-2 border-sky-300 bg-white p-5"><h2 className="text-lg font-bold">02 送信前の最終確認</h2><dl className="space-y-3 break-words"><div><dt className="font-bold">宛先</dt><dd>{preview.draft.to}</dd></div><div><dt className="font-bold">件名</dt><dd>{preview.draft.subject}</dd></div><div><dt className="font-bold">本文</dt><dd className="whitespace-pre-wrap">{preview.draft.body}</dd></div></dl><a href={`${endpoint}/pdf?token=${preview.token}`} download="receipt-mail-preview.pdf" onClick={()=>setPdfDownloaded(true)} className="inline-block rounded-xl border border-sky-600 px-4 py-3 font-bold text-sky-800">添付PDFを保存して確認</a><p className="text-sm text-slate-600">保存したPDFをMacの「プレビュー」で開き、宛名と金額を確認してください。確認内容は30分間有効です。</p><label className="flex items-start gap-3 font-bold"><input type="checkbox" checked={checked} disabled={!pdfDownloaded||busy} onChange={e=>setChecked(e.target.checked)} className="mt-1"/>宛先・件名・本文と、保存した添付PDFを確認しました</label><div className="flex flex-wrap gap-3"><button type="button" disabled={busy||!checked||!pdfDownloaded||!info.connected||info.verification} onClick={send} className={primary}>{busy?'処理中…':'この内容で送信'}</button><button type="button" disabled={busy} onClick={()=>{setPreview(null);setChecked(false);}} className="rounded-xl border border-slate-300 px-5 py-3 font-bold">文面に戻る</button></div></section>}
      <div className="flex flex-wrap gap-4"><button type="button" disabled={busy} onClick={status} className="py-2 font-bold text-sky-800 underline">送信結果を確認（再送しません）</button><Link href={`/mail-history?event_id=${id}`} className="py-2 font-bold text-sky-800 underline">送信履歴を見る</Link></div>
    </>}
  </div>;
}
