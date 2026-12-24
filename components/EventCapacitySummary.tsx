'use client';

import { useState } from 'react';
import { apiJson } from '@/lib/client-api';
import { receptionCapacitySummary, parseEventCapacity } from '@/types/event-capacity';
import type { ParticipantReception } from '@/types/participant-reception';

export default function EventCapacitySummary({ capacity, participants, eventId, onSaved }: { capacity: number | null; participants: Pick<ParticipantReception, 'reception_status'>[]; eventId: string; onSaved: (capacity: number | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const summary = receptionCapacitySummary(capacity, participants);
  const labels = { unconfigured: '定員未設定', available: '空きあり', full: '満席', over_capacity: '定員超過', needs_review: '受付状態の確認が必要' };
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true); setError('');
    try {
      const result = await apiJson(`/api/seminars/${eventId}/capacity`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ capacity: parseEventCapacity(draft === '' ? null : Number(draft)) }) });
      onSaved(result.capacity);
      setEditing(false);
    } catch (error) { setError(error instanceof Error ? error.message : '定員を保存できませんでした'); }
    finally { setSaving(false); }
  }
  return <section aria-label="定員・申込人数" className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-bold text-slate-800">定員・申込人数</h2>
      <button type="button" disabled={editing} onClick={() => { setDraft(capacity === null ? '' : String(capacity)); setError(''); setEditing(true); }} className="py-1 text-sm text-sky-700 underline disabled:opacity-50">定員を編集</button>
    </div>
    {editing && <form aria-label="定員だけを編集" onSubmit={save} className="space-y-3 rounded-lg border border-sky-200 bg-sky-50 p-3">
      <label className="block text-sm font-medium text-slate-700">イベント定員（人）
        <input aria-label="イベント定員（人）" type="number" min="0" max={Number.MAX_SAFE_INTEGER} step="1" value={draft} disabled={saving} onChange={event => { setDraft(event.target.value); setError(''); }} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 text-slate-800" />
      </label>
      <p className="text-xs text-slate-600">空欄は未設定、0は定員0人です。ほかのイベント情報は変更しません。</p>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={saving} className="rounded-lg bg-sky-800 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{saving ? '保存中…' : '定員を保存'}</button>
        <button type="button" disabled={saving} onClick={() => { setEditing(false); setError(''); }} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700">キャンセル</button>
      </div>
    </form>}
    <dl className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
      <div><dt className="text-sm text-slate-500">定員</dt><dd className="break-all text-lg font-bold">{capacity === null ? '未設定' : `${capacity.toLocaleString('ja-JP')}名`}</dd></div>
      <div><dt className="text-sm text-slate-500">申込人数（名簿登録数）</dt><dd className="break-all text-lg font-bold">{participants.length.toLocaleString('ja-JP')}名</dd></div>
      <div><dt className="text-sm text-slate-500">残席（参考）</dt><dd className="break-all text-lg font-bold">{capacity === null ? '未設定' : summary.remaining === null ? '要確認' : `${summary.remaining.toLocaleString('ja-JP')}名`}</dd></div>
    </dl>
    <p role="status" className={`font-bold ${summary.status === 'available' || summary.status === 'unconfigured' ? 'text-slate-700' : 'text-amber-800'}`}>{labels[summary.status]}</p>
    <p className="text-sm text-slate-700">残席の計算対象：{summary.counted.toLocaleString('ja-JP')}名（受付確定{summary.counts.confirmed.toLocaleString('ja-JP')}名＋確認待ちの仮確保{summary.counts.pending.toLocaleString('ja-JP')}名）</p>
    {summary.counts.unset > 0 && <p className="text-sm text-amber-800">受付状態が未設定の申込が{summary.counts.unset.toLocaleString('ja-JP')}名あります。状態を確認して保存するまで、残席数の表示を保留します。</p>}
    {summary.excess > 0 && <p className="text-sm text-amber-800">計算対象の申込だけで定員を{summary.excess.toLocaleString('ja-JP')}名超過しています。登録内容を確認してください。</p>}
    <p className="text-xs text-slate-600">受付確定と受付確認待ちを定員から差し引き、キャンセル・キャンセル待ちは除外します。入金・出席とは別に、複数日でも1申込として数えます。定員設定済みのイベントは、新規登録と席数が増える状態変更を保存時に確認します。キャンセル待ちは明示的に選んで登録し、自動で繰り上げません。Googleフォーム側の受付停止は後の段階です。</p>
  </section>;
}
