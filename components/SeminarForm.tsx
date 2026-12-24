'use client';

import {useStableEditorScroll} from '@/components/useStableEditorScroll';
import SpeakerFields from '@/components/SpeakerFields';
import {eventSpeakers} from '@/types/speaker';
import { useState, useId, useRef, isValidElement, cloneElement } from 'react';
import {flagFieldError,clearFieldError} from '@/components/FormValidationFeedback';
import { useRouter } from 'next/navigation';
import { parseEventCapacity } from '@/types/event-capacity';
import { Seminar, SeminarSubmission, EventType, EVENT_TYPE_LABELS, DeliveryMethod, DELIVERY_METHOD_LABELS } from '@/types/seminar';
import Link from 'next/link';
import { emptySocialGathering, parseSocialGathering } from '@/types/social-gathering';
import type { SocialGathering } from '@/types/social-gathering';
import SocialGatheringEditor from '@/components/SocialGatheringEditor';
import {AUDIENCE_LABELS,allAudienceRoles,audienceFromLegacy,audienceText,parseAudienceRoles} from '@/types/audience';
import type {AudienceRole} from '@/types/audience';
import {useEventRoles} from '@/components/useEventRoles';
import EventRoleFields from '@/components/EventRoleFields';
import MeetingFields from '@/components/MeetingFields';
import {useMeetingDraft} from '@/components/useMeetingDraft';
import VenuePicker from '@/components/VenuePicker';
import { emptyRepeatFees, parseRepeatFees,parseSessionMethods } from '@/types/event-options';
import type { SessionMethods } from '@/types/event-options';
import StaffRosterBoard from '@/components/StaffRosterBoard';
import RegistrationLunchFields from '@/components/RegistrationLunchFields';
import {useEventRegistration} from '@/components/useEventRegistration';
import type {ExternalSelection} from '@/types/external-lecturer';
import EventTimesEditor from '@/components/EventTimesEditor';
import { OCCURRENCE_LABELS, validateOccurrences, parseEventTimes } from '@/types/event-schedule';
import type { OccurrenceType, EventTimes } from '@/types/event-schedule';

const FORM_SECTIONS=[
  {title:'基本情報',label:'基本情報',description:'イベント名・開催日・開催方法・内容'},
  {title:'演者・テーマ',label:'演者・テーマ',description:'登壇する講師とテーマを登録'},
  {title:'イベント当日の出欠',label:'当日の出欠',description:'講師・サポートの参加予定を確認'},
  {title:'役割担当',label:'役割担当',description:'準備と当日の担当者を設定'},
  {title:'打ち合わせ',label:'打ち合わせ',description:'日時・開催方法・参加者を設定'},
  {title:'参加費',label:'参加費',description:'職種別の金額・再受講料金・参加対象'},
  {title:'会場',label:'会場',description:'会場台帳から選択、所在地と費用を確認'},
  {title:'昼食の手配',label:'昼食の手配',description:'開催日ごとの昼食と手配内容'},
  {title:'懇親会',label:'懇親会',description:'開催内容・会費・出欠予定'},
  {title:'メモ',label:'メモ',description:'運営に必要な補足を記入'},
];

type Props = {
  initial?: Partial<Seminar>;
  onSubmit: (data: SeminarSubmission) => Promise<void>;
  submitLabel: string;
};

