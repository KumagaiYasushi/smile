import type {EventType} from './seminar.ts';
import type {receptionCapacitySummaryFromCounts} from './event-capacity.ts';
export type EventStatus={
  id:number;name:string;event_type:EventType;dates:string[];capacity:number|null;
  registrations:number;unpaid:number;paid:number;
  seats:ReturnType<typeof receptionCapacitySummaryFromCounts>;
};
export type EventStatusData={today:string;checked_at:string;events:EventStatus[]};
export type EventStatusFilters={search:string;event_type:EventType|'ALL';period:'ALL'|'UPCOMING'|'PAST'|'UNDATED'};
export const emptyEventStatusFilters=():EventStatusFilters=>({search:'',event_type:'ALL',period:'ALL'});
export function filterEventStatuses(events:readonly EventStatus[],filters:EventStatusFilters,today:string){
  const search=filters.search.trim().normalize('NFKC').toLocaleLowerCase('ja-JP');
  return events.filter(event=>{
    if(search&&!event.name.normalize('NFKC').toLocaleLowerCase('ja-JP').includes(search))return false;
    if(filters.event_type!=='ALL'&&event.event_type!==filters.event_type)return false;
    if(filters.period==='UNDATED')return event.dates.length===0;
    if(filters.period==='UPCOMING')return event.dates.some(date=>date>=today);
    if(filters.period==='PAST')return event.dates.length>0&&event.dates.every(date=>date<today);
    return true;
  });
}
export function sortEventStatuses(events:readonly EventStatus[],today:string){
  const key=(event:EventStatus)=>{
    const next=event.dates.filter(d=>d>=today).sort()[0];
    return next?{group:0,date:next}:event.dates.length?{group:2,date:[...event.dates].sort().at(-1)!}:{group:1,date:''};
  };
  return [...events].sort((a,b)=>{const x=key(a),y=key(b);return x.group-y.group||(x.group===2?y.date.localeCompare(x.date):x.date.localeCompare(y.date))||a.id-b.id;});
}
export const SEAT_STATUS_LABELS={unconfigured:'定員未設定',available:'空きあり',full:'満席',over_capacity:'定員超過',needs_review:'受付状態の確認が必要'} as const;
