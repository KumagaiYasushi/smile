import type Database from 'better-sqlite3';
import {receptionCapacitySummaryFromCounts} from '../types/event-capacity.ts';
import {sortEventStatuses} from '../types/event-status.ts';
import type {EventStatusData,EventStatus} from '../types/event-status.ts';
import {todayInTokyo} from '../types/task.ts';

type Row={id:number;name:string;event_type:EventStatus['event_type'];dates:string;capacity:number|null;registrations:number;unpaid:number;paid:number;pending:number;confirmed:number;cancelled:number;waitlisted:number;unset:number};
export function readEventStatuses(db:Database.Database):EventStatusData{
  // One aggregate query: no individual names, email addresses, receipts, or writes.
  const rows=db.prepare(`SELECT s.id,s.name,s.event_type,s.dates,s.capacity,
    COUNT(p.id) AS registrations,
    COALESCE(SUM(CASE WHEN p.payment_status='unpaid' THEN 1 ELSE 0 END),0) AS unpaid,
    COALESCE(SUM(CASE WHEN p.payment_status='paid' THEN 1 ELSE 0 END),0) AS paid,
    COALESCE(SUM(CASE WHEN r.status='pending' THEN 1 ELSE 0 END),0) AS pending,
    COALESCE(SUM(CASE WHEN r.status='confirmed' THEN 1 ELSE 0 END),0) AS confirmed,
    COALESCE(SUM(CASE WHEN r.status='cancelled' THEN 1 ELSE 0 END),0) AS cancelled,
    COALESCE(SUM(CASE WHEN r.status='waitlisted' THEN 1 ELSE 0 END),0) AS waitlisted,
    COALESCE(SUM(CASE WHEN p.id IS NOT NULL AND r.status IS NULL THEN 1 ELSE 0 END),0) AS unset
    FROM seminars s LEFT JOIN participants p ON p.seminar_id=s.id
    LEFT JOIN participant_reception r ON r.participant_id=p.id AND r.seminar_id=s.id
    GROUP BY s.id ORDER BY s.id`).all() as Row[];
  const events=rows.map(row=>({id:row.id,name:row.name,event_type:row.event_type,dates:JSON.parse(row.dates) as string[],capacity:row.capacity,registrations:row.registrations,unpaid:row.unpaid,paid:row.paid,
    seats:receptionCapacitySummaryFromCounts(row.capacity,{pending:row.pending,confirmed:row.confirmed,cancelled:row.cancelled,waitlisted:row.waitlisted,unset:row.unset})}));
  const today=todayInTokyo();
  return {today,checked_at:new Date().toISOString(),events:sortEventStatuses(events,today)};
}