export default function SeminarForm({ initial, onSubmit, submitLabel }: Props) {
  const [speakers,setSpeakers]=useState(()=>eventSpeakers(initial??{}));
  const stableScroll=useStableEditorScroll();
  const [roleDate,setRoleDate]=useState(initial?.dates?.[0]??'');
  const router = useRouter();
  const formRef=useRef<HTMLFormElement>(null);
  const formId=useId();
  function jumpTo(event:React.MouseEvent<HTMLAnchorElement>,title?:string){
    event.preventDefault();
    const target=title?Array.from(formRef.current?.querySelectorAll<HTMLDetailsElement>('[data-form-section]')??[]).find(section=>section.dataset.formSection===title):formRef.current?.querySelector<HTMLElement>('[data-save-actions]');
    if(!target)return;
    if(target instanceof HTMLDetailsElement)target.open=true;
    const focus=target instanceof HTMLDetailsElement?target.querySelector('summary'):target;
    focus?.focus({preventScroll:true});
    target.scrollIntoView({block:'start',behavior:'auto'});
  }
  const registration=useEventRegistration(initial?.id);
  const meetings=useMeetingDraft(initial?.id);
  const roles=useEventRoles(initial?.id);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [name, setName] = useState(initial?.name ?? '');
  const [capacity, setCapacity] = useState(initial?.capacity == null ? '' : String(initial.capacity));
  const [eventType, setEventType] = useState<EventType>(initial?.event_type ?? 'SEMINAR');
  const deliveryMethod=initial?.delivery_method??undefined;
  const guest=speakers.find(p=>p.role==='EXTERNAL_LECTURER');
  const external:ExternalSelection=guest?{status:'YES',id:guest.id,name:guest.name,facility:guest.facility}:{status:'NO',id:null,name:'',facility:''};
  const [dates, setDates] = useState<string[]>(initial?.dates ?? ['']);
  const [occurrence, setOccurrence] = useState<OccurrenceType | ''>(initial?.occurrence_type ?? '');
  const [eventTimes, setEventTimes] = useState<EventTimes>(initial?.event_times ?? {});
  const [sessionMethods,setSessionMethods]=useState<SessionMethods>(initial ? {...Object.fromEntries((initial.dates??[]).filter(()=>initial.delivery_method).map(date=>[date,initial.delivery_method!])),...initial.session_delivery_methods} : {});
  const [repeatFees,setRepeatFees]=useState<Record<'dental_hygienist'|'dentist'|'other',string>>(()=>Object.fromEntries(Object.entries(initial?.repeat_fees??emptyRepeatFees()).map(([role,fee])=>[role,fee===null?'':String(fee)])) as Record<'dental_hygienist'|'dentist'|'other',string>);
  const lecturerRole=initial?.lecturer_role??'';
  const validDates = [...new Set(dates.filter(Boolean))];
  const allOnline = validDates.length ? validDates.every(date=>sessionMethods[date]==='ONLINE') : deliveryMethod==='ONLINE';
  const [content, setContent] = useState(initial?.content ?? '');
  const lecturerName=initial?.lecturer_name??'';
  const assistants=initial?.assistant_members??[];
  const [feeDH, setFeeDH] = useState(String(initial?.fee_dental_hygienist ?? ''));
  const [feeDr, setFeeDr] = useState(String(initial?.fee_dentist ?? ''));
  const [feeOther, setFeeOther] = useState(String(initial?.fee_other ?? ''));
  const [audienceRoles,setAudienceRoles]=useState<AudienceRole[]>(()=>initial?.audience_roles??audienceFromLegacy(initial?.target_participants??'')??allAudienceRoles());
  const [audienceChanged,setAudienceChanged]=useState(false);
  const keepLegacyAudience=!!initial?.target_participants&&!initial.audience_roles&&!audienceFromLegacy(initial.target_participants)&&!audienceChanged;
  const [venue, setVenue] = useState(initial?.venue ?? '');
  const [venueId, setVenueId] = useState<number | null>(initial?.venue_id ?? null);
  const [venueFee, setVenueFee] = useState(String(initial?.venue_fee ?? ''));
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [social, setSocial] = useState<SocialGathering>(() => initial?.social_gathering ?? emptySocialGathering());

  const updateDate = (i: number, value: string) => {
    const next = [...dates];
    next[i] = value;
    setDates(next);
  };
  const addDate = () => setDates([...dates, '']);
  const removeDate = (i: number) => setDates(dates.filter((_, idx) => idx !== i));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const form=e.currentTarget as HTMLFormElement;
    form.querySelectorAll<HTMLElement>('[data-custom-validation],fieldset[data-validation-error]').forEach(clearFieldError);
    if(!name.trim())flagFieldError(form.querySelector('[data-event-name]'),'セミナー名を入力してください。');
    const dateFields=[...form.querySelectorAll<HTMLInputElement>('[data-event-date]')];
    for(const field of dateFields)if(field.value&&dateFields.filter(p=>p.value===field.value).length>1)flagFieldError(field,'開催日が重複しています。別の日付を指定してください。');
    if(occurrence==='SINGLE'&&validDates.length>1)flagFieldError(form.querySelector('[data-occurrence]'),'単回では開催日を1日にしてください。複数日なら複数回を選択してください。');
    for(const [date,time] of Object.entries(eventTimes))if(validDates.includes(date)&&time.end&&time.start&&time.end<time.start)flagFieldError(form.querySelector(`[aria-label="${date}の終了時刻"]`),'終了時刻は開始時刻以降にしてください。');
    const audienceInvalid=!keepLegacyAudience&&audienceRoles.length===0;
    if(audienceInvalid)flagFieldError(form.querySelector('[data-audience]'),'主な参加対象を1つ以上選択してください。');
    if(!form.checkValidity()||audienceInvalid) {
      const invalid=form.querySelector<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input:invalid,select:invalid,textarea:invalid');
      const label=invalid?.getAttribute('aria-label')??invalid?.labels?.[0]?.textContent?.trim()??'入力項目';
      setError(`「${label}」を確認してください。${invalid?.validity.valueMissing?'入力または選択してください。':'入力形式・金額・時刻の範囲を確認してください。'}`);
      if(audienceInvalid&&!invalid)setError('主な参加対象を1つ以上選択してください。');
      invalid?.focus();invalid?.reportValidity();
      return;
    }
    if (!name.trim()) {
      setError('セミナー名は必須です');
      return;
    }
    setSaving(true);
    setError('');
    try {
      let gathering:SocialGathering;
      try{gathering=parseSocialGathering(social);}catch(error){flagFieldError(form.querySelector('[data-social]'),error instanceof Error?error.message:'懇親会の入力内容を確認してください。');throw error;}
      validateOccurrences(occurrence, validDates);
      const methods=parseSessionMethods(Object.fromEntries(validDates.map(date=>[date,sessionMethods[date]])),validDates);
      const repeat=parseRepeatFees(Object.fromEntries(Object.entries(repeatFees).map(([role,fee])=>[role,fee===''?null:Number(fee)])));
      const times = parseEventTimes(Object.fromEntries(Object.entries(eventTimes).filter(([date]) => validDates.includes(date))), validDates);
      const roleChanges=roles.payload(validDates);
      await onSubmit({
        registration: {...(registration.payload(validDates)??{schedule:[...validDates].sort(),attendance:[],lunch:[]}),meetings:meetings.payload(),...(roleChanges?{roles:roleChanges}: {})},
        speakers,
        event_type: eventType,
        delivery_method: methods[validDates[0]]??deliveryMethod,
        external_lecturer: external,
        occurrence_type: occurrence as OccurrenceType,
        session_delivery_methods: methods,
        repeat_fees: repeat,
        event_times: times,
        lecturer_role: lecturerRole==='EXTERNAL_LECTURER'?null:lecturerRole ? lecturerRole as 'EXTERNAL_LECTURER' | 'SOCIETY_LECTURER' : null,
        social_gathering: gathering,
        name: name.trim(),
        capacity: parseEventCapacity(capacity === '' ? null : Number(capacity)),
        dates: dates.filter((d) => d.trim()),
        content,
        lecturer_name: lecturerRole==='EXTERNAL_LECTURER'?'':lecturerName,
        assistant_members: assistants.filter((a) => a.trim()),
        fee_dental_hygienist: Number(feeDH) || 0,
        fee_dentist: Number(feeDr) || 0,
        fee_other: Number(feeOther) || 0,
        ...(keepLegacyAudience?{target_participants:initial!.target_participants!}:{audience_roles:parseAudienceRoles(audienceRoles),target_participants:audienceText(audienceRoles)}),
        venue,
        venue_id: venueId,
        venue_fee: Number(venueFee) || 0,
        sns_announcement: initial?.sns_announcement ?? '',
        lecturer_invitation_sent: initial?.lecturer_invitation_sent ?? false,
        photo_received: initial?.photo_received ?? false,
        abstract_300_requested: initial?.abstract_300_requested ?? false,
        abstract_800_requested: initial?.abstract_800_requested ?? false,
        receipt_issued: initial?.receipt_issued ?? false,
        notes,
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : '保存に失敗しました');
      setSaving(false);
    }
  };

  return (
    <form ref={formRef} data-stable-editor data-event-editor {...stableScroll} noValidate onSubmit={handleSubmit} className="space-y-4">
      <section aria-label="入力項目の案内" className="rounded-2xl border border-sky-200 bg-sky-50 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h2 className="font-bold text-sky-950">入力する項目</h2><p className="mt-1 text-sm text-slate-600">基本情報から入力し、必要な項目を開いて設定してください。</p></div>
          <a href={`#${formId}-save`} onClick={event=>jumpTo(event)} className="ui-button ui-button-secondary text-sm">保存操作へ移動 ↓</a>
        </div>
        <nav aria-label="入力項目へ移動" className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">{FORM_SECTIONS.map((section,index)=><a key={section.title} href={`#${formId}-section-${index}`} onClick={event=>jumpTo(event,section.title)} className="flex min-h-11 min-w-0 items-center gap-2 rounded-xl border border-sky-200 bg-white px-3 py-2 text-sm font-medium text-sky-900 hover:bg-cyan-50"><span aria-hidden="true" className="text-xs font-bold text-teal-700">{String(index+1).padStart(2,'0')}</span><span>{section.label}</span></a>)}</nav>
        <p className="mt-3 text-xs text-slate-600">必須の表示がある項目を入力してください。追加した講師など、選択内容によって入力が必要になる項目もあります。</p>
      </section>
      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">
          {error}
        </div>
      )}

      <Section formId={formId} title="基本情報">
        <div>
          <label htmlFor="event-type" className="block text-sm font-medium text-slate-700 mb-1.5">イベント種別</label>
          <select id="event-type" value={eventType} onChange={(e) => setEventType(e.target.value as EventType)} className={inputClass}>
            {Object.entries(EVENT_TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </div>
        <Field label="セミナー名" required>
          <input
            type="text"
            required
            data-event-name
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例：歯周基本治療セミナー 第1回"
            className={inputClass}
          />
        </Field>

        <Field label="イベント定員（人）">
          <input aria-label="イベント定員（人）" type="number" min="0" max={Number.MAX_SAFE_INTEGER} step="1" value={capacity} onChange={e => setCapacity(e.target.value)} className={inputClass} />
          <p className="mt-1 text-xs text-slate-500">空欄は未設定、0は定員0人です。会場の収容人数とは別に保存します。</p>
        </Field>
        <Field label="開催回数" required>
          <select required data-occurrence value={occurrence} onChange={e => setOccurrence(e.target.value as OccurrenceType | '')} className={inputClass}>
            <option value="" disabled>選択してください</option>
            {Object.entries(OCCURRENCE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <p className="text-xs text-slate-500">単回は1日、複数回は開催日を追加できます。日程未定でも開催回数は選択してください。</p>
        <Field label="日程">
          {initial?.id ? <div className="space-y-2 text-sm">
            <p>{validDates.join('、') || '日程未定'}</p>
            <Link href={`/seminars/${initial.id}/reschedule`} className="text-sky-800 underline">開催日変更でプレビューする</Link>
          </div> : <div className="space-y-2">
            {dates.map((d, i) => (
              <div key={i} className="flex gap-2 items-center">
                <input
                  data-event-date type="date"
                  aria-label={`開催日 ${i + 1}`}
                  value={d}
                  onChange={(e) => updateDate(i, e.target.value)}
                  className={`${inputClass} flex-1`}
                />
                {dates.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeDate(i)}
                    className="text-slate-400 hover:text-red-500 transition-colors text-lg leading-none px-1"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            {occurrence === 'MULTIPLE' && <button
              type="button"
              onClick={addDate}
              className="text-sm text-sky-600 hover:text-sky-800 font-medium"
            >
              ＋ 日程を追加
            </button>}
          </div>}
        </Field>
        {validDates.length>0&&<fieldset className="space-y-3"><legend className="mb-2 font-medium">{occurrence==='MULTIPLE'?'各回の開催方法':'開催日の開催方法'}</legend>
          <p className="text-xs text-slate-500">開催日ごとに選択してください。日程未定の場合は、開催方法も後から設定できます。</p>
          {validDates.map(date=><label key={date} className="block text-sm">{date}の開催方法<select aria-label={`${date}の開催方法`} required value={sessionMethods[date]??''} onChange={e=>setSessionMethods({...sessionMethods,[date]:e.target.value as DeliveryMethod})} className={inputClass}><option value="">選択してください</option>{Object.entries(DELIVERY_METHOD_LABELS).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>)}
        </fieldset>}
        <EventTimesEditor dates={validDates} value={eventTimes} onChange={setEventTimes} />

        <Field label="セミナー内容">
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={4}
            placeholder="セミナーの内容・目的など"
            className={textareaClass}
          />
        </Field>
      </Section>

      <Section formId={formId} title="演者・テーマ"><SpeakerFields value={speakers} onChange={setSpeakers} dates={validDates} multiple={occurrence==='MULTIPLE'}/></Section>

      <Section formId={formId} title="イベント当日の出欠">
        {registration.loading&&<p className="text-sm text-slate-500">出欠・昼食を読み込み中…</p>}
        {registration.error&&<p role="alert" className="text-sm text-red-700">{registration.error}</p>}
        {!registration.loading&&<button type="button" disabled={saving} onClick={registration.reload} className="text-sm text-sky-800 underline">出欠・昼食を再取得</button>}
        {registration.roster&&<StaffRosterBoard speakers={speakers} date={roleDate} onDateChange={setRoleDate} eventId={initial?.id?String(initial.id):undefined} roster={{...registration.roster,dates:validDates}} disabled={saving||registration.loading||meetings.loading||roles.loading} filter="ALL" onDraftChange={(row,date,response)=>{registration.setResponse(row,date,response);if(registration.roster)roles.removeAbsentDayAssignees({...registration.roster,dates:validDates,rows:registration.roster.rows.map(p=>p.member_id===row.member_id?{...p,responses:{...p.responses,[date]:response}}:p)});}}/>}
      </Section>

      <Section formId={formId} title="役割担当">
        {roles.loading&&<p className="text-sm text-slate-500">担当・名簿を読み込み中…</p>}
        {roles.error&&<p role="alert" className="text-sm text-red-700">{roles.error}</p>}
        <button type="button" disabled={saving||roles.loading} onClick={roles.reload} className="text-sm text-sky-800 underline">担当・名簿を再取得</button>
        <EventRoleFields date={roleDate} onDateChange={setRoleDate} data={roles.data} attendance={registration.roster?{...registration.roster,dates:validDates}:undefined} disabled={saving||roles.loading||registration.loading||!!roles.error||!!registration.error} onToggle={roles.toggle}/>
      </Section>

      <Section formId={formId} title="打ち合わせ">
        {!initial?.id&&<p className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm font-medium text-sky-950">打ち合わせ日程調整はイベントの登録後に設定してください。</p>}
        {meetings.error&&<p role="alert" className="text-red-700">{meetings.error}</p>}
        {meetings.loading?<p>打ち合わせを読み込み中…</p>:<button type="button" onClick={meetings.reload} disabled={saving} className="text-sm text-sky-800 underline">打ち合わせを再取得</button>}
        <MeetingFields plans={meetings.plans} members={meetings.members} disabled={saving||meetings.loading||!!meetings.error} onAdd={meetings.add} onChange={meetings.update} onRemove={meetings.remove}/>
      </Section>

      <Section formId={formId} title="参加費">
        {occurrence==='MULTIPLE'&&<h3 className="font-medium">複数回合計金額</h3>}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="歯科衛生士（円）">
            <input
              type="number"
              value={feeDH}
              onChange={(e) => setFeeDH(e.target.value)}
              min={0}
              step={1}
              placeholder="0"
              className={inputClass}
            />
          </Field>
          <Field label="歯科医師（円）">
            <input
              type="number"
              value={feeDr}
              onChange={(e) => setFeeDr(e.target.value)}
              min={0}
              step={1}
              placeholder="0"
              className={inputClass}
            />
          </Field>
          <Field label="その他（円）">
            <input
              type="number"
              value={feeOther}
              onChange={(e) => setFeeOther(e.target.value)}
              min={0}
              step={1}
              placeholder="0"
              className={inputClass}
            />
          </Field>
        </div>

        {occurrence==='MULTIPLE'&&<fieldset className="space-y-3"><legend className="mb-2 font-medium">単回金額（再受講用）</legend><p className="text-xs text-slate-500">1回あたりの金額です。空欄は未設定、0円は無料です。</p><div className="grid gap-4 sm:grid-cols-3">{([['dental_hygienist','歯科衛生士'],['dentist','歯科医師'],['other','その他']] as const).map(([role,label])=><label key={role} className="block text-sm">{label}・再受講1回（円）<input aria-label={`${label}・再受講1回（円）`} type="number" min="0" step="1" value={repeatFees[role]} onChange={e=>setRepeatFees({...repeatFees,[role]:e.target.value})} className={inputClass}/></label>)}</div></fieldset>}
        <fieldset data-audience className="space-y-2"><legend className="text-sm font-medium">主な参加対象（複数選択可）</legend><div className="flex flex-wrap gap-4">{Object.entries(AUDIENCE_LABELS).map(([role,label])=><label key={role} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={audienceRoles.includes(role as AudienceRole)} onChange={e=>{setAudienceChanged(true);setAudienceRoles(current=>e.target.checked?[...current,role as AudienceRole]:current.filter(r=>r!==role));}}/>{label}</label>)}</div>
          {keepLegacyAudience&&<p className="text-xs text-slate-500">以前の参加対象：{initial?.target_participants}。選択を変更するまで以前の記録を保持します。</p>}
        </fieldset>
      </Section>

      <Section formId={formId} title="会場">
        {allOnline && <p className="text-sm text-slate-500">配信拠点などの内部記録に使用できます。オンライン開催の案内文には会場を掲載しません。</p>}
        <VenuePicker value={venueId} onSelect={(id, location) => { setVenueId(id); if (location !== undefined) setVenue(location); }} onReferenceFee={fee => setVenueFee(String(fee))} />
        <Field label="会場名・住所">
          <input
            type="text"
            value={venue}
            onChange={(e) => setVenue(e.target.value)}
            placeholder="例：〇〇歯科医師会館 3F 大会議室"
            className={inputClass}
          />
        </Field>
        <Field label="会場費（円）">
          <input
            type="number"
            value={venueFee}
            onChange={(e) => setVenueFee(e.target.value)}
            min={0}
            step={1}
            placeholder="0"
            className={`${inputClass} max-w-xs`}
          />
        </Field>
      </Section>

      <Section formId={formId} title="昼食の手配">
        <RegistrationLunchFields dates={validDates} plans={registration.lunch} disabled={saving||registration.loading||meetings.loading||roles.loading} onAdd={registration.addLunch} onChange={registration.updateLunch} onRemove={registration.removeLunch} getCounts={date=>registration.getLunchCounts(date,external)}/>
        {initial?.id && <Link href={`/seminars/${initial.id}/lunch`} className="inline-block text-sm text-sky-800 underline">昼食の手配を登録・確認する</Link>}
      </Section>

      <Section formId={formId} title="懇親会">
        <fieldset data-social aria-label="懇親会の入力"><SocialGatheringEditor value={social} onChange={setSocial} members={meetings.members} external={external} dates={validDates}/></fieldset>
      </Section>

      <Section formId={formId} title="メモ">
        <Field label="その他メモ">
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            placeholder="自由記入欄"
            className={textareaClass}
          />
        </Field>
      </Section>

      {error&&<p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div id={`${formId}-save`} data-save-actions tabIndex={-1} aria-label="イベントの保存操作" className="mt-8 scroll-mt-8 space-y-4 rounded-2xl border border-sky-200 bg-sky-50 p-4 sm:p-5">
        <div><h2 className="font-bold text-sky-950">内容を確認して登録・保存</h2><p className="mt-1 text-sm text-slate-600">最後に入力内容を確認し、下のボタンで登録・保存してください。</p></div>
        <p className="text-xs leading-relaxed text-slate-600">イベントの基本情報や入力した設定を登録・保存します。内容を確認してから操作してください。</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button type="button" disabled={saving} onClick={()=>{if(confirm('入力中の変更を保存せずに戻りますか？'))router.back();}} className="ui-button ui-button-secondary text-sm disabled:opacity-50">キャンセル</button>
          <button type="submit" disabled={saving||registration.loading||meetings.loading||roles.loading} className="ui-button bg-sky-700 text-sm text-white shadow-sm hover:bg-sky-800 disabled:opacity-50">{saving?'保存中...':submitLabel}</button>
        </div>
      </div>
    </form>
  );
}

function Section({title,formId,children}:{title:string;formId:string;children:React.ReactNode}) {
  const index=FORM_SECTIONS.findIndex(section=>section.title===title);
  const section=FORM_SECTIONS[index];
  return <details id={`${formId}-section-${index}`} data-form-section={title} open={title==='基本情報'} className="group/section scroll-mt-6 rounded-2xl border border-sky-200 bg-white p-4 shadow-sm sm:p-5">
    <summary className="cursor-pointer list-none select-none rounded-lg text-sky-950 [&::-webkit-details-marker]:hidden">
      <span className="flex min-h-12 items-center gap-3">
        <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-teal-50 text-sm font-bold text-teal-800">{String(index+1).padStart(2,'0')}</span>
        <span className="min-w-0 flex-1"><h2 className="text-base font-bold">{title==='演者・テーマ'?'演者登録（複数名登録可）':title}</h2><span className="mt-0.5 block text-xs leading-relaxed text-slate-600">{section?.description}</span></span>
        <span aria-hidden="true" className="shrink-0 text-xl text-sky-700 group-open/section:rotate-180">⌄</span>
      </span>
    </summary>
    <div className="mt-4 space-y-5 border-t border-sky-100 pt-5">{children}</div>
  </details>;
}

function FieldBadge({required}:{required?:boolean}) {
  return <span aria-hidden="true" className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${required?'bg-orange-50 text-orange-900':'bg-slate-100 text-slate-600'}`}>{required?'必須':'任意'}</span>;
}
function Field({label,required,children}:{label:string;required?:boolean;children:React.ReactNode}) {
  const id=useId();
  const control=isValidElement<{id?:string}>(children)&&typeof children.type==='string'&&['input','select','textarea'].includes(children.type);
  if(!control)return <fieldset><legend className="mb-2 text-sm font-bold text-slate-700">{label}<span className="ml-2"><FieldBadge required={required}/></span></legend>{children}</fieldset>;
  return <div>
    <div className="mb-2 flex flex-wrap items-center gap-2"><label htmlFor={id} className="text-sm font-bold text-slate-700">{label}</label><FieldBadge required={required}/></div>
    {cloneElement(children,{id})}
  </div>;
}

const inputClass =
  'w-full border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-400 focus:border-transparent transition-shadow';

const textareaClass =
  'w-full border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-400 focus:border-transparent transition-shadow resize-y';
