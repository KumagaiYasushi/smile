'use client';
import { useState } from 'react';
import Link from 'next/link';
import { apiJson } from '@/lib/client-api';
import { FEEDBACK_KIND_LABELS, FEEDBACK_STATUSES, FEEDBACK_STATUS_LABELS } from '@/types/feedback';
import type { FeedbackDetail } from '@/types/feedback';
import { feedbackTime } from './FeedbackBoard';
import styles from './feedback.module.css';

export default function FeedbackThread({ initial, email }: { initial: FeedbackDetail; email: string }) {
  const [data, setData] = useState(initial), [body, setBody] = useState(''), [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState(''), [message, setMessage] = useState('');
  const item = data.item;
  async function refresh(older = false) {
    if (pending) return; setPending(older ? 'older' : 'refresh'); setError(''); setMessage('');
    try {
      const result: FeedbackDetail = await apiJson('/api/feedback/' + item.id + (older && data.next_activity_cursor ? '?before=' + data.next_activity_cursor : ''));
      setData(current => older ? { ...result, activity: [...result.activity, ...current.activity] } : result);
    } catch (caught) { setError(caught instanceof Error ? caught.message : '最新の内容を取得できませんでした。'); }
    finally { setPending(null); }
  }
  async function status(value: string) {
    if (pending) return; setPending('status'); setError(''); setMessage('');
    try {
      const result: FeedbackDetail = await apiJson('/api/feedback/' + item.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: value, revision: item.revision }) });
      setData(result); setMessage('対応状況を保存しました。');
    } catch (caught) { setError(caught instanceof Error ? caught.message : '対応状況を保存できませんでした。'); }
    finally { setPending(null); }
  }
  async function comment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (pending) return; const form = event.currentTarget; setPending('comment'); setError(''); setMessage('');
    try {
      const result: FeedbackDetail = await apiJson('/api/feedback/' + item.id + '/comments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) });
      form.reset(); setData(result); setBody(''); setMessage('コメントを投稿しました。');
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'コメントを保存できませんでした。'); }
    finally { setPending(null); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(window.location.href); setMessage('この投稿のリンクをコピーしました。'); }
    catch { setMessage('アドレスバーに表示されているURLをコピーしてください。'); }
  }
  return <div className={styles.page}>
    <div className={styles.sectionHeading}><Link className={styles.back} href="/feedback">← 改善リストへ</Link><button type="button" className={styles.button} onClick={copy}>リンクをコピー</button></div>
    <article className={styles.thread}>
      <div className={styles.badges}><span className={styles.badge} data-kind={item.kind}>{FEEDBACK_KIND_LABELS[item.kind]}</span><span className={styles.badge} data-status={item.status}>{FEEDBACK_STATUS_LABELS[item.status]}</span><span className={styles.number}>#{item.id}</span></div>
      <h1>{item.title}</h1>
      <p className={styles.hint}>投稿者：{item.author_email}<br /><time dateTime={item.created_at}>{feedbackTime(item.created_at)}</time>（日本時間）</p>
      {item.screen && <p className={styles.screen}>対象の画面：{item.screen}</p>}
      <p className={styles.body}>{item.body}</p>
    </article>
    <section className={styles.panel} aria-labelledby="feedback-status-heading"><div className={styles.sectionHeading}><div><h2 id="feedback-status-heading">対応状況</h2><p className={styles.hint}>メンバー全員で更新できます。選ぶと保存され、下の履歴に残ります。</p></div><button type="button" className={styles.button} disabled={!!pending} onClick={() => refresh()}>{pending === 'refresh' ? '読み込み中…' : '最新を確認'}</button></div>
      <label className={styles.statusSelect}>対応状況を変更<select aria-label="対応状況を変更" value={item.status} disabled={!!pending} onChange={event => status(event.target.value)}>{FEEDBACK_STATUSES.map(value => <option key={value} value={value}>{FEEDBACK_STATUS_LABELS[value]}</option>)}</select></label>
    </section>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {message && <p role="status" className={styles.success}>{message}</p>}
    <section className={styles.panel} aria-labelledby="feedback-comments-heading"><h2 id="feedback-comments-heading">コメント・対応の履歴</h2>
      {data.next_activity_cursor && <button type="button" className={styles.button} disabled={!!pending} onClick={() => refresh(true)}>以前の履歴も見る</button>}
      {!data.activity.length && <p className={styles.hint}>まだコメントや対応状況の変更はありません。</p>}
      <ol className={styles.activity}>{data.activity.map(entry => <li key={entry.id} className={entry.kind === 'status' ? styles.statusEntry : styles.comment}>
        <p className={styles.hint}>{entry.author_email} ／ <time dateTime={entry.created_at}>{feedbackTime(entry.created_at)}</time></p>
        {entry.kind === 'status' && entry.from_status && entry.to_status ? <p>対応状況を「{FEEDBACK_STATUS_LABELS[entry.from_status]}」から「{FEEDBACK_STATUS_LABELS[entry.to_status]}」へ変更しました。</p> : <p className={styles.body}>{entry.body}</p>}
      </li>)}</ol>
      <form onSubmit={comment} className={styles.form}><label>コメントを書く<textarea value={body} rows={3} maxLength={2000} required disabled={!!pending} placeholder="補足や、試して分かったことをどうぞ。" onChange={event => setBody(event.target.value)} /></label><p className={styles.hint}>投稿者：{email}</p><div><button className={styles.primary} disabled={!!pending}>{pending === 'comment' ? '保存中…' : 'コメントを投稿'}</button></div></form>
    </section>
  </div>;
}
