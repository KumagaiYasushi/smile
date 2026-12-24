'use client';

import { useEffect, useState, useRef, use } from 'react';
import type { IssuedReceipt } from '@/lib/receipts';
import type { ReceiptDocument,ReceiptNameHistory } from '@/types/receipt-addressee';
import { receiptPdfFilename } from '@/types/receipt-addressee';
import { historyDate } from '@/types/participant-payment-history';
import ReceiptFileActions from '@/components/ReceiptFileActions';
import { ROLE_LABELS } from '@/types/participant';
import { apiJson } from '@/lib/client-api';

type Props = { params: Promise<{ id: string; pid: string }> };

function formatJpDate(dateStr?: string) {
  if (!dateStr) return '未設定';
  const [year, month, day] = dateStr.split('-').map(Number);
  return `${year}年${month}月${day}日`;
}

export default function ReceiptPage({ params }: Props) {
  const { id, pid } = use(params);
  const [original, setOriginal] = useState<IssuedReceipt | null>(null);
  const [nameHistory,setNameHistory]=useState<ReceiptNameHistory|null>(null);
  const [selectedRevision,setSelectedRevision]=useState(0);
  const [editing,setEditing]=useState(false),[draftName,setDraftName]=useState(''),[saving,setSaving]=useState(false),[editError,setEditError]=useState(''),[notice,setNotice]=useState(''),[historyError,setHistoryError]=useState(''),[moreBusy,setMoreBusy]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null);
  const endpoint=`/api/seminars/${id}/participants/${pid}/receipt`;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const timeout=setTimeout(()=>{
      if(controller.signal.aborted)return;
      setError('領収書の読み込みに時間がかかっています。接続を確認して「再読み込み」を押してください。');
      setLoading(false);controller.abort();
    },20000);
    Promise.all([apiJson(`/api/seminars/${id}/participants/${pid}/receipt`, { signal: controller.signal }),apiJson(`/api/seminars/${id}/participants/${pid}/receipt/addressee`,{signal:controller.signal})]).then(([saved,history]) => {
      if (controller.signal.aborted) return;
      setOriginal(saved);setNameHistory(history);setSelectedRevision(history.current_revision);
      setLoading(false);
    }).catch((error) => { if (!controller.signal.aborted) { setError(error.message); setLoading(false); } }).finally(()=>clearTimeout(timeout));
    return () => {clearTimeout(timeout);controller.abort();};
  }, [id, pid]);
  useEffect(()=>{if(editing&&!dialog.current?.open)dialog.current?.showModal();},[editing]);
  async function saveName(event:React.FormEvent) {
    event.preventDefault();if(!nameHistory)return;setSaving(true);setEditError('');
    try{
      const result=await apiJson(`${endpoint}/addressee`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:draftName,expected_revision:nameHistory.current_revision})});
      setNameHistory(result.history);setSelectedRevision(result.revision);setEditing(false);
      setNotice(result.changed?'宛名の訂正版を保存しました。原本・金額・入金情報は保持しています。':'宛名は変更されていません。');
    }catch(error){setEditError(error instanceof Error?error.message:'宛名を保存できませんでした。');}
    finally{setSaving(false);}
  }
  async function moreHistory() {
    if(!nameHistory?.next_before_revision)return;setMoreBusy(true);setHistoryError('');
    try{const more=await apiJson(`${endpoint}/addressee?before=${nameHistory.next_before_revision}`);setNameHistory(current=>current?{...current,items:[...current.items,...more.items],next_before_revision:more.next_before_revision}:more);}
    catch(error){setHistoryError(error instanceof Error?error.message:'履歴を取得できませんでした。');}
    finally{setMoreBusy(false);}
  }

  if (loading) return <div className="flex items-center justify-center h-screen text-slate-400">読み込み中...</div>;
  if (error) return <div role="alert" className="space-y-3 rounded-xl bg-red-50 p-5 text-red-700"><p>{error}</p><div className="flex flex-wrap gap-4"><button onClick={() => window.location.reload()} className="underline">再読み込み</button><a href={`/seminars/${id}/participants`} className="underline">参加者名簿に戻る</a></div></div>;
  if (!original||!nameHistory) return <div className="text-center py-16 text-slate-500">データが見つかりません</div>;

  const correction=nameHistory.items.find(item=>item.revision===selectedRevision);
  const receipt:ReceiptDocument=correction?{...original,participant_name:correction.after_name,addressee_correction:{revision:correction.revision,changed_at:correction.changed_at}}:original;
  const pdfUrl=`${endpoint}/pdf?revision=${selectedRevision}`;

  const fee = receipt.amount;
  const receiptNo = receipt.receipt_number;

  return (
    <>
      <div className="print:hidden space-y-4 border-b border-slate-200 bg-slate-100 p-4">
        <p className="text-sm font-semibold text-slate-700">{selectedRevision===0?'原本を表示しています。':`宛名訂正 第${selectedRevision}版を表示しています。`} 金額・発行日・領収書番号は原本のままです。</p>
        <ReceiptFileActions key={`${id}-${pid}-${selectedRevision}`} pdfUrl={pdfUrl} filename={receiptPdfFilename(receiptNo,selectedRevision)}/>
        <div className="flex flex-wrap gap-3 text-sm">
          <a href={`/seminars/${id}/participants`} className="py-2 text-sky-800 underline">参加者名簿に戻る</a>
          <button type="button" onClick={()=>{setDraftName(nameHistory.current_name);setEditError('');setEditing(true);}} className="rounded-lg border border-slate-400 bg-white px-4 py-2 font-bold text-slate-800">宛名を編集</button>
          {selectedRevision!==0&&<button type="button" onClick={()=>setSelectedRevision(0)} className="py-2 text-sky-800 underline">原本を見る</button>}
          {selectedRevision!==nameHistory.current_revision&&<button type="button" onClick={()=>setSelectedRevision(nameHistory.current_revision)} className="py-2 text-sky-800 underline">最新の訂正版を見る</button>}
          <a href={`/seminars/${id}/participants/${pid}/receipt-mail`} className="py-2 font-bold text-sky-800 underline">領収書メールを確認</a>
          <button type="button" onClick={()=>window.close()} className="py-2 text-slate-600 underline">閉じる</button>
        </div>
        {notice&&<p role="status" className="text-sm text-sky-800">{notice}</p>}
        <details className="rounded-lg border border-slate-300 bg-white p-3"><summary className="cursor-pointer text-sm font-bold">宛名の訂正履歴（{nameHistory.current_revision}件）</summary>
          <p className="mt-2 text-xs text-slate-600">訂正は宛名だけです。原本・入金情報・過去に送ったPDFは変更しません。変更者は現在のアカウント情報です。</p>
          {!nameHistory.items.length&&<p className="mt-2 text-sm">宛名の訂正はありません。</p>}
          <ol aria-label="宛名の訂正履歴" className="mt-3 space-y-3">{nameHistory.items.map(item=><li key={item.revision} className="break-words rounded-lg bg-slate-50 p-3 text-sm"><p className="font-bold">宛名訂正 第{item.revision}版</p><p>{historyDate(item.changed_at)}（日本時間）</p><p className="break-all">変更者：{item.actor.email??`アカウント #${item.actor.id}（現在の情報なし）`}</p><p>変更前：{item.before_name}</p><p>変更後：{item.after_name}</p><button type="button" onClick={()=>setSelectedRevision(item.revision)} className="mt-1 py-1 text-sky-800 underline">この版を見る</button></li>)}</ol>
          {nameHistory.next_before_revision!==null&&<button type="button" disabled={moreBusy} onClick={moreHistory} className="mt-3 py-2 text-sm text-sky-800 underline">さらに古い訂正履歴を見る</button>}
          {historyError&&<p role="alert" className="text-sm text-red-700">{historyError}</p>}
        </details>
      </div>

      {editing&&<dialog ref={dialog} aria-labelledby="receipt-name-title" onClose={()=>setEditing(false)} onCancel={event=>{if(saving)event.preventDefault();}} className="print:hidden m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto rounded-xl p-5 backdrop:bg-black/40">
        <h2 id="receipt-name-title" className="text-xl font-bold">領収書の宛名を編集</h2>
        <p className="my-3 text-sm text-slate-600">最新の宛名を訂正します。原本を残し、宛名だけを変えた訂正版を保存します。金額・入金情報は変更しません。</p>
        <p className="break-words text-sm">現在の宛名：{nameHistory.current_name}</p>
        <form onSubmit={saveName} className="mt-4 space-y-4">
          <label className="block text-sm font-medium">新しい宛名<input aria-label="新しい宛名" required maxLength={200} value={draftName} onChange={event=>setDraftName(event.target.value)} disabled={saving} className="mt-1 block w-full rounded-lg border border-slate-400 p-2"/></label>
          {editError&&<p role="alert" className="text-sm text-red-700">{editError}</p>}
          <div className="flex flex-wrap gap-3"><button disabled={saving} className="rounded-lg bg-sky-800 px-4 py-2 text-sm font-bold text-white">{saving?'保存中…':'宛名を訂正して保存'}</button><button type="button" disabled={saving} onClick={()=>setEditing(false)} className="rounded-lg border px-4 py-2 text-sm">変更せず閉じる</button></div>
        </form>
      </dialog>}

      {/* 領収書本体 */}
      <div className="min-h-screen bg-white flex items-start justify-center pt-8 print:min-h-0 print:pt-0 print:block">
        <div className="receipt-document min-w-0 w-full max-w-[210mm] min-h-[148mm] break-words bg-white p-5 sm:p-12 print:max-w-none print:min-h-0 print:p-6" style={{ fontFamily: "'Hiragino Kaku Gothic ProN', 'Hiragino Sans', 'Noto Sans JP', sans-serif" }}>

          {/* タイトル */}
          <div className="text-center mb-8">
            <h1 className="text-3xl font-bold tracking-widest text-slate-900 border-b-2 border-slate-900 pb-3 inline-block px-8">
              領　収　書
            </h1>
          </div>

          {/* 発行日・No */}
          <div className="flex justify-between items-start mb-6">
            <div />
            <div className="text-right text-sm text-slate-600 space-y-1">
              <div>発行日：{formatJpDate(receipt.issue_date)}</div>
              {receiptNo !== '—' && <div>No.{receiptNo}</div>}
              {correction&&<div className="font-bold">宛名訂正 第{correction.revision}版<br/>訂正日：{historyDate(correction.changed_at)}（日本時間）</div>}
            </div>
          </div>

          {/* 宛名 */}
          <div className="mb-8">
            <div className="flex items-end gap-2 border-b-2 border-slate-900 pb-2">
              <span className="min-w-0 [overflow-wrap:anywhere] text-2xl font-bold text-slate-900">{receipt.participant_name}</span>
              {!/(様|御中)$/.test(receipt.participant_name)&&<span className="text-lg text-slate-700">様</span>}
            </div>
            <div className="text-sm text-slate-500 mt-1">{ROLE_LABELS[receipt.participant_role]}</div>
          </div>

          {/* 金額 */}
          <div className="mb-8">
            <div className="flex items-center gap-3">
              <span className="text-lg text-slate-700">金額</span>
              <div className="flex-1 border-b border-slate-400" />
              <div className="text-3xl font-bold text-slate-900 tracking-wide">
                ¥ {fee.toLocaleString()} -
              </div>
            </div>
            <div className="text-center text-sm text-slate-500 mt-1">（税込）</div>
          </div>

          {/* 但し書き */}
          <div className="mb-10">
            <div className="flex items-center gap-2">
              <span className="text-sm text-slate-600 whitespace-nowrap">但し</span>
              <div className="flex-1 border-b border-slate-300 pb-1 text-sm text-slate-800">
                {receipt.event_name}　参加費　として
              </div>
            </div>
            {receipt.event_dates.length > 0 && (
              <div className="text-xs text-slate-500 mt-2 ml-8">
                開催日：{receipt.event_dates.map((d) => formatJpDate(d)).join('、')}
              </div>
            )}
            {receipt.venue && (
              <div className="text-xs text-slate-500 mt-1 ml-8">
                会場：{receipt.venue}
              </div>
            )}
          </div>

          {/* 上記正に領収いたしました */}
          <div className="text-center text-sm text-slate-600 mb-10">
            上記正に領収いたしました。
          </div>

          {/* 発行者 */}
          <div className="flex justify-end">
            <div className="text-right space-y-1">
              <div className="text-lg font-bold text-slate-900">歯周基本治療研究会</div>
              {receipt.lecturer_name && (
                <div className="text-sm text-slate-600">{receipt.lecturer_name}</div>
              )}
              <div className="text-xs text-slate-400 mt-2">https://stoptheperio.com</div>
            </div>
          </div>

        </div>
      </div>

      <style>{`
        @media print {
          @page {
            size: A5 landscape;
            margin: 0;
          }
          [data-app-chrome] { display: none !important; }
          [data-app-main] { max-width: none !important; padding: 0 !important; margin: 0 !important; }
          body {
            min-height: 0 !important;
            background: white;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .receipt-document .mb-8 { margin-bottom: 0.75rem; }
          .receipt-document .mb-6 { margin-bottom: 0.5rem; }
          .receipt-document .mb-10 { margin-bottom: 1rem; }
        }
      `}</style>
    </>
  );
}
