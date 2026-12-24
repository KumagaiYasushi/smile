import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getDb } from '@/lib/db';
import { currentUser } from '@/lib/auth-server';
import { parseReceptionHistoryCursor, readParticipantReceptionHistory } from '@/lib/participant-reception-history';
import { receptionHistoryLabel, receptionHistoryDate } from '@/types/participant-reception-history';
import { parseId, TaskError } from '@/types/task';

type Props={params:Promise<{id:string;pid:string}>;searchParams:Promise<{before?:string|string[]}>};
export default async function ReceptionHistoryPage({params,searchParams}:Props) {
  if(!await currentUser())redirect('/login');
  const {id,pid}=await params,query=await searchParams;
  let page:ReturnType<typeof readParticipantReceptionHistory>;
  try{page=readParticipantReceptionHistory(getDb(),parseId(id),parseId(pid),parseReceptionHistoryCursor(query.before));}
  catch(error){
    if(error instanceof TaskError&&error.status===404)notFound();
    if(error instanceof TaskError&&error.status===400)return <div className="space-y-4"><p role="alert">履歴の指定が不正です。参加者名簿から開き直してください。</p><Link href={`/seminars/${encodeURIComponent(id)}/participants`} className="text-sky-700 underline">参加者名簿に戻る</Link></div>;
    throw error;
  }
  const base=`/seminars/${id}/participants/${pid}/reception-history`;
  return <section className="space-y-5">
    <Link href={`/seminars/${id}/participants`} className="inline-block py-2 text-sky-700 underline">参加者名簿に戻る</Link>
    <h1 className="text-2xl font-bold text-slate-800">受付状態の変更履歴</h1>
    <p className="break-words font-bold text-slate-700">{page.participant.name}</p>
    <p className="text-sm text-slate-600">新しい記録から表示します。日時は日本時間です。記録のない過去の状態・日時・操作者は推測しません。変更者のメールアドレスは現在のアカウント情報です。</p>
    {page.items.length===0&&<p className="rounded-lg bg-slate-50 p-4">保存されている受付履歴はありません。</p>}
    <ol aria-label="受付状態の履歴一覧" className="space-y-4">
      {page.items.map(entry=><li key={entry.revision} className="min-w-0 space-y-3 rounded-xl border border-slate-200 p-3 sm:p-4">
        <h2 className="font-bold text-slate-800">受付状態の記録 #{entry.revision}</h2>
        <p className="text-sm text-slate-600">{entry.occurred_at?<time dateTime={entry.occurred_at}>{receptionHistoryDate(entry.occurred_at)}</time>:'日時の記録なし'}（日本時間）</p>
        <p className="break-all text-sm text-slate-600">変更者：{entry.actor?entry.actor.email??`アカウント #${entry.actor.id}（現在の情報なし）`:'操作者の記録なし'}</p>
        {entry.details_unavailable&&<p className="text-sm text-amber-800">読み取れない項目は「記録なし」と表示しています。</p>}
        <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
          <div className="min-w-0 rounded-lg bg-slate-50 p-3"><dt className="mb-1 text-sm text-slate-500">変更前</dt><dd className="break-words font-bold text-slate-700">{receptionHistoryLabel(entry.before)}</dd></div>
          <div className="min-w-0 rounded-lg bg-slate-50 p-3"><dt className="mb-1 text-sm text-slate-500">変更後</dt><dd className="break-words font-bold text-slate-700">{receptionHistoryLabel(entry.after)}</dd></div>
        </dl>
      </li>)}
    </ol>
    <nav aria-label="受付履歴のページ切り替え" className="flex flex-wrap gap-4 text-sky-700 underline">
      {page.next_before_revision!==null&&<Link className="py-2" href={`${base}?before=${page.next_before_revision}`}>さらに古い履歴を見る</Link>}
      {query.before!==undefined&&<Link className="py-2" href={base}>最新の履歴を見る</Link>}
    </nav>
  </section>;
}
