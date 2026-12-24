'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiJson } from '@/lib/client-api';
import { FEEDBACK_KINDS, FEEDBACK_KIND_LABELS, FEEDBACK_STATUSES, FEEDBACK_STATUS_LABELS } from '@/types/feedback';
import type { FeedbackItem, FeedbackKind, FeedbackList } from '@/types/feedback';
import styles from './feedback.module.css';

export const feedbackTime = (value: string) => new Date(value).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false });
export default function FeedbackBoard({ initial, email }: { initial: FeedbackList; email: string }) {
  const router = useRouter(), request = useRef<AbortController | null>(null);
  const [data, setData] = useState(initial), [kind, setKind] = useState(''), [status, setStatus] = useState('');
  const [loading, setLoading] = useState(false), [posting, setPosting] = useState(false), [error, setError] = useState(''), [postError, setPostError] = useState('');
  const [draft, setDraft] = useState({ kind: 'improvement' as FeedbackKind, title: '', body: '', screen: '' });
  useEffect(() => () => request.current?.abort(), []);
  async function load(nextKind = kind, nextStatus = status, more = false) {
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setLoading(true); setError('');
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const params = new URLSearchParams(); if (nextKind) params.set('kind', nextKind); if (nextStatus) params.set('status', nextStatus);
      if (more && data.next_cursor) params.set('before', String(data.next_cursor));
      const result: FeedbackList = await apiJson('/api/feedback?' + params.toString(), { signal: controller.signal });
      if (!controller.signal.aborted) setData(current => more ? { ...result, items: [...current.items, ...result.items] } : result);
    } catch (caught) { if (request.current === controller) setError(controller.signal.aborted ? '読み込みに時間がかかっています。もう一度、一覧を更新してください。' : caught instanceof Error ? caught.message : '一覧を取得できませんでした。'); }
    finally { clearTimeout(timer); if (request.current === controller) setLoading(false); }
  }
  async function post(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (posting) return; setPosting(true); setPostError('');
    try {
      const result: FeedbackItem = await apiJson('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft) });
      router.push('/feedback/' + result.id);
    } catch (caught) { setPostError(caught instanceof Error ? caught.message : '投稿を保存できませんでした。'); }
    finally { setPosting(false); }
  }
  return <div className={styles.page}>
    <header className={styles.hero}><span className={styles.eyebrow}>メンバー共通</span><h1>改善リスト</h1><p>使っていて気づいたことを、ひとことから。改善案・不具合・質問をみんなで共有します。</p></header>
    <details open className={styles.composer}><summary>＋ 改善案・不具合を投稿する</summary>
      <form onSubmit={post} className={styles.form}>
        <div className={styles.formRow}><label>種類<select aria-label="投稿の種類" value={draft.kind} disabled={posting} onChange={event => setDraft({ ...draft, kind: event.target.value as FeedbackKind })}>{FEEDBACK_KINDS.map(value => <option key={value} value={value}>{FEEDBACK_KIND_LABELS[value]}</option>)}</select></label>
          <label>対象の画面（任意）<input value={draft.screen} maxLength={120} disabled={posting} placeholder="例：参加者一覧" onChange={event => setDraft({ ...draft, screen: event.target.value })} /></label></div>
        <label>ひとことで<input value={draft.title} maxLength={120} required disabled={posting} placeholder="例：名前の一部で参加者を探したい" onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label>気づいたこと<textarea value={draft.body} rows={4} maxLength={4000} required disabled={posting} placeholder="どの画面で、何をしたときに困ったか／どうなると便利か。短いメモでも大丈夫です。" onChange={event => setDraft({ ...draft, body: event.target.value })} /></label>
        <p className={styles.hint}>投稿者：{email}。投稿とコメントは参加メンバー全員に表示されます。</p>
        {postError && <p role="alert" className={styles.error}>{postError}</p>}
        <div><button className={styles.primary} disabled={posting}>{posting ? '保存中…' : '投稿する'}</button></div>
      </form>
    </details>
    <section aria-labelledby="feedback-list-heading" className={styles.listSection}>
      <div className={styles.sectionHeading}><div><h2 id="feedback-list-heading">みんなの改善リスト</h2><p className={styles.hint}>新しい順・日時は日本時間。表示を更新すると、ほかのメンバーの投稿も確認できます。</p></div><button type="button" className={styles.button} disabled={loading} onClick={() => load()}>{loading ? '読み込み中…' : '一覧を更新'}</button></div>
      <div className={styles.filters}>
        <label>種類で絞り込み<select aria-label="種類で絞り込み" value={kind} disabled={loading} onChange={event => { setKind(event.target.value); void load(event.target.value, status); }}><option value="">すべての種類</option>{FEEDBACK_KINDS.map(value => <option key={value} value={value}>{FEEDBACK_KIND_LABELS[value]}</option>)}</select></label>
        <label>対応状況で絞り込み<select aria-label="対応状況で絞り込み" value={status} disabled={loading} onChange={event => { setStatus(event.target.value); void load(kind, event.target.value); }}><option value="">すべての対応状況</option>{FEEDBACK_STATUSES.map(value => <option key={value} value={value}>{FEEDBACK_STATUS_LABELS[value]}</option>)}</select></label>
      </div>
      {error && <p role="alert" className={styles.error}>{error} 一覧は前回取得した内容です。</p>}
      <p className={styles.hint} aria-live="polite">表示 {data.items.length}件 ／ 全{data.total}件</p>
      {!data.items.length && <div className={styles.empty}>{kind || status ? 'この条件の投稿はありません。' : 'まだ投稿はありません。上のフォームから、気づいたことを自由に投稿してください。'}</div>}
      <div className={styles.cards}>{data.items.map(item => <article key={item.id} className={styles.card}>
        <div className={styles.badges}><span className={styles.badge} data-kind={item.kind}>{FEEDBACK_KIND_LABELS[item.kind]}</span><span className={styles.badge} data-status={item.status}>{FEEDBACK_STATUS_LABELS[item.status]}</span><span className={styles.number}>#{item.id}</span></div>
        <h3><Link href={'/feedback/' + item.id}>{item.title}</Link></h3>
        <p className={styles.preview}>{item.body}</p>
        {item.screen && <p className={styles.hint}>対象の画面：{item.screen}</p>}
        <div className={styles.cardBottom}><span className={styles.hint}>{item.author_email}<br /><time dateTime={item.created_at}>{feedbackTime(item.created_at)}</time></span><Link className={styles.openLink} href={'/feedback/' + item.id}>内容・コメントを見る{item.comment_count > 0 ? `（${item.comment_count}）` : ''}</Link></div>
      </article>)}</div>
      {data.next_cursor && <button type="button" className={styles.button} disabled={loading} onClick={() => load(kind, status, true)}>もっと見る</button>}
    </section>
  </div>;
}
