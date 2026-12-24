'use client';

import { useEffect, useState, useRef, use } from 'react';
import Link from 'next/link';
import ParticipantKanaFilter from '@/components/ParticipantKanaFilter';
import ParticipantKanaEditor from '@/components/ParticipantKanaEditor';
import ParticipantListExport from '@/components/ParticipantListExport';
import {filterParticipantKana,kanaSearchText,KANA_LABELS} from '@/types/participant-kana';
import type {KanaGroup} from '@/types/participant-kana';

import styles from './participants.module.css';
import ParticipantMailPanel from '@/components/ParticipantMailPanel';
import EventCapacitySummary from '@/components/EventCapacitySummary';
import ParticipantReceptionEditor from '@/components/ParticipantReceptionEditor';
import ParticipantReceptionSummary from '@/components/ParticipantReceptionSummary';
import ParticipantReceptionBadge, { receptionAppearance } from '@/components/ParticipantReceptionBadge';
import ParticipantWaitlistPanel from '@/components/ParticipantWaitlistPanel';
import type { InitialReception } from '@/types/participant-reception';
import { apiJson } from '@/lib/client-api';
import { paymentDifferenceLabel } from '@/lib/participant-balance';
import { PARTICIPANT_SORT_OPTIONS, parseParticipantSortPreference, sortParticipants, participantSortDescription, participantPaymentLabel as paymentLabel } from '@/lib/participant-sort';
import type { ParticipantSortPreference } from '@/lib/participant-sort';
import { RECEPTION_FILTER_OPTIONS, PAYMENT_FILTER_OPTIONS, ATTENDANCE_FILTER_OPTIONS, DEFAULT_PARTICIPANT_FILTERS, filterParticipants } from '@/lib/participant-filter';
import type { ParticipantFilters } from '@/lib/participant-filter';
import { Seminar } from '@/types/seminar';
import { Participant, ParticipantFields, ParticipantRole, PaymentMethod, PaymentStatus, ROLE_LABELS, PAYMENT_METHOD_LABELS, canIssueReceipt } from '@/types/participant';

type Props = { params: Promise<{ id: string }> };

const ROLES: ParticipantRole[] = ['dental_hygienist', 'dentist', 'other'];

function getFeeForRole(seminar: Seminar, role: ParticipantRole): number {
  if (role === 'dental_hygienist') return seminar.fee_dental_hygienist;
  if (role === 'dentist') return seminar.fee_dentist;
  return seminar.fee_other;
}

