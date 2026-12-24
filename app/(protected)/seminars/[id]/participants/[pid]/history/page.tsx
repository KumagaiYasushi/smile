import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getDb, getParticipantById } from '@/lib/db';
import { currentUser } from '@/lib/auth-server';
import { parseHistoryCursor, readParticipantPaymentHistory } from '@/lib/participant-payment-history';
import { historyAmount, historyDate } from '@/types/participant-payment-history';
import type { PaymentSnapshot } from '@/types/participant-payment-history';
import { PAYMENT_LABELS, PAYMENT_METHOD_LABELS } from '@/types/participant';
import { parseId, TaskError } from '@/types/task';

function Snapshot({ label, value }: { label: string; value: PaymentSnapshot | null }) {
  return <div className="min-w-0 rounded-lg bg-slate-50 p-3">
    <h3 className="mb-2 font-bold text-slate-700">{label}</h3>
    <dl className="space-y-2 text-sm text-slate-700">
      <div><dt className="text-slate-500">請求額</dt><dd>{historyAmount(value, 'amount_due')}</dd></div>
      <div><dt className="text-slate-500">実入金額</dt><dd>{historyAmount(value, 'paid_amount')}</dd></div>
      <div><dt className="text-slate-500">入金状況</dt><dd>{value?.payment_status ? PAYMENT_LABELS[value.payment_status] : '記録なし'}</dd></div>
      <div><dt className="text-slate-500">支払方法</dt><dd>{value?.payment_method === undefined ? '記録なし' : value.payment_method === null ? '未設定' : PAYMENT_METHOD_LABELS[value.payment_method]}</dd></div>
    </dl>
  </div>;
}

type Props = { params: Promise<{ id: string; pid: string }>; searchParams: Promise<{ before?: string | string[] }> };
export default async function PaymentHistoryPage({ params, searchParams }: Props) {
  if (!await currentUser()) redirect('/login');
  const { id, pid } = await params;
  const query = await searchParams;
  let page: ReturnType<typeof readParticipantPaymentHistory>;
  try { page = readParticipantPaymentHistory(getDb(), parseId(id), parseId(pid), parseHistoryCursor(query.before)); }
  catch (error) {
    if (error instanceof TaskError && error.status === 404) notFound();
    if (error instanceof TaskError && error.status === 400) return <div className="space-y-4"><p role="alert">履歴の指定が不正です。参加者名簿から開き直してください。</p><Link href={`/seminars/${encodeURIComponent(id)}/participants`} className="text-sky-700 underline">参加者名簿に戻る</Link></div>;
    throw error;
  }
  const participant = getParticipantById(Number(pid))!;
  const base = `/seminars/${id}/participants/${pid}/history`;
  return <section className="space-y-5">
    <Link href={`/seminars/${id}/participants`} className="inline-block py-2 text-sky-700 underline">参加者名簿に戻る</Link>
    <h1 className="text-2xl font-bold text-slate-800">請求・入金の変更履歴</h1>
    <p className="break-words font-bold text-slate-700">{participant.name}</p>
    <p className="text-sm text-slate-600">新しい記録から表示します。日時は日本時間です。記録のない項目は推測せず「記録なし」と表示します。</p>
    {page.items.length === 0 && <p className="rounded-lg bg-slate-50 p-4">保存されている履歴はありません。</p>}
    <ol className="space-y-4" aria-label="請求・入金の履歴一覧">
      {page.items.map(entry => <li key={entry.id} className="min-w-0 space-y-3 rounded-xl border border-slate-200 p-3 sm:p-4">
        <h2 className="font-bold text-slate-800">{entry.kind === 'created' ? '登録時の記録' : '請求・入金情報の更新'}</h2>
        <p className="text-sm text-slate-600"><time dateTime={entry.occurred_at}>{historyDate(entry.occurred_at)}</time>（日本時間）</p>
        <p className="break-all text-sm text-slate-600">変更者：{entry.actor ? entry.actor.email ?? `アカウント #${entry.actor.id}（現在の情報なし）` : '操作者の記録なし'}</p>
        {entry.details_unavailable && <p className="text-sm text-amber-800">一部の記録を読み取れないため、その項目は「記録なし」と表示しています。</p>}
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <Snapshot label="変更前" value={entry.before} />
          <Snapshot label={entry.kind === 'created' ? '登録時' : '変更後'} value={entry.after} />
        </div>
      </li>)}
    </ol>
    <nav aria-label="履歴のページ切り替え" className="flex flex-wrap gap-4 text-sky-700 underline">
      {page.next_before_id !== null && <Link className="py-2" href={`${base}?before=${page.next_before_id}`}>さらに古い履歴を見る</Link>}
      {query.before !== undefined && <Link className="py-2" href={base}>最新の履歴を見る</Link>}
    </nav>
  </section>;
}
