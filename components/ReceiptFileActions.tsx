'use client';
import {useEffect,useRef,useState} from 'react';

function saveFile(file:File) {
  const url=URL.createObjectURL(file),link=document.createElement('a');
  link.href=url;link.download=file.name;document.body.appendChild(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
function supportsFileShare(file:File) {
  try{return typeof navigator.share==='function'&&typeof navigator.canShare==='function'&&navigator.canShare({files:[file]});}catch{return false;}
}
export default function ReceiptFileActions({pdfUrl,filename}:{pdfUrl:string;filename:string}) {
  const [file,setFile]=useState<File|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  async function prepareShare() {
    setBusy(true);setNotice('');setError('');
    const controller=new AbortController();request.current=controller;
    const timeout=setTimeout(()=>{
      if(controller.signal.aborted)return;
      setError('PDFの準備に時間がかかっています。「PDFを保存」を使うか、もう一度お試しください。');
      setBusy(false);controller.abort();
    },20000);
    try{
      const response=await fetch(pdfUrl,{cache:'no-store',signal:controller.signal});
      if(!response.ok||!response.headers.get('content-type')?.includes('application/pdf'))throw new Error('領収書PDFを取得できませんでした。再読み込みしてお試しください。');
      const prepared=new File([await response.blob()],filename,{type:'application/pdf'});
      if(controller.signal.aborted)return;
      if(supportsFileShare(prepared)){setFile(prepared);setNotice('PDFの準備ができました。「共有先を選ぶ」を押してください。');}
      else{saveFile(prepared);setNotice('PDFを保存しました。保存したファイルをメールやAirDropなどで共有できます。');}
    }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:'共有の準備ができませんでした。');}
    finally{clearTimeout(timeout);if(!controller.signal.aborted)setBusy(false);}
  }
  async function share() {
    if(!file)return;
    setBusy(true);setError('');setNotice('');
    try{await navigator.share({files:[file],title:'領収書'});setNotice('共有画面の操作が完了しました。');}
    catch(error){if(error instanceof Error&&error.name==='AbortError')setNotice('共有をキャンセルしました。');else setError('共有画面を開けませんでした。「PDFを保存」を使って共有してください。');}
    finally{setBusy(false);}
  }
  return <section aria-label="領収書の印刷・保存・共有" className="space-y-2">
    <div className="flex flex-wrap gap-3">
      <a href={pdfUrl} download={filename} className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-bold text-white">PDFを保存</a>
      <button type="button" disabled={busy} onClick={file?share:prepareShare} className="rounded-lg border border-sky-700 bg-white px-4 py-2 text-sm font-bold text-sky-800 disabled:opacity-60">{busy?'PDFを準備中…':file?'共有先を選ぶ':'共有'}</button>
    </div>
    <details className="rounded-lg border border-sky-200 bg-white p-3 text-sm text-slate-800">
      <summary className="cursor-pointer font-bold text-sky-800">印刷方法（Mac）</summary>
      <ol className="mt-2 list-decimal space-y-1 pl-5">
        <li>「PDFを保存」を押します。</li>
        <li>保存したPDFを、Macの「プレビュー」で開きます。Safariで開いた場合は、FinderでPDFを右クリックし「このアプリケーションで開く」→「プレビュー」を選びます。</li>
        <li>宛名と金額を確認し、プレビューで ⌘（command）＋P を押して印刷します。</li>
      </ol>
      <p className="mt-2">印刷をやめる場合は、プレビューの印刷画面でキャンセルします。確認用システムはSafariの別のタブで続けられます。</p>
    </details>
    <p className="text-xs text-slate-600">表示中の版をPDFにします。共有先を選ぶ前にメール送信や公開は行いません。</p>
    {notice&&<p role="status" className="text-sm text-sky-800">{notice}</p>}
    {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
  </section>;
}
