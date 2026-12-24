import { RECEPTION_LABELS, countReceptionStates } from '@/types/participant-reception';
import type { ParticipantReception } from '@/types/participant-reception';
import { receptionAppearance } from '@/components/ParticipantReceptionBadge';

export default function ParticipantReceptionSummary({ participants }: { participants: Pick<ParticipantReception, 'reception_status'>[] }) {
  const counts = countReceptionStates(participants);
  const labels = { ...RECEPTION_LABELS, unset: '未設定' };
  return <section aria-label="受付状態別の人数" className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-bold text-slate-800">受付状態別の人数</h2>
      <p className="text-sm text-slate-600">名簿登録：{participants.length.toLocaleString('ja-JP')}名</p>
    </div>
    <dl className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      {(Object.keys(counts) as (keyof typeof counts)[]).map(status => <div key={status} className={`min-w-0 rounded-lg border p-3 ${receptionAppearance[status].card}`}>
        <dt className="break-words text-sm font-medium">{labels[status]}</dt>
        <dd className="break-all text-xl font-bold">{counts[status].toLocaleString('ja-JP')}名</dd>
      </div>)}
    </dl>
    <p className="text-xs text-slate-600">通常の新しい申込は「受付確認待ち」、受付状態を設定していない既存の申込は「未設定」です。入金・出席とは別の内訳です。受付確定と確認待ちを参考残席から差し引き、キャンセル・キャンセル待ちは除外します。</p>
    <p className="text-xs text-slate-600">受付確認待ちは黄、受付確定は緑、キャンセルはグレー、未設定は紫、キャンセル待ちは青で表示します。参加者の記録を残したまま、受付状態の変更や領収書の確認ができます。</p>
  </section>;
}