export default function ParticipantsPage({ params }: Props) {
  const { id } = use(params);
  const [seminar, setSeminar] = useState<Seminar | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [editTarget, setEditTarget] = useState<Participant | null>(null);
  const [receptionTarget, setReceptionTarget] = useState<Participant | null>(null);
  const [waitlistEnabled,setWaitlistEnabled]=useState(false);
  const [initialReception,setInitialReception]=useState<InitialReception>('pending');
  const [sortPreference,setSortPreference]=useState<ParticipantSortPreference>({field:'registered',direction:'asc'});
  const [filters,setFilters]=useState<ParticipantFilters>(DEFAULT_PARTICIPANT_FILTERS);
  const [search,setSearch]=useState('');
  const [kana,setKana]=useState<KanaGroup>('all'),[kanaTarget,setKanaTarget]=useState<Participant|null>(null);
  const [pageNumber,setPageNumber]=useState(1);
  const [pageSize,setPageSize]=useState(50);
  const [detailId,setDetailId]=useState<number|null>(null);
  const detailDialog=useRef<HTMLDialogElement>(null);
  const paymentFocus=useRef(false);
  const selectedParticipant=participants.find(p=>p.id===detailId)??null;
  useEffect(()=>{if(selectedParticipant&&!detailDialog.current?.open)detailDialog.current?.showModal();},[selectedParticipant]);


  const [form, setForm] = useState<ParticipantFields>({
    name: '', name_kana:'', receipt_name:'', role: 'dental_hygienist' as ParticipantRole,
    email: '', phone: '', payment_status: 'unpaid', payment_method: 'bank_transfer', paid_amount: null, amount_due: null,
    attended: false, receipt_number: '', notes: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (showForm && !dialogRef.current?.open) {
      dialogRef.current?.showModal();
      if(paymentFocus.current){
        const amount=dialogRef.current?.querySelector<HTMLInputElement>('[aria-label="確認した入金額（円）"]');
        amount?.focus();amount?.scrollIntoView({block:'center'});paymentFocus.current=false;
      }
    }
  }, [showForm]);

  useEffect(() => {
    const controller = new AbortController();
    const timeout=setTimeout(()=>{
      if(controller.signal.aborted)return;
      setError('参加者名簿の読み込みに時間がかかっています。接続を確認して「再読み込み」を押してください。');
      setLoading(false);controller.abort();
    },20000);
    Promise.all([
      apiJson(`/api/seminars/${id}`, { signal: controller.signal }),
      apiJson(`/api/seminars/${id}/participants`, { signal: controller.signal }),
    ]).then(([s, p]) => {
      if (controller.signal.aborted) return;
      let preference:ParticipantSortPreference={field:'registered',direction:'asc'};
      try {preference=parseParticipantSortPreference(JSON.parse(sessionStorage.getItem(`smile-participant-sort:${id}`)??'null'));}catch{/* View sorting still works if browser storage is unavailable. */}
      setSortPreference(preference);
      setFilters(DEFAULT_PARTICIPANT_FILTERS);setKana('all');setSearch('');setPageNumber(1);setDetailId(null);
      setSeminar(s); setParticipants(p); setLoading(false);
    }).catch((error) => { if (!controller.signal.aborted) { setError(error.message); setLoading(false); } }).finally(()=>clearTimeout(timeout));
    return () => {clearTimeout(timeout);controller.abort();};
  }, [id]);

  const openAdd = () => {
    setError('');
    setDetailId(null);paymentFocus.current=false;
    setEditTarget(null);
    setInitialReception('pending');
    setForm({ name: '', name_kana:'', receipt_name:'', role: 'dental_hygienist', email: '', phone: '', payment_status: 'unpaid', payment_method: 'bank_transfer', paid_amount: null, amount_due: null, attended: false, receipt_number: '', notes: '' });
    setShowForm(true);
  };

  const openEdit = (p: Participant, focusPayment=false) => {
    setDetailId(null);paymentFocus.current=focusPayment;
    setError('');
    setEditTarget(p);
    setForm({ name: p.name, name_kana:p.name_kana??'', receipt_name:p.receipt_name??'', role: p.role, email: p.email, phone: p.phone, payment_status: p.payment_status, payment_method: p.payment_method, paid_amount: p.paid_amount, amount_due: p.amount_due, attended: p.attended, receipt_number: p.receipt_number, notes: p.notes });
    setShowForm(true);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true); setError('');
    try {
      if (editTarget) {
        const updated = await apiJson(`/api/seminars/${id}/participants/${editTarget.id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({...form,expected_name_kana:editTarget.name_kana??''}),
        });
        setParticipants((prev) => prev.map((p) => p.id === updated.id ? updated : p));
      } else {
        const created = await apiJson(`/api/seminars/${id}/participants`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({...form,initial_reception:initialReception}),
        });
        setParticipants((prev) => [...prev, created]);
      }
      setShowForm(false);
    } catch (error) { setError(error instanceof Error ? error.message : '参加者を保存できませんでした'); }
    finally { setSaving(false); }
  };

  const togglePayment = async (p: Participant) => {
    if (!p.payment_confirmed_at || p.payment_status === 'unpaid') {
      openEdit(p,true);
      setForm(current => ({ ...current, payment_status: 'paid', paid_amount: p.paid_amount ?? getFeeForRole(seminar!, p.role) }));
      return;
    }
    if (!confirm(`「${p.name}」の入金確認を取り消しますか？`)) return;
    setBusy(true); setError('');
    try {
      const updated = await apiJson(`/api/seminars/${id}/participants/${p.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payment_status: 'unpaid' }),
      });
      setParticipants((prev) => prev.map((x) => x.id === updated.id ? updated : x));
    } catch (error) { setError(error instanceof Error ? error.message : '入金状況を更新できませんでした'); }
    finally { setBusy(false); }
  };

  const issueReceipt = async (p: Participant) => {
    if (!confirm(`「${p.name}」の銀行振込 ¥${p.paid_amount?.toLocaleString()} の領収書を発行しますか？発行後の入金情報・領収書番号は変更できません。`)) return;
    setBusy(true); setError('');
    try {
      const { receipt } = await apiJson(`/api/seminars/${id}/participants/${p.id}/receipt`, { method: 'POST' });
      setParticipants(prev => prev.map(x => x.id === p.id ? { ...x, issued_receipt_id: receipt.id, receipt_issued_at: receipt.issued_at, receipt_number: receipt.receipt_number } : x));
    } catch (error) { setError(error instanceof Error ? error.message : '領収書を発行できませんでした'); }
    finally { setBusy(false); }
  };
  const receiptMailAction = (p:Participant) => p.issued_receipt_id&&<Link href={`/seminars/${id}/participants/${p.id}/receipt-mail`} className={styles.secondaryButton}>領収書メールを確認</Link>;
  const receiptAction = (p: Participant) => p.issued_receipt_id
    ? <Link href={`/seminars/${id}/participants/${p.id}/receipt`} target="_blank" className={styles.receiptButton}>領収書</Link>
    : canIssueReceipt(p) ? <button disabled={busy} onClick={() => issueReceipt(p)} className={styles.receiptButton}>領収書を発行</button>
      : <span className={styles.hint}>銀行振込の入金確認後に発行</span>;

  const toggleAttended = async (p: Participant) => {
    setBusy(true); setError('');
    try {
      const updated = await apiJson(`/api/seminars/${id}/participants/${p.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attended: !p.attended }),
      });
      setParticipants((prev) => prev.map((x) => x.id === updated.id ? updated : x));
    } catch (error) { setError(error instanceof Error ? error.message : '出席状況を更新できませんでした'); }
    finally { setBusy(false); }
  };

  const handleDelete = async (p: Participant) => {
    if (!confirm(`「${p.name}」を削除しますか？`)) return;
    setBusy(true); setError('');
    try {
      await apiJson(`/api/seminars/${id}/participants/${p.id}`, { method: 'DELETE' });
      setParticipants((prev) => prev.filter((x) => x.id !== p.id));
    } catch (error) { setError(error instanceof Error ? error.message : '参加者を削除できませんでした'); }
    finally { setBusy(false); }
  };
  const changeSort=(preference:ParticipantSortPreference)=>{
    setSortPreference(preference);setPageNumber(1);
    try{sessionStorage.setItem(`smile-participant-sort:${id}`,JSON.stringify(preference));}catch{/* Storage failure does not affect sorting or participant data. */}
  };

  if (loading) return <div className="flex items-center justify-center h-64 text-slate-400">読み込み中...</div>;
  if (!seminar) return <div role="alert" className="space-y-3 py-16 text-center text-slate-600"><p>{error || 'セミナーが見つかりません'}</p><div className="flex flex-wrap justify-center gap-4"><button onClick={()=>window.location.reload()} className="text-sky-800 underline">再読み込み</button><a href={`/seminars/${id}`} className="text-sky-800 underline">イベントに戻る</a></div></div>;

  const paidCount = participants.filter((p) => p.payment_status === 'paid').length;
  const totalRevenue = participants
    .filter((p) => p.payment_status === 'paid')
    .reduce((sum, p) => sum + (p.paid_amount ?? 0), 0);

  const byRole = ROLES.map((role) => ({
    role, label: ROLE_LABELS[role],
    count: participants.filter((p) => p.role === role).length,
  }));
  const searchKey=kanaSearchText(search.trim());
  const displayedParticipants=sortParticipants(filterParticipantKana(filterParticipants(participants,filters),kana).filter(p=>!searchKey||[p.name,p.name_kana??'',p.email,p.phone].some(value=>kanaSearchText(value).includes(searchKey))),sortPreference);
  const pageCount=Math.max(1,Math.ceil(displayedParticipants.length/pageSize));
  const currentPage=Math.min(pageNumber,pageCount);
  const pageParticipants=displayedParticipants.slice((currentPage-1)*pageSize,currentPage*pageSize);
  const pageControls=<nav aria-label="参加者一覧のページ切り替え" className={styles.pagination}>
    <p aria-live="polite">{displayedParticipants.length ? `${((currentPage-1)*pageSize+1).toLocaleString()}〜${Math.min(currentPage*pageSize,displayedParticipants.length).toLocaleString()}名` : '0名'} ／ 該当{displayedParticipants.length.toLocaleString()}名</p>
    <div><button type="button" disabled={currentPage===1} onClick={()=>setPageNumber(currentPage-1)} className={styles.secondaryButton}>前のページ</button><span>{currentPage} / {pageCount}</span><button type="button" disabled={currentPage===pageCount} onClick={()=>setPageNumber(currentPage+1)} className={styles.secondaryButton}>次のページ</button></div>
  </nav>;
  const openDetails=(p:Participant)=>{setError('');setDetailId(p.id);};
  const quickReception=(p:Participant)=><button type="button" aria-label="受付状態を変更" title="受付状態を変更" disabled={busy} onClick={()=>setReceptionTarget(p)} className={styles.quickReception}><span data-reception-status><span className="sr-only">受付状態：</span><ParticipantReceptionBadge status={p.reception_status}/></span><span aria-hidden="true">⌄</span></button>;
  const quickPayment=(p:Participant)=><div className={styles.quickPayment}><span className={`${styles.badge} ${p.payment_status==='paid'?styles.paid:styles.unpaid}`}>{paymentLabel(p)}</span>{(!p.payment_confirmed_at||p.payment_status==='unpaid')&&!p.issued_receipt_id&&<button type="button" disabled={busy} onClick={()=>togglePayment(p)} className={styles.paymentButton}>入金登録</button>}{p.issued_receipt_id&&<Link href={`/seminars/${id}/participants/${p.id}/receipt`} target="_blank" className={styles.compactLink}>領収書</Link>}</div>;
  const quickAttendance=(p:Participant)=><button type="button" aria-label={p.attended?'出席を取り消す':'出席にする'} title={p.attended?'出席を取り消す':'出席にする'} disabled={busy} onClick={()=>toggleAttended(p)} className={`${styles.attendanceToggle} ${p.attended?styles.attended:styles.unconfirmed}`}>{p.attended?'出席':'未確認'}</button>;


  const finance = (p: Participant) => <div className={styles.finance}>
    <span className={`${styles.badge} ${p.payment_status === 'paid' ? styles.paid : styles.unpaid}`}>{paymentLabel(p)}</span>
    <div className={styles.moneyLine}><span>請求額：</span><strong>{p.amount_due === null ? '未設定' : `¥${p.amount_due.toLocaleString()}`}</strong></div>
    <div className={styles.moneyLine}><span>入金額：</span><strong>{p.paid_amount === null ? '未確認' : `¥${p.paid_amount.toLocaleString()}`}</strong></div>
    <p className={styles.difference}>{paymentDifferenceLabel(p)}</p>
    <p className={styles.hint}>参加費：¥{getFeeForRole(seminar, p.role).toLocaleString()}<br />支払方法：{p.payment_method ? PAYMENT_METHOD_LABELS[p.payment_method] : '未設定'}</p>
    {p.issued_receipt_id ? <p className={styles.hint}>領収書発行済み・入金情報は固定</p> : <button type="button" disabled={busy} onClick={() => togglePayment(p)} className={p.payment_status === 'paid' && p.payment_confirmed_at ? styles.secondaryButton : styles.paymentButton}>{p.payment_status === 'paid' && p.payment_confirmed_at ? '入金確認を取り消す' : '入金登録'}</button>}
  </div>;
  const attendance = (p: Participant) => <div className={styles.attendance}>
    <span className={`${styles.badge} ${p.attended ? styles.attended : styles.unconfirmed}`}>{p.attended ? '出席' : '未確認'}</span>
    <button type="button" disabled={busy} onClick={() => toggleAttended(p)} className={styles.secondaryButton}>{p.attended ? '出席を取り消す' : '出席にする'}</button>
  </div>;
  const actions = (p: Participant) => <div className={styles.actions}>
    <button type="button" disabled={busy} onClick={() => openEdit(p)} className={styles.secondaryButton}>編集</button>
    {receiptAction(p)}{receiptMailAction(p)}
    <p className={styles.receiptNumber}>領収書No.：{p.receipt_number || '—'}</p>
    <div className={styles.historyLinks}><Link href={`/seminars/${id}/participants/${p.id}/history`}>履歴</Link><Link href={`/seminars/${id}/participants/${p.id}/reception-history`}>受付履歴</Link></div>
    <div className={styles.deleteArea}><button type="button" disabled={busy} onClick={() => handleDelete(p)} className={styles.deleteButton}>削除</button></div>
  </div>;
  return (
    <div className={`${styles.page} space-y-6`}>
      {error && !showForm && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">{error}</p>}
      {/* ヘッダー */}
      <div className={styles.pageHeader}>
        <div className="min-w-0">
          <div className="text-sm text-slate-500 mb-1">
            <Link href={`/seminars/${id}`} className="break-words hover:text-sky-600">← {seminar.name}</Link>
          </div>
          <h1 className="text-2xl font-bold text-slate-800">参加者名簿</h1>
        </div>
        <div className={styles.headerActions}>
        <Link href={`/seminars/${id}/check-in`} className="ui-button ui-button-secondary">当日の受付モードを開く</Link>
        <button type="button" className="ui-button ui-button-secondary" onClick={() => { const section=document.getElementById('participant-list'); section?.focus({preventScroll:true}); section?.scrollIntoView({block:'start'}); }}>参加者一覧へ移動</button>
        <button
          disabled={busy} onClick={openAdd}
          className="ui-button ui-button-create"
        >
          ＋ 参加者を追加
        </button>
        </div>
      </div>

      {/* サマリー */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <StatCard label="参加者総数" value={`${participants.length}名`} />
        <StatCard label="入金済" value={`${paidCount}名`} accent="green" />
        <StatCard label="未入金" value={`${participants.length - paidCount}名`} accent={participants.length - paidCount > 0 ? 'red' : 'slate'} />
        <StatCard label="入金合計" value={`¥${totalRevenue.toLocaleString()}`} accent="sky" />
      </div>

      <section id="participant-list" tabIndex={-1} aria-labelledby="participant-list-heading" className={styles.listSection}>
      <div className={styles.listHeader}><div><h2 id="participant-list-heading">参加者の一覧</h2><p>簡易一覧で確認・操作し、詳しい情報は「詳細」から開けます。</p></div></div>
      <div className={styles.searchBar}>
        <label>氏名・メール・電話番号で検索<input type="search" aria-label="氏名・メール・電話番号で検索" value={search} onChange={event=>{setSearch(event.target.value);setPageNumber(1);}} placeholder="参加者を検索"/></label>
        {search&&<button type="button" onClick={()=>{setSearch('');setPageNumber(1);}} className={styles.secondaryButton}>検索をクリア</button>}
        <label>1ページの人数<select aria-label="1ページの人数" value={pageSize} onChange={event=>{setPageSize(Number(event.target.value));setPageNumber(1);}}><option value={25}>25名</option><option value={50}>50名</option><option value={100}>100名</option></select></label>
      </div>
      <div className={styles.viewControls}>
      <section aria-label="参加者の絞り込み" className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="font-bold text-slate-800">参加者の絞り込み</h2>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="min-w-0 text-sm font-medium text-slate-700">受付状態
            <select aria-label="受付状態で絞り込み" value={filters.reception} onChange={event=>{setFilters(current=>({...current,reception:event.target.value as ParticipantFilters['reception']}));setPageNumber(1);}} className="mt-1 block w-full min-w-0 rounded-lg border border-slate-300 bg-white p-2">
              {Object.entries(RECEPTION_FILTER_OPTIONS).map(([value,label])=><option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="min-w-0 text-sm font-medium text-slate-700">入金状態
            <select aria-label="入金状態で絞り込み" value={filters.payment} onChange={event=>{setFilters(current=>({...current,payment:event.target.value as ParticipantFilters['payment']}));setPageNumber(1);}} className="mt-1 block w-full min-w-0 rounded-lg border border-slate-300 bg-white p-2">
              {Object.entries(PAYMENT_FILTER_OPTIONS).map(([value,label])=><option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="min-w-0 text-sm font-medium text-slate-700">出席状況
            <select aria-label="出席状況で絞り込み" value={filters.attendance} onChange={event=>{setFilters(current=>({...current,attendance:event.target.value as ParticipantFilters['attendance']}));setPageNumber(1);}} className="mt-1 block w-full min-w-0 rounded-lg border border-slate-300 bg-white p-2">
              {Object.entries(ATTENDANCE_FILTER_OPTIONS).map(([value,label])=><option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" onClick={()=>{setFilters(DEFAULT_PARTICIPANT_FILTERS);setPageNumber(1);}} className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700">絞り込みを解除</button>
          <p aria-live="polite" className="text-sm font-semibold text-slate-700">該当：{displayedParticipants.length}名 ／ 名簿全体：{participants.length}名</p>
        </div>
        <p className="text-xs text-slate-600">検索と選んだ条件すべてに当てはまる参加者を表示します。人数集計・残席・入金合計・キャンセル待ち管理は名簿全体が対象です。</p>
      </section>
      <section aria-label="参加者一覧の並べ替え" className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="font-bold text-slate-800">参加者一覧の並べ替え</h2>
        <div className="grid min-w-0 grid-cols-1 items-end gap-3 sm:grid-cols-3">
          <label className="min-w-0 text-sm font-medium text-slate-700">並べ替え項目
            <select aria-label="並べ替え項目" value={sortPreference.field} onChange={event=>changeSort({...sortPreference,field:event.target.value as ParticipantSortPreference['field']})} className="mt-1 block w-full min-w-0 rounded-lg border border-slate-300 bg-white p-2">
              {Object.entries(PARTICIPANT_SORT_OPTIONS).map(([value,label])=><option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="min-w-0 text-sm font-medium text-slate-700">並びの向き
            <select aria-label="並びの向き" value={sortPreference.direction} onChange={event=>changeSort({...sortPreference,direction:event.target.value as ParticipantSortPreference['direction']})} className="mt-1 block w-full min-w-0 rounded-lg border border-slate-300 bg-white p-2">
              <option value="asc">通常の順</option><option value="desc">逆の順</option>
            </select>
          </label>
          <button type="button" onClick={()=>changeSort({field:'registered',direction:'asc'})} className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700">登録順に戻す</button>
        </div>
        <p aria-live="polite" className="break-words text-sm text-slate-700">{participantSortDescription(sortPreference)}</p>
        <p className="text-xs text-slate-600">同じ状態の中では登録順を保ちます。この操作は参加者一覧の表示順だけを変え、人数・残席・キャンセル待ちの繰り上げ順はそのままです。</p>
      </section>
      </div>
      <ParticipantKanaFilter value={kana} onChange={value=>{setKana(value);setPageNumber(1);}}/>
      <ParticipantListExport eventId={id} source="roster" all={displayedParticipants} current={pageParticipants} caption={`読み：${KANA_LABELS[kana]}／検索：${search||'なし'}／受付：${RECEPTION_FILTER_OPTIONS[filters.reception]}／入金：${PAYMENT_FILTER_OPTIONS[filters.payment]}／出席：${ATTENDANCE_FILTER_OPTIONS[filters.attendance]}／${participantSortDescription(sortPreference)}`}/>
      {/* 一覧テーブル */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {participants.length === 0 ? (
          <div className="p-12 text-center text-slate-400">参加者がまだいません</div>
        ) : displayedParticipants.length === 0 ? (
          <div className="p-12 text-center text-slate-600">条件に一致する参加者はいません</div>
        ) : (
          <>
          {pageControls}
          <div className={styles.cards} aria-label="参加者カード一覧">
            {pageParticipants.map(p=><article key={p.id} data-reception={p.reception_status??'unset'} className={`${styles.compactCard} border-l-4 ${receptionAppearance[p.reception_status??'unset'].accent}`}>
              <div className={styles.compactIdentity}><div><h3 className={styles.participantName}>{p.name}</h3>{p.name_kana&&<p className="text-xs text-slate-600">{p.name_kana}</p>}</div><button type="button" onClick={()=>openDetails(p)} className={styles.secondaryButton}>詳細</button></div>
              <div className={styles.compactStates}><div><span className={styles.miniLabel}>受付</span>{quickReception(p)}</div><div><span className={styles.miniLabel}>出席</span>{quickAttendance(p)}</div></div>
              <div className={styles.compactPayment}><span className={styles.miniLabel}>入金</span>{quickPayment(p)}</div>
            </article>)}
          </div>
          <div className={styles.desktop}>
            <table aria-label="参加者名簿一覧" className={`${styles.table} ${styles.compactTable}`}>
              <colgroup><col style={{width:'28%'}}/><col style={{width:'24%'}}/><col style={{width:'27%'}}/><col style={{width:'12%'}}/><col style={{width:'9%'}}/></colgroup>
              <thead><tr><th scope="col">氏名</th><th scope="col">受付状態</th><th scope="col">入金</th><th scope="col">出席</th><th scope="col">詳細</th></tr></thead>
              <tbody>{pageParticipants.map(p=><tr key={p.id} data-reception={p.reception_status??'unset'}>
                <td><div className={styles.compactName} title={p.name}>{p.name}</div>{p.name_kana&&<p className="text-xs text-slate-600">{p.name_kana}</p>}</td><td>{quickReception(p)}</td><td>{quickPayment(p)}</td><td>{quickAttendance(p)}</td><td><button type="button" onClick={()=>openDetails(p)} className={styles.detailButton}>詳細</button></td>
              </tr>)}</tbody>
            </table>
          </div>
          {pageControls}
          </>
        )}
      </div>

      </section>
      <section aria-label="定員・受付集計・キャンセル待ち管理" className="space-y-4">      <EventCapacitySummary capacity={seminar.capacity} participants={participants} eventId={id} onSaved={capacity => setSeminar(current => current ? { ...current, capacity } : current)} />
      <ParticipantReceptionSummary participants={participants} />
      <ParticipantWaitlistPanel eventId={id} revision={JSON.stringify(participants.map(p=>[p.id,p.name,p.reception_status,p.reception_revision]))} onEnabled={setWaitlistEnabled} onReceptionSaved={(participantId,state)=>setParticipants(current=>current.map(p=>p.id===participantId?{...p,...state}:p))} />
</section>
      <details className={styles.help}><summary>入金・領収書の操作について</summary><div className="mt-3 space-y-2">      <p className={styles.hint}>「入金登録」から実際の入金額を確認して保存します。保存後に「領収書を発行」でPDFを準備できます。発行後は「詳細」の「領収書メールを確認」で宛先・本文・添付を確認して送信します。保存だけでは領収書メールを送りません。入金合計は確認済み金額の合計です。</p>
      <p className={styles.hint}>差額は請求額と確認済み入金額の比較です。金額が未設定・未確認の場合は判定を保留します。入金状況や領収書の金額は自動変更しません。</p>
</div></details>
      <ParticipantMailPanel key={seminar.id} event={seminar} revision={JSON.stringify(participants.map(p=>[p.id,p.name,p.role,p.payment_status,p.paid_amount,p.receipt_name,p.email,p.receipt_issued_at]))}/>
      <details className={styles.help}><summary>職種別内訳</summary><div className="mt-3">
        <div className="flex gap-6">
          {byRole.map(({ role, label, count }) => (
            <div key={role} className="text-center">
              <div className="text-lg font-bold text-slate-800">{count}</div>
              <div className="text-xs text-slate-500">{label}</div>
            </div>
          ))}
        </div>
      </div></details>

      {selectedParticipant&&<dialog ref={detailDialog} aria-labelledby="participant-detail-title" onClose={()=>setDetailId(null)} onCancel={event=>{if(busy)event.preventDefault();}} className="m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-3xl overflow-y-auto rounded-2xl border-0 bg-white p-0 backdrop:bg-black/40">
        <div className={styles.detailHeader}><div><h2 id="participant-detail-title">参加者の詳細</h2><p>{selectedParticipant.name}</p></div><button type="button" disabled={busy} onClick={()=>detailDialog.current?.close()} className={styles.secondaryButton}>詳細を閉じる</button></div>
        <div className={styles.detailBody}>
          <div className={styles.detailIdentity}><p>{ROLE_LABELS[selectedParticipant.role]}</p><p data-reception-status>受付状態：<ParticipantReceptionBadge status={selectedParticipant.reception_status}/></p><button type="button" disabled={busy} onClick={()=>{setDetailId(null);setReceptionTarget(selectedParticipant);}} className={styles.secondaryButton}>受付状態を変更</button><p>{selectedParticipant.email||'メールアドレス未設定'}</p><p>{selectedParticipant.phone||'電話番号未設定'}</p></div>
          <div className={styles.cardSections}><section aria-label="請求・入金"><h3>請求・入金</h3>{finance(selectedParticipant)}</section><section aria-label="出席状況"><h3>出席状況</h3>{attendance(selectedParticipant)}</section></div>
          <p className={styles.hint}>領収書宛名（発行時の記録）：{selectedParticipant.receipt_name||selectedParticipant.name}</p>
          {selectedParticipant.notes&&<p className={styles.notes}>メモ：{selectedParticipant.notes}</p>}
          {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">{error}</p>}
          <div className="flex flex-wrap items-center gap-3"><p>読み方：{selectedParticipant.name_kana||'未登録'}</p><button type="button" onClick={()=>{setKanaTarget(selectedParticipant);setDetailId(null);}} className={styles.secondaryButton}>読み方を登録・編集</button></div>
          {actions(selectedParticipant)}
        </div>
      </dialog>}
      {kanaTarget&&<ParticipantKanaEditor eventId={id} person={kanaTarget} onClose={()=>setKanaTarget(null)} onSaved={name_kana=>setParticipants(current=>current.map(p=>p.id===kanaTarget.id?{...p,name_kana}:p))}/>}
      {/* 登録・編集モーダル */}
      {receptionTarget && <ParticipantReceptionEditor key={receptionTarget.id} eventId={id} participant={receptionTarget} waitlistEnabled={waitlistEnabled} onClose={() => setReceptionTarget(null)} onSaved={state => { setParticipants(current => current.map(p => p.id === receptionTarget.id ? { ...p, ...state } : p)); setReceptionTarget(null); }} />}
      {showForm && (
        <dialog ref={dialogRef} aria-labelledby="participant-form-title" onClose={() => { setShowForm(false); setError(''); }} onCancel={(event) => { if (saving) event.preventDefault(); }} className="m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-2xl overflow-y-auto rounded-2xl border-0 p-0 backdrop:bg-black/40">
          <div className="bg-white rounded-2xl w-full shadow-xl">
            <div className="p-6 border-b border-sky-200 bg-sky-50">
              <h2 id="participant-form-title" className="font-bold text-slate-800">{editTarget ? '参加者を編集' : '参加者を追加'}</h2>
            </div>
            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
              <fieldset className={styles.formSection}><legend>01 参加者の情報</legend><div className={styles.formFields}>              {!editTarget&&<label className="block text-sm font-medium text-slate-700">登録先
                <select aria-label="登録先" value={initialReception} onChange={event=>setInitialReception(event.target.value as InitialReception)} className={input}>
                  <option value="pending">通常の申込（受付確認待ち）</option>
                  <option value="waitlisted" disabled={!waitlistEnabled}>キャンセル待ち{!waitlistEnabled?'（このイベントでは無効）':''}</option>
                </select>
              </label>}
              <div>
                <label htmlFor="participant-name" className="block text-sm font-medium text-slate-700 mb-1">氏名 <span className="text-red-500">*</span></label>
                <input
                  type="text"
                  id="participant-name"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  required
                  placeholder="例：山田 花子"
                  className={input}
                />
              </div>
                <div><label htmlFor="participant-kana" className="mb-1 block text-sm font-medium">読み方（任意）</label><input id="participant-kana" maxLength={200} value={form.name_kana??''} onChange={e=>setForm({...form,name_kana:e.target.value})} placeholder="例：やまだ はなこ" className={input}/><p className="mt-1 text-xs text-slate-600">ひらがな・カタカナで入力します。読み未登録のままでも保存できます。</p></div>
                <div>
                  <label htmlFor="participant-role" className="block text-sm font-medium text-slate-700 mb-1">職種</label>
                  <select
                    id="participant-role"
                    value={form.role}
                    onChange={(e) => setForm({ ...form, role: e.target.value as ParticipantRole })}
                    className={input}
                  >
                    {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                  </select>
                </div>
              <div>
                <label htmlFor="participant-email" className="block text-sm font-medium text-slate-700 mb-1">メールアドレス</label>
                <input id="participant-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="example@example.com" className={input} />
              </div>
              <div>
                <label htmlFor="participant-phone" className="block text-sm font-medium text-slate-700 mb-1">電話番号</label>
                <input id="participant-phone" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="090-0000-0000" className={input} />
              </div>
</div></fieldset>
              <fieldset className={styles.formSection}><legend>02 請求・入金と領収書</legend><p className={`${styles.hint} mb-3`}>入金保存だけでは領収書メールを送りません。領収書を発行後、宛先・本文・PDFを個別に確認して送信します。</p><div className={styles.formFields}>                <div>
                  <label htmlFor="participant-payment" className="block text-sm font-medium text-slate-700 mb-1">入金状況</label>
                  <select
                    id="participant-payment"
                    disabled={!!editTarget?.issued_receipt_id}
                    value={form.payment_status}
                    onChange={(e) => setForm({ ...form, payment_status: e.target.value as PaymentStatus, paid_amount: e.target.value === 'paid' ? form.paid_amount ?? getFeeForRole(seminar, form.role) : null })}
                    className={input}
                  >
                    <option value="unpaid">未入金</option>
                    <option value="paid">入金済</option>
                  </select>
                </div>
              <label className="block text-sm font-medium text-slate-700">支払方法
                <select aria-label="支払方法" disabled={!!editTarget?.issued_receipt_id} value={form.payment_method ?? ''} onChange={e => setForm({ ...form, payment_method: e.target.value ? e.target.value as PaymentMethod : null })} className={input}>
                  <option value="">未設定</option>{Object.entries(PAYMENT_METHOD_LABELS).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="block text-sm font-medium text-slate-700">請求額（円）
                <input aria-label="請求額（円）" type="number" min="0" step="1" value={form.amount_due ?? ''} onChange={e => setForm({ ...form, amount_due: e.target.value === '' ? null : Number(e.target.value) })} className={input} />
                <span className="mt-1 block text-xs text-slate-500">空欄は未設定、0は0円です。実際の入金額とは別に保存し、領収書には確認した入金額を使用します。</span>
              </label>
              {form.payment_status === 'paid' && <label className="block text-sm font-medium text-slate-700">確認した入金額（円）
                <input aria-label="確認した入金額（円）" type="number" min="0" step="1" required disabled={!!editTarget?.issued_receipt_id} value={form.paid_amount ?? ''} onChange={e => setForm({ ...form, paid_amount: e.target.value === '' ? null : Number(e.target.value) })} className={input} />
                <span className="mt-1 block text-xs text-slate-500">実際の入金額を確認して保存してください。銀行振込は保存後に領収書を発行できます。</span>
              </label>}
              <label className="block text-sm font-medium">領収書宛名<input aria-label="領収書宛名" maxLength={200} readOnly={!!editTarget?.issued_receipt_id} value={form.receipt_name} onChange={e=>setForm({...form,receipt_name:e.target.value})} className="mt-1 block w-full rounded-lg border p-2"/><span className="text-xs text-slate-600">未入力の場合は参加者の氏名を使用します。</span></label>
              {editTarget?.issued_receipt_id && <p className="text-sm text-slate-500">領収書発行済みの入金情報・領収書番号は変更できません。宛名の訂正は領収書画面の「宛名を編集」から行います。この欄には発行時の宛名を保持します。</p>}
              <div>
                <label htmlFor="participant-receipt" className="block text-sm font-medium text-slate-700 mb-1">領収書No.</label>
                <input id="participant-receipt" type="text" disabled={!!editTarget?.issued_receipt_id} value={form.receipt_number} onChange={(e) => setForm({ ...form, receipt_number: e.target.value })} placeholder="例：2024-001" className={input} />
              </div>
</div></fieldset>
              <fieldset className={styles.formSection}><legend>03 出席・メモ</legend><div className={styles.formFields}>              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="attended"
                  checked={form.attended}
                  onChange={(e) => setForm({ ...form, attended: e.target.checked })}
                  className="w-4 h-4 rounded"
                />
                <label htmlFor="attended" className="text-sm text-slate-700">出席済み</label>
              </div>
              <div>
                <label htmlFor="participant-notes" className="block text-sm font-medium text-slate-700 mb-1">メモ</label>
                <textarea id="participant-notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} className={input} />
              </div>
</div></fieldset>
              <div className={styles.formFooter}>
                <button type="button" disabled={saving} onClick={() => setShowForm(false)} className="ui-button ui-button-secondary">
                  キャンセル
                </button>
                <button type="submit" disabled={saving} className={styles.paymentButton}>
                  {saving ? '保存中...' : '保存'}
                </button>
              </div>
            </form>
          </div>
        </dialog>
      )}
    </div>
  );
}

function StatCard({ label, value, accent = 'slate' }: { label: string; value: string; accent?: string }) {
  const colors: Record<string, string> = {
    slate: 'text-slate-800',
    green: 'text-green-700',
    red: 'text-red-600',
    sky: 'text-sky-700',
  };
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4">
      <div className="text-xs text-slate-500 mb-1">{label}</div>
      <div className={`text-xl font-bold ${colors[accent] ?? colors.slate}`}>{value}</div>
    </div>
  );
}

const input = 'w-full border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-400 focus:border-transparent';
