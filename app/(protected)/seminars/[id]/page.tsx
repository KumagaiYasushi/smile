'use client';
import {eventSpeakers,SPEAKER_ROLES} from '@/types/speaker';

import { useEffect, useState, use } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import styles from './overview.module.css';
import { Seminar, CHECKLIST_ITEMS, EVENT_TYPE_LABELS, deliveryMethodLabel } from '@/types/seminar';
import { eventDeliveryLabel,eventMethodForDate } from '@/types/event-options';
import { eventAttendanceText,eventFeeText } from '@/lib/event-presentation';
import {eventSessionName,eventSessionDateText} from '@/types/event-session';
import { formatEventDate, OCCURRENCE_LABELS } from '@/types/event-schedule';
import SocialGatheringDetails from '@/components/SocialGatheringDetails';
import {EventWeatherProvider, EventWeatherPanel} from '@/components/EventWeather';


function formatCurrency(n: number) {
  return n === 0 ? '—' : `¥${n.toLocaleString()}`;
}

type Props = { params: Promise<{ id: string }> };

export default function SeminarDetailPage(props: Props) {return <EventWeatherProvider><SeminarDetailContent {...props}/></EventWeatherProvider>;}
function SeminarDetailContent({ params }: Props) {
  const { id } = use(params);
  const router = useRouter();
  const [seminar, setSeminar] = useState<Seminar | null>(null);
  const [loading, setLoading] = useState(true);
  const [snsCopied, setSnsCopied] = useState(false);
  const [editingSns, setEditingSns] = useState(false);
  const [snsText, setSnsText] = useState('');
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    fetch(`/api/seminars/${id}`)
      .then((r) => r.json())
      .then((data) => {
        setSeminar(data);
        setSnsText(data.sns_announcement ?? '');
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [id]);

  const toggleChecklist = async (key: keyof Seminar) => {
    if (!seminar) return;
    const updated = { ...seminar, [key]: !seminar[key] };
    setSeminar(updated);
    await fetch(`/api/seminars/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [key]: !seminar[key] }),
    });
  };

  const generateSns = () => {
    if (!seminar) return;
    const dateLines = [...seminar.dates].sort().map(date => eventSessionDateText(seminar,date)).join('\n');

    const text = [
      `【${seminar.name}】`,
      '',
      seminar.content ? `${seminar.content}\n` : '',
      '📅 日程',
      dateLines || '（未定）',
      '',
      eventAttendanceText(seminar),
      seminar.lecturer_name ? `👨‍⚕️ 講師\n${seminar.lecturer_name}\n` : '',
      `💴 参加費\n${eventFeeText(seminar)}\n`,
      seminar.target_participants ? `🎯 対象\n${seminar.target_participants}\n` : '',
      '#歯周基本治療研究会 #歯周病 #セミナー #歯科',
    ]
      .filter(Boolean)
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');

    setSnsText(text);
    setEditingSns(true);
  };

  const saveSns = async () => {
    await fetch(`/api/seminars/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sns_announcement: snsText }),
    });
    if (seminar) setSeminar({ ...seminar, sns_announcement: snsText });
    setEditingSns(false);
  };

  const copySns = async () => {
    await navigator.clipboard.writeText(snsText || seminar?.sns_announcement || '');
    setSnsCopied(true);
    setTimeout(() => setSnsCopied(false), 2000);
  };

  const handleDelete = async () => {
    if (!confirm(`「${seminar?.name}」を削除しますか？この操作は取り消せません。`)) return;
    setDeleting(true);
    await fetch(`/api/seminars/${id}`, { method: 'DELETE' });
    router.push('/');
  };

  if (loading) return <div className="flex items-center justify-center h-64 text-slate-400">読み込み中...</div>;
  if (!seminar) return <div className="text-center py-16 text-slate-500">セミナーが見つかりません</div>;

  const checklistDone = CHECKLIST_ITEMS.filter((item) => seminar[item.key]).length;
  const checklistTotal = CHECKLIST_ITEMS.length;

  const jumpTo=(target:string)=>{const section=document.getElementById(target);section?.focus({preventScroll:true});section?.scrollIntoView({block:'start'});};
  return (
    <div className={`${styles.page} space-y-6`}>
      {/* ヘッダー */}
      <div className={styles.header}>
        <div>
          <div className="text-sm text-slate-500 mb-1">
            <Link href="/" className="hover:text-sky-600">← 一覧に戻る</Link>
          </div>
          <h1 className="text-2xl font-bold text-slate-800">{seminar.name}</h1>
        </div>
        <div className={styles.headerActions}>
          <Link href={`/seminars/${id}/participants`} className={styles.primaryButton}>参加者名簿を開く</Link>
          <Link
            href={`/seminars/${id}/edit`}
            className="ui-button ui-button-secondary"
          >
            編集
          </Link>

        </div>
      </div>

      <nav aria-label="概要の項目へ移動" className={styles.jumps}>
        <button type="button" onClick={()=>jumpTo('overview-basics')}>基本情報</button><button type="button" onClick={()=>jumpTo('overview-fees')}>参加費・会場</button><button type="button" onClick={()=>jumpTo('overview-sns')}>SNS案内文</button><button type="button" onClick={()=>jumpTo('overview-checklist')}>進行チェック</button>
      </nav>
      <EventWeatherPanel event={seminar}/>

      <div className={styles.columns}>
        {/* 左カラム：基本情報 */}
        <div className={styles.infoColumn}>
          {/* 基本情報カード */}
          <Card title="基本情報" id="overview-basics">
            <dl className="space-y-3">
              <Row label="イベント種別">{EVENT_TYPE_LABELS[seminar.event_type]}</Row>
              <Row label="イベント定員">{seminar.capacity === null ? '未設定' : `${seminar.capacity.toLocaleString('ja-JP')}名`}<Link href={`/seminars/${id}/participants`} className="ml-3 text-sm text-sky-700 underline">申込人数・残席を確認</Link></Row>
              <Row label="開催方法">{eventDeliveryLabel(seminar)}</Row>
              <Row label="開催回数">{seminar.occurrence_type ? OCCURRENCE_LABELS[seminar.occurrence_type] : '未設定'}</Row>
              <Row label="日程">
                {seminar.dates.length === 0 ? (
                  <span className="text-slate-400">未設定</span>
                ) : (
                  <ul className="space-y-1">
                    {[...seminar.dates].sort().map((d, i) => (
                      <li key={i} className="text-slate-700">{seminar.occurrence_type==='MULTIPLE'&&<span className="mr-2 font-medium">{eventSessionName(seminar,d)}</span>}<span>{formatEventDate(d, seminar.event_times)}</span>{seminar.occurrence_type==='MULTIPLE'&&<span className="ml-2 text-sm text-slate-500">{deliveryMethodLabel(eventMethodForDate(seminar,d))}</span>}</li>
                    ))}
                  </ul>
                )}
              </Row>
              {seminar.content && (
                <Row label="内容">
                  <p className="text-slate-700 whitespace-pre-wrap">{seminar.content}</p>
                </Row>
              )}
              <Row label="外部講師">{seminar.external_lecturer.status==='YES'?<>{seminar.external_lecturer.name}<br/>{seminar.external_lecturer.facility||'勤務施設未設定'}</>:seminar.external_lecturer.status==='NO'?'なし':'未設定'}</Row>
              <Row label="演者・テーマ">{eventSpeakers(seminar).map((p,i)=><div key={i} className="whitespace-pre-wrap">{p.date&&<span className="mr-2 text-sm text-sky-800">{p.date}</span>}{p.name}（{SPEAKER_ROLES[p.role]}）{p.facility&&` / ${p.facility}`}<br/>{p.theme||'テーマ未設定'}</div>)}</Row>
              {seminar.speakers==null&&<Row label="講師">{seminar.lecturer_name || <span className="text-slate-400">未設定</span>}{seminar.lecturer_role && <span className="ml-2 text-sm text-slate-500">（{seminar.lecturer_role === 'EXTERNAL_LECTURER' ? '外部講師' : '研究会講師'}）</span>}</Row>}
            </dl>
          </Card>

          {/* 参加費カード */}
          <Card title={seminar.occurrence_type==='MULTIPLE'?'参加費・対象（複数回合計）':'参加費・対象'} id="overview-fees">
            <dl className="space-y-3">
              <Row label="歯科衛生士">{formatCurrency(seminar.fee_dental_hygienist)}</Row>
              <Row label="歯科医師">{formatCurrency(seminar.fee_dentist)}</Row>
              <Row label="その他">{formatCurrency(seminar.fee_other)}</Row>
              {seminar.occurrence_type==='MULTIPLE'&&<Row label="単回金額（再受講用）"><div className="space-y-1">{([['dental_hygienist','歯科衛生士'],['dentist','歯科医師'],['other','その他']] as const).map(([role,label])=><p key={role}>{label}：{seminar.repeat_fees[role]===null?'未設定':`¥${seminar.repeat_fees[role]!.toLocaleString()}／回`}</p>)}</div></Row>}
              <Row label="参加対象">{seminar.target_participants || <span className="text-slate-400">未設定</span>}</Row>
            </dl>
          </Card>

          {/* 会場カード */}
          <Card title="会場" id="overview-venue">
            {seminar.delivery_method === 'ONLINE' && <p className="text-sm text-slate-500 mb-3">内部記録です。オンライン開催の案内文には掲載しません。</p>}
            <dl className="space-y-3">
              <Row label="会場">{seminar.venue || <span className="text-slate-400">未設定</span>}</Row>
              <Row label="会場費">{formatCurrency(seminar.venue_fee)}</Row>
              {seminar.venue_id && <Row label="会場台帳"><Link href="/venues" className="text-sky-800 underline">登録 #{seminar.venue_id}・台帳を開く</Link></Row>}
            </dl>
          </Card>

          <Card title="外部講師への支払い設定">
            {eventSpeakers(seminar).filter(p=>p.role==='EXTERNAL_LECTURER').map((p,i)=><section key={i} className="mb-4 space-y-2"><h3 className="font-bold">{p.date&&`${p.date} ／ `}{p.name}</h3><dl className="space-y-2"><Row label="お車代">{p.payment?.travel==null?'未定':formatCurrency(p.payment.travel)}</Row><Row label="謝礼">{p.payment?.honorarium==null?'未定':formatCurrency(p.payment.honorarium)}</Row></dl></section>)}
            {!eventSpeakers(seminar).some(p=>p.role==='EXTERNAL_LECTURER')&&<p className="text-sm text-slate-500">外部講師の登録はありません。</p>}
          </Card>
          <Card title="懇親会">
            <SocialGatheringDetails value={seminar.social_gathering}/>
          </Card>

          {/* SNS案内文カード */}
          <Card title="SNS 案内文" id="overview-sns">
            <p className={styles.help}>案内文を作成・保存・コピーする場所です。SNSへの投稿は行いません。</p>
            <div className="space-y-3">
              {editingSns ? (
                <>
                  <textarea
                    value={snsText}
                    onChange={(e) => setSnsText(e.target.value)}
                    rows={10}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-400 resize-y"
                  />
                  <div className={styles.buttonRow}>
                    <button
                      onClick={saveSns}
                      className="px-4 py-2 bg-sky-700 text-white rounded-lg text-sm font-bold hover:bg-sky-600 transition-colors"
                    >
                      保存
                    </button>
                    <button
                      onClick={() => { setEditingSns(false); setSnsText(seminar.sns_announcement); }}
                      className="px-4 py-2 border border-slate-300 text-slate-600 rounded-lg text-sm hover:bg-slate-50 transition-colors"
                    >
                      キャンセル
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {seminar.sns_announcement ? (
                    <pre className="text-sm text-slate-700 whitespace-pre-wrap bg-slate-50 rounded-lg p-3 font-sans leading-relaxed">
                      {seminar.sns_announcement}
                    </pre>
                  ) : (
                    <p className="text-sm text-slate-400">まだ案内文がありません</p>
                  )}
                  <div className={styles.buttonRow}>
                    <button
                      onClick={generateSns}
                      className="px-4 py-2 bg-sky-700 text-white rounded-lg text-sm font-bold hover:bg-sky-600 transition-colors"
                    >
                      自動生成
                    </button>
                    {seminar.sns_announcement && (
                      <>
                        <button
                          onClick={() => { setSnsText(seminar.sns_announcement); setEditingSns(true); }}
                          className="px-4 py-2 border border-slate-300 text-slate-600 rounded-lg text-sm hover:bg-slate-50 transition-colors"
                        >
                          編集
                        </button>
                        <button
                          onClick={copySns}
                          className="px-4 py-2 border border-slate-300 text-slate-600 rounded-lg text-sm hover:bg-slate-50 transition-colors"
                        >
                          {snsCopied ? '✓ コピー済み' : 'コピー'}
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </Card>

          {seminar.notes && (
            <Card title="メモ" id="overview-notes">
              <p className="text-sm text-slate-700 whitespace-pre-wrap">{seminar.notes}</p>
            </Card>
          )}
        </div>

        {/* 右カラム：チェックリスト */}
        <div>
          <Card title="進行チェックリスト" id="overview-checklist">
            <p className={styles.help}>準備状況の手動記録です。チェック操作によるメール送信はありません。</p>
            <div className="mb-4">
              <div className="flex justify-between text-sm text-slate-500 mb-2">
                <span>完了</span>
                <span className="font-bold text-slate-700">{checklistDone} / {checklistTotal}</span>
              </div>
              <div className="w-full bg-slate-200 rounded-full h-3">
                <div
                  className={`h-3 rounded-full transition-all ${checklistDone === checklistTotal ? 'bg-green-500' : 'bg-sky-500'}`}
                  style={{ width: `${(checklistDone / checklistTotal) * 100}%` }}
                />
              </div>
              {checklistDone === checklistTotal && (
                <p className="text-xs text-green-600 font-bold mt-2 text-center">✓ すべて完了！</p>
              )}
            </div>

            <ul className={styles.checklist}>
              {CHECKLIST_ITEMS.map((item) => {
                const checked = Boolean(seminar[item.key]);
                return (
                  <li key={item.key}>
                    <button
                      aria-pressed={checked}
                      onClick={() => toggleChecklist(item.key)}
                      className={`w-full flex items-center gap-3 p-3 rounded-lg border transition-all text-left ${
                        checked
                          ? 'bg-green-50 border-green-200 text-green-800'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <span className={`w-5 h-5 rounded flex items-center justify-center text-sm font-bold flex-shrink-0 ${
                        checked ? 'bg-green-500 text-white' : 'border-2 border-slate-300'
                      }`}>
                        {checked && '✓'}
                      </span>
                      <span className={`text-sm font-medium ${checked ? 'line-through opacity-70' : ''}`}>
                        {item.label}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </Card>

          {/* 更新日時 */}
          <div className="mt-4 text-xs text-slate-400 text-center">
            最終更新: {new Date(seminar.updated_at).toLocaleString('ja-JP')}
          </div>
        </div>
      </div>
      <section aria-label="イベントの削除" className={styles.deleteArea}><div><h2>イベントの削除</h2><p>イベントと関連する記録を削除する操作です。</p></div>          <button
            onClick={handleDelete}
            disabled={deleting}
            className={styles.deleteButton}
          >
            削除
          </button></section>
    </div>
  );
}

function Card({ title, children, id }: { title: string; children: React.ReactNode; id?:string }) {
  return (
    <div id={id} tabIndex={-1} className={styles.card}>
      <h2 className="font-bold text-slate-700 text-base mb-4 pb-2 border-b border-slate-100">{title}</h2>
      {children}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={styles.row}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
