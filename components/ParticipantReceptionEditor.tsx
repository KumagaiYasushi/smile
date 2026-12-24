'use client';

import { useEffect, useRef, useState } from 'react';
import { apiJson } from '@/lib/client-api';
import { RECEPTION_LABELS, receptionLabel } from '@/types/participant-reception';
import type { ParticipantReception, ReceptionStatus } from '@/types/participant-reception';

type Props = {
  eventId: string;
  participant: ParticipantReception & { id: number; name: string };
  onSaved: (state: ParticipantReception) => void;
  onClose: () => void;
  waitlistEnabled?: boolean;
};
export default function ParticipantReceptionEditor({ eventId, participant, onSaved, onClose, waitlistEnabled=false }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<ReceptionStatus | ''>(participant.reception_status ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);
  async function save(event: React.FormEvent) {
    event.preventDefault(); setSaving(true); setError('');
    try {
      const saved = await apiJson(`/api/seminars/${eventId}/participants/${participant.id}/reception`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: draft, expected_revision: participant.reception_revision }),
      });
      onSaved(saved);
    } catch (error) { setError(error instanceof Error ? error.message : '受付状態を保存できませんでした'); }
    finally { setSaving(false); }
  }
  return <dialog ref={dialog} aria-labelledby="reception-editor-title" onCancel={event => { if (saving) event.preventDefault(); }} onClose={onClose} className="m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto rounded-2xl border-0 bg-white p-6 text-slate-800 shadow-xl backdrop:bg-black/40">
    <h2 id="reception-editor-title" className="text-lg font-bold">受付状態を変更</h2>
    <p className="mt-3 break-words font-bold">{participant.name}</p>
    <p className="mt-2 text-sm">現在：{receptionLabel(participant.reception_status)}</p>
    <form aria-label="受付状態だけを編集" onSubmit={save} className="mt-4 space-y-4">
      <label className="block text-sm font-medium">変更後の受付状態
        <select aria-label="変更後の受付状態" required disabled={saving} value={draft} onChange={event => { setDraft(event.target.value as ReceptionStatus); setError(''); }} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2">
          <option value="" disabled>選択してください</option>
          {Object.entries(RECEPTION_LABELS).map(([value, label]) => <option key={value} value={value} disabled={(value==='waitlisted'&&!waitlistEnabled&&participant.reception_status!=='waitlisted')||(participant.reception_status==='waitlisted'&&value==='pending')}>{label}</option>)}
        </select>
      </label>
      <p className="text-sm text-slate-600">定員が設定されている場合、席数が増える変更は保存時に空きを確認します。受付確認待ちも席として数えます。入金・出席・領収書はそのままで、メール送信・返金は行いません。</p>
      <p className="text-xs text-slate-600">キャンセル待ちからは、先頭候補を受付確定へ繰り上げます。キャンセル待ちへの登録は、このイベントで有効な場合に選べます。</p>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={saving || !draft} className="rounded-lg bg-sky-800 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{saving ? '保存中…' : '受付状態を保存'}</button>
        <button type="button" disabled={saving} onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-sm">変更せず閉じる</button>
      </div>
    </form>
  </dialog>;
}
